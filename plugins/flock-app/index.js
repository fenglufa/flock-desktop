/**
 * @flock/dsh-app — Flock 产品域 host 插件。
 *
 * 在 dsh 的 webserver 上注册 `/flock/v1` 前缀路由，提供：
 *   GET  /flock/v1/health
 *   GET  /flock/v1/conversations           最近会话列表
 *   POST /flock/v1/conversations           新建会话
 *   GET  /flock/v1/conversations/:id/messages  消息历史
 *   POST /flock/v1/conversations/:id/messages  发送消息（落库 + 经 flock-runtime 触发真实对话）
 *
 * 同时 provide `ctx.flockStore`，供 flock-runtime 把 DSH 产生的 assistant 消息落库。
 * 对话执行完全委托给 flock-runtime（本插件禁止直接碰 ctx.sessions）。
 *
 * 依据：docs/Flock产品需求与技术说明v2.0.md §10/§11、docs/DeepSeekHarness插件开发手册.md。
 */

import { openFlockDb, defaultDbPath } from './db.js'
import { mkdir, writeFile, access } from 'node:fs/promises'
import { resolve, join, extname } from 'node:path'

export const name = 'flock-app'

/** host 侧只依赖 webServer；flock-runtime 通过 ctx.get 可选接入（避免循环 inject）。 */
export const inject = ['webServer']

/** 写 JSON 响应（node http ServerResponse）。 */
function writeJson(res, code, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body).toString(),
  })
  res.end(body)
}

/** 读请求体 JSON；非法/超限视为空对象。 */
function readJsonBody(req) {
  return new Promise((resolveBody) => {
    let data = ''
    let tooLarge = false
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      data += chunk
      if (data.length > 1_000_000) {
        tooLarge = true
        req.destroy()
      }
    })
    req.on('end', () => {
      if (tooLarge) return resolveBody({})
      try {
        resolveBody(data ? JSON.parse(data) : {})
      } catch {
        resolveBody({})
      }
    })
    req.on('error', () => resolveBody({}))
  })
}

/** 本地单用户：启动时若不存在则随机生成一个昵称。 */
function defaultNickname() {
  const NICKNAMES = ['小林', '小蓝', '小新', '小舟', '阿澜', '小满', '小曦', '小瑜', '小禾', '小澈']
  const n = NICKNAMES[Math.floor(Math.random() * NICKNAMES.length)]
  return `${n}${Math.floor(Math.random() * 100)}`
}

/** 默认头像：生成一个以用户名首字为内容的色块标识（无图片时前端渲染首字）。 */
function defaultAvatar() {
  return ''
}

/** 从文本中提取 @定向的 Agent 名（按 name 精确匹配）。返回命中的 name 数组；无任何 @时返回空数组。 */
function parseAtMentions(content) {
  const names = []
  if (typeof content !== 'string') return names
  // 匹配 @后跟中/英文单词（中文名可含中文，英文名可含字母数字_-）；@ 后到空白/标点结束。
  const re = /@([\u4e00-\u9fa5A-Za-z0-9_\-]+)/g
  let m
  while ((m = re.exec(content))) names.push(m[1])
  return names
}

/** 取某频道的 agent 成员定义（含 provider/model），供派发使用。无频道/成员则空数组。 */
function channelAgentMembers(store, channelId) {
  const members = store.listChannelMembers(channelId)
  const agents = []
  for (const mem of members) {
    if (mem.memberType !== 'agent') continue
    const a = store.getAgent(mem.memberId)
    if (a) agents.push(a)
  }
  return agents
}

/**
 * 把前端发送给 DSH 的用户文本还原为用户可读的展示文本：
 *   1) canonical mention `@[label](dsh-session:<id>)` → `@label`（去 ID，用户看得懂）
 *   2) 去掉行尾 `[引用文件: <路径>]` 等内部附注（这些是给 Agent 的，不在界面/历史展示）
 * 用于落库展示 & 历史读取；发送给 DSH 的仍是原样（mention/路径供 Agent 解析）。
 */
function readableUserText(raw) {
  if (typeof raw !== 'string') return raw != null ? String(raw) : ''
  return raw
    .replace(/@\[([^\]\\]*(?:\\.[^\]\\]*)*)\]\(dsh-session:[^)]*\)/g, '@$1')
    .replace(/\n*\[引用文件:[^\n]*\]/g, '')
    .replace(/\n*\[附件文件:[^\n]*\]/g, '')
    .replace(/\u200B/g, '')
    .trim()
}

/**
 * 把 DSH 抛出的模型错误转成可读文案 + 规范 code。
 * 对齐 dsh-llm / dsh-llm-deepseek 的规范错误分类（route on code，永不解析 message 分类）：
 *   AUTH（401/403）· RATE_LIMIT（429）· QUOTA（额度/余额措辞）· CONTEXT_WINDOW_EXCEEDED ·
 *   INVALID_REQUEST（400/413）· SERVER（5xx）· TIMEOUT · ABORTED · EMPTY_RESPONSE ·
 *   INVALID_CREDENTIAL（key 格式无效）· MISSING_CREDENTIAL（缺 key）· NO_ADAPTER · HTTP_xxx
 * 官方 httpErrorCode 的判定顺序：401/403→AUTH，413→INVALID_REQUEST，
 * 额度措辞（isQuotaExceededError）→QUOTA，429→RATE_LIMIT，400+上下文措辞→CONTEXT_WINDOW_EXCEEDED，
 * 400→INVALID_REQUEST，5xx→SERVER。这里对 AUTH 再做"需充值/解锁"语义细化（deposit/premium 等），
 * 给用户比"访问被拒绝"更准确的提示。
 */
function friendlyModelError(err) {
  const code = err?.code || ''
  const raw = String(err?.message ?? err ?? '').trim()
  const detail = raw.slice(0, 300)
  // 额度/余额不足措辞（与官方 isQuotaExceededError 对齐）。
  const QUOTA_RE = /\binsufficient[\s_-]+(?:quota|balance|credits?)\b|\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b|\bexceed(?:ed|s)?[\s_-]+(?:your|the)?[\s_-]*current[\s_-]+quota\b|\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b|\bout[\s_-]+of[\s_-]+(?:credits?|budget)\b/i
  // 需充值/付费解锁措辞（AUTH 语义细化）。
  const PAY_RE = /\b(?:deposit|recharge|top[\s_-]?up|premium|unlock|payment|billing|purchase|subscribe|quota|balance|credit)\b/i
  // 上下文超长措辞（与官方 isContextWindowExceededError 对齐）。
  const CTX_RE = /\b(?:maximum|max)?[\s_-]*(?:context[\s_-]*(?:length|window)|input|prompt|request|messages?)\b.{0,60}\b(?:exceed(?:ed|s)?|overflow(?:ed)?|too\s+(?:large|long)|limit)[\s_-]*(?:exceeded)?\b/i

  if (code === 'QUOTA' || QUOTA_RE.test(raw)) {
    return { code: 'QUOTA', message: `账户余额/额度不足，请充值后重试（${detail}）` }
  }
  const AUTH_RE = /\b(?:401|403|unauthorized|access[\s_-]+denied|forbidden)\b/i
  if ((code === 'AUTH' || AUTH_RE.test(raw)) && PAY_RE.test(raw)) {
    return { code: 'AUTH', message: `账户需要充值或未开通该模型的访问权限，请前往对应平台充值后重试（${detail}）` }
  }
  if (code === 'AUTH' || AUTH_RE.test(raw)) {
    return { code: 'AUTH', message: `访问被拒绝（认证/权限问题），请检查 API Key 是否正确或是否有权访问该模型（${detail}）` }
  }
  if (code === 'INVALID_CREDENTIAL') {
    return { code: 'INVALID_CREDENTIAL', message: `API Key 格式无效，请在「设置 → 模型管理」中检查（${detail}）` }
  }
  if (code === 'MISSING_CREDENTIAL') {
    return { code: 'MISSING_CREDENTIAL', message: `未配置 API Key，请在「设置 → 模型管理」中添加（${detail}）` }
  }
  if (code === 'CONTEXT_WINDOW_EXCEEDED' || CTX_RE.test(raw)) {
    return { code: code === 'CONTEXT_WINDOW_EXCEEDED' ? 'CONTEXT_WINDOW_EXCEEDED' : 'CONTEXT_WINDOW_EXCEEDED', message: `内容超出模型上下文长度，请精简内容或新建会话（${detail}）` }
  }
  if (code === 'RATE_LIMIT') {
    return { code: 'RATE_LIMIT', message: `请求过于频繁，触发限流，请稍后重试（${detail}）` }
  }
  if (code === 'INVALID_REQUEST') {
    return { code: 'INVALID_REQUEST', message: `请求无效：内容或参数不被该模型接受，请调整后重试（${detail}）` }
  }
  if (code === 'SERVER') {
    return { code: 'SERVER', message: `模型服务端错误，请稍后重试（${detail}）` }
  }
  if (code === 'TIMEOUT' || code === 'LLM_STREAM_IDLE_TIMEOUT') {
    return { code: 'TIMEOUT', message: `模型响应超时，请重试（${detail}）` }
  }
  if (code === 'EMPTY_RESPONSE') {
    return { code: 'EMPTY_RESPONSE', message: `模型未返回内容，请重试（${detail}）` }
  }
  if (code === 'NO_ADAPTER') {
    return { code: 'NO_ADAPTER', message: `该模型没有可用的适配器，请在「设置 → 模型管理」中检查（${detail}）` }
  }
  if (code === 'ABORTED') {
    return { code: 'ABORTED', message: '已中止' }
  }
  return { code: code || 'unknown', message: detail || '对话出错' }
}

/**
 * 设置功能：读取/写入 DSH 各 host 服务（settings / permissionPresets / agentPresets）。
 * 只经 `ctx.get()` 惰性获取，不 import dsh 外部包（link 包隔离，见 flock-B1 §6.1）。
 * 命名空间：`agent-presets`（dsh-agent-presets 注册）、`permission`（dsh-permission-presets 注册）。
 * 主题（ui-theme）无 host 注册，由前端本地持久化，后端只透传能力说明。
 */

/** 服务能力探测：各设置相关 host 服务是否可用。 */
function settingsCapabilities(ctx) {
  const cap = (svc) => !!ctx.get(svc)
  return {
    settings: !!ctx.get('settings'),
    credentials: !!ctx.get('credentials'),
    permissionPresets: !!ctx.get('permissionPresets'),
    agentPresets: !!ctx.get('agentPresets'),
  }
}

/** 默认权限预设：名字列表 + 当前默认值。permissionPresets 无 provider 时回落空。 */
async function readPermission(ctx) {
  const pp = ctx.get('permissionPresets')
  if (!pp) {
    return { available: false, names: [], defaultPreset: undefined, configuredPreset: undefined }
  }
  // names / defaultPreset 是 service getter 属性（非函数）。
  let names = []
  let defaultPreset
  try { names = [...(pp.names ?? [])] } catch { names = [] }
  try { defaultPreset = pp.defaultPreset } catch { defaultPreset = undefined }
  // 当前存档的权限默认（permission 命名空间，若已注册则读；否则用服务默认）。
  let configuredPreset
  const settings = ctx.get('settings')
  if (settings && typeof settings.get === 'function') {
    try {
      const v = settings.get('permission')
      configuredPreset = v && typeof v === 'object' ? v.defaultPreset : undefined
    } catch { /* 命名空间未注册/解析失败，忽略 */ }
  }
  return { available: names.length > 0, names, defaultPreset, configuredPreset }
}

/** 默认 Agent 预设：roster + 当前默认。 */
async function readAgentPresets(ctx) {
  const ap = ctx.get('agentPresets')
  if (!ap || typeof ap.list !== 'function') {
    return { available: false, presets: [], defaultPreset: undefined }
  }
  let all = []
  try { all = await ap.list() } catch { all = [] }
  const presets = all
    .filter((p) => p && !p.broken)
    .map((p) => ({ id: p.id, name: p.name ?? p.id, description: p.description ?? '' }))
  let defaultPreset
  const settings = ctx.get('settings')
  if (settings && typeof settings.get === 'function') {
    try {
      const v = settings.get('agent-presets')
      defaultPreset = v && typeof v === 'object' ? v.default : undefined
    } catch { /* 忽略 */ }
  }
  return { available: presets.length > 0, presets, defaultPreset }
}

/** 打开配置文件：settings.prepareDocument() → 返回文档路径（由壳/前端决定如何打开）。 */
async function openSettingsDocument(ctx) {
  const settings = ctx.get('settings')
  if (!settings || typeof settings.prepareDocument !== 'function') {
    return { ok: false, code: 'no-settings', path: undefined }
  }
  try {
    const path = await settings.prepareDocument()
    if (!path) return { ok: false, code: 'no-document', path: undefined }
    return { ok: true, path }
  } catch (e) {
    return { ok: false, code: 'open-failed', path: undefined, message: String(e) }
  }
}

/**
 * 写权限默认预设：经 settings.update('permission', { defaultPreset }) 持久化，
 * 仅影响之后新建的会话。注意：permissionPresets.set 作用于当前会话，非默认，勿用。
 */
async function writePermissionDefault(ctx, preset) {
  const settings = ctx.get('settings')
  if (settings && typeof settings.update === 'function') {
    try {
      await settings.update('permission', { defaultPreset: preset })
      return { ok: true }
    } catch (e) {
      const conflict = String(e?.code ?? e) === 'SETTINGS_CONFLICT'
      return { ok: false, code: conflict ? 'conflict' : 'permission-write-failed', message: String(e), fallback: false }
    }
  }
  return { ok: false, code: 'no-settings', message: 'settings 服务不可用' }
}

/** 写默认 Agent 预设：settings.update('agent-presets', { default }) 或 agentPresets.setDefault。 */
async function writeAgentPresetDefault(ctx, id) {
  const settings = ctx.get('settings')
  if (settings && typeof settings.update === 'function') {
    try {
      await settings.update('agent-presets', { default: id })
      return { ok: true }
    } catch (e) {
      const conflict = String(e?.code ?? e) === 'SETTINGS_CONFLICT'
      return { ok: false, code: conflict ? 'conflict' : 'agent-preset-write-failed', message: String(e) }
    }
  }
  // 兜底：agentPresets 若有 setDefault，走它。
  const ap = ctx.get('agentPresets')
  if (ap && typeof ap.setDefault === 'function') {
    try {
      await ap.setDefault(id)
      return { ok: true }
    } catch (e) {
      return { ok: false, code: 'agent-preset-write-failed', message: String(e) }
    }
  }
  return { ok: false, code: 'no-settings', message: 'settings 服务不可用' }
}

/**
 * 列出模型设置：llm 可配置 provider 目录 + 每个的凭据配置状态。
 * 只透传 provider 元数据与凭据"已配置/缺失"状态，绝不返回 key 值。
 */
/** 读取某 provider 的 settings 用户配置。
 * deepseek-official 直读命名空间（llm-deepseek）；其它 pi-ai route 读 providers[route]。 */
function readProviderConfig(ctx, entry) {
  const settings = ctx.get('settings')
  if (!settings || typeof settings.get !== 'function') return {}
  try {
    const v = settings.get(entry.settingsNs)
    if (!v || typeof v !== 'object') return {}
    if (entry.settingsNs === 'llm-pi-ai') {
      const routes = v.providers && typeof v.providers === 'object' ? v.providers : {}
      return routes[entry.provider] ?? {}
    }
    return v
  } catch {
    return {}
  }
}

/** 判断某 provider 是否“已配置/已添加”：settings 用户层有对应配置，或凭据已配置。 */
async function providerConfigured(ctx, entry, creds) {
  const config = readProviderConfig(ctx, entry)
  const hasProfile = Object.keys(config).length > 0
  if (hasProfile) return true
  // deepseek-official 未显式配置时，只要其默认 DEEPSEEK_API_KEY 已配置也算已配。
  if (entry.provider === 'deepseek-official' && creds && typeof creds.describe === 'function') {
    try {
      const info = await creds.describe('DEEPSEEK_API_KEY')
      return !!(info && info.configured)
    } catch { return false }
  }
  return false
}

/** GET /settings/models —— 只返回已配置（已添加）的 provider。 */
async function listModelsSettings(ctx) {
  const llm = ctx.get('llm')
  const creds = ctx.get('credentials')
  const settings = ctx.get('settings')
  const dir = llm && typeof llm.listConfigurableProviders === 'function'
    ? llm.listConfigurableProviders()
    : []
  const providers = []
  for (const entry of dir) {
    const provider = entry.provider
    if (!(await providerConfigured(ctx, entry, creds))) continue
    const config = readProviderConfig(ctx, entry)
    const ref = (typeof config.apiKeyEnv === 'string' && config.apiKeyEnv)
      ? config.apiKeyEnv
      : (provider === 'deepseek-official' ? 'DEEPSEEK_API_KEY' : deriveApiKeyRef(provider))
    let apiKeyConfigured = false
    if (creds && typeof creds.describe === 'function' && ref) {
      try {
        const info = await creds.describe(ref)
        apiKeyConfigured = !!(info && info.configured)
      } catch { apiKeyConfigured = false }
    }
    const modelsArr = Array.isArray(config.models) ? config.models : []
    providers.push({
      provider,
      displayName: config.displayName ?? entry.displayName ?? provider,
      settingsNs: entry.settingsNs ?? null,
      apiKeyRef: ref ?? null,
      apiKeyConfigured,
      baseURL: typeof config.baseURL === 'string' ? config.baseURL : undefined,
      api: typeof config.api === 'string' ? config.api : undefined,
      models: modelsArr.map((m) => ({
        id: typeof m === 'object' && m ? String(m.id ?? '') : String(m ?? ''),
        name: typeof m === 'object' && m && typeof m.name === 'string' ? m.name : undefined,
      })),
    })
  }
  return providers
}

/** GET /settings/models/catalog —— 尚未添加的 provider（供“添加提供方”下拉）。 */
async function listModelsCatalog(ctx) {
  const llm = ctx.get('llm')
  const creds = ctx.get('credentials')
  const dir = llm && typeof llm.listConfigurableProviders === 'function'
    ? llm.listConfigurableProviders()
    : []
  const catalog = []
  for (const entry of dir) {
    if (await providerConfigured(ctx, entry, creds)) continue
    catalog.push({ provider: entry.provider, displayName: entry.displayName ?? entry.provider })
  }
  return catalog
}

/**
 * 添加提供方（“添加提供方”下拉）：写对应命名空间 profile（仅 apiKeyEnv）+ 凭据。
 * deepseek-official → llm-deepseek；其它 → llm-pi-ai.providers[route]。
 */
async function addProvider(ctx, body) {
  const provider = String(body.provider ?? '').trim()
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  const settings = ctx.get('settings')
  const creds = ctx.get('credentials')
  if (!provider) return { ok: false, code: 'bad-request', message: 'provider required' }
  if (provider === 'deepseek-official') {
    if (settings && typeof settings.update === 'function') {
      try { await settings.update('llm-deepseek', { apiKeyEnv: 'DEEPSEEK_API_KEY' }) }
      catch (e) { return { ok: false, code: 'settings-write-failed', message: String(e) } }
    }
  } else {
    const ref = deriveApiKeyRef(provider)
    if (settings && typeof settings.update === 'function') {
      try {
        await settings.update('llm-pi-ai', { providers: { [provider]: { apiKeyEnv: ref } } })
      } catch (e) { return { ok: false, code: 'settings-write-failed', message: String(e) } }
    }
  }
  if (apiKey) {
    const ref = provider === 'deepseek-official' ? 'DEEPSEEK_API_KEY' : deriveApiKeyRef(provider)
    if (creds && typeof creds.set === 'function') {
      try { await creds.set(ref, apiKey) } catch (e) { return { ok: false, code: 'key-write-failed', message: String(e) } }
    }
  }
  return { ok: true, provider }
}

/**
 * 添加自定义提供方：写 llm-pi-ai.providers[route] = { displayName, baseURL, api, apiKeyEnv, models }。
 */
async function addCustomProvider(ctx, body) {
  const provider = String(body.provider ?? '').trim()
  if (!provider || !/^[a-z][a-z0-9-]*$/.test(provider)) {
    return { ok: false, code: 'bad-provider-id', message: 'Provider ID 需以小写字母开头，仅含小写字母/数字/连字符' }
  }
  const displayName = String(body.displayName ?? '').trim() || provider
  const baseURL = String(body.baseURL ?? '').trim()
  const api = String(body.api ?? '').trim()
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (!baseURL) return { ok: false, code: 'bad-request', message: 'api 地址必填' }
  if (!['openai-completions', 'openai-responses', 'anthropic-messages'].includes(api)) {
    return { ok: false, code: 'bad-protocol', message: 'api 协议无效' }
  }
  // 模型至少一个（pi-ai 无 catalog 的路由需显式 models）。
  const models = Array.isArray(body.models) && body.models.length
    ? body.models.map((m) => ({ id: String(m ?? '').trim() })).filter((m) => m.id)
    : []
  if (!models.length) return { ok: false, code: 'models-required', message: '自定义提供方至少需要一个模型 ID' }
  const ref = deriveApiKeyRef(provider)
  const profile = { displayName, baseURL, api, apiKeyEnv: ref, models }
  const settings = ctx.get('settings')
  if (settings && typeof settings.update === 'function') {
    try {
      await settings.update('llm-pi-ai', { providers: { [provider]: profile } })
    } catch (e) { return { ok: false, code: 'settings-write-failed', message: String(e) } }
  }
  if (apiKey) {
    const creds = ctx.get('credentials')
    if (creds && typeof creds.set === 'function') {
      try { await creds.set(ref, apiKey) } catch (e) { return { ok: false, code: 'key-write-failed', message: String(e) } }
    }
  }
  return { ok: true, provider }
}

/** 删除已添加的 provider：deepseek → unset llm-deepseek 相关；pi-ai → unset providers[route]；并清派生态凭据。 */
async function removeProvider(ctx, provider) {
  const settings = ctx.get('settings')
  const creds = ctx.get('credentials')
  const s = provider === 'deepseek-official' ? 'llm-deepseek' : 'llm-pi-ai'
  if (settings && typeof settings.mutate === 'function') {
    try {
      if (provider === 'deepseek-official') {
        // 深 deepseek 只回落到默认（apikeyEnv），不清 baseURL；用 unset apiKeyEnv 回默认即可。
        // 更彻底：unset 整个命名空间用户层会丢 baseURL——这里仅 unset providers 针对 pi-ai。
      }
      const ops = provider === 'deepseek-official'
        ? [{ op: 'set', path: ['apiKeyEnv'], value: 'DEEPSEEK_API_KEY' }]
        : [{ op: 'unset', path: ['providers', provider] }]
      await settings.mutate(s, ops)
    } catch (e) { return { ok: false, code: 'settings-write-failed', message: String(e) } }
  }
  // 清理派生态凭据（幂等）
  const ref = provider === 'deepseek-official' ? 'DEEPSEEK_API_KEY' : deriveApiKeyRef(provider)
  if (creds && typeof creds.unset === 'function') {
    try { await creds.unset(ref) } catch { /* 忽略 */ }
  }
  return { ok: true, provider }
}

/** GET /settings/models/catalog 内部分发辅助：把 provider 判定带 cache（简单起见逐项判）。 */

/** 从 provider route 推导 API Key ref：小写转大写 + `_API_KEY`（deepseek-official → DEEPSEEK_API_KEY）。 */
function deriveApiKeyRef(provider) {
  if (typeof provider !== 'string' || !provider) return null
  return provider.toUpperCase().replace(/[^A-Z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') + '_API_KEY'
}

/** 写 API Key（write-only，经 credentials.set；ref 由前端传入，服务端不回显值）。 */
async function writeApiKey(ctx, ref, value) {
  const creds = ctx.get('credentials')
  if (!creds || typeof creds.set !== 'function') {
    return { ok: false, code: 'no-credentials', message: 'credentials 服务不可用' }
  }
  try {
    await creds.set(ref, value)
    return { ok: true }
  } catch (e) {
    return { ok: false, code: 'api-key-write-failed', message: String(e) }
  }
}

/**
 * 更新已添加 provider 的完整配置（编辑）：deepseek 更新 baseURL/apiKeyEnv，pi-ai route 更新 profile。
 */
async function updateProvider(ctx, provider, body) {
  const settings = ctx.get('settings')
  const creds = ctx.get('credentials')
  const displayName = String(body.displayName ?? '').trim()
  const baseURL = Array.isArray(body) ? undefined : String(body.baseURL ?? '').trim()
  const api = String(body.api ?? '').trim()
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  const models = Array.isArray(body.models) ? body.models.map((x) => String(x ?? '').trim()).filter(Boolean) : []
  const ref = provider === 'deepseek-official' ? 'DEEPSEEK_API_KEY' : deriveApiKeyRef(provider)

  if (provider === 'deepseek-official') {
    const patch = { apiKeyEnv: 'DEEPSEEK_API_KEY' }
    if (baseURL) patch.baseURL = baseURL
    if (settings && typeof settings.update === 'function') {
      try { await settings.update('llm-deepseek', patch) }
      catch (e) { return { ok: false, code: 'settings-write-failed', message: String(e) } }
    }
  } else {
    const profile = { apiKeyEnv: ref }
    if (displayName) profile.displayName = displayName
    if (baseURL) profile.baseURL = baseURL
    if (api) profile.api = api
    if (models.length) profile.models = models.map((id) => ({ id }))
    if (settings && typeof settings.update === 'function') {
      try { await settings.update('llm-pi-ai', { providers: { [provider]: profile } }) }
      catch (e) { return { ok: false, code: 'settings-write-failed', message: String(e) } }
    }
  }

  if (apiKey) {
    if (creds && typeof creds.set === 'function') {
      try { await creds.set(ref, apiKey) }
      catch (e) { return { ok: false, code: 'key-write-failed', message: String(e) } }
    }
  }
  return { ok: true, provider }
}

/**
 * 列出插件清单（只读）：经 ctx.pluginInventory.list() 取当前非 group 的 Loader 条目。
 */
function listPluginsSettings(ctx) {
  const inv = ctx.get('pluginInventory')
  if (!inv || typeof inv.list !== 'function') {
    return { available: false, entries: [] }
  }
  try {
    const { entries } = inv.list()
    return { available: true, entries }
  } catch {
    return { available: false, entries: [] }
  }
}

/** 列出 Agent 预设 roster：id/name/description/trust(system|user)/broken。 */
async function listAgentPresetRoster(ctx) {
  const ap = ctx.get('agentPresets')
  if (!ap || typeof ap.list !== 'function') {
    return { available: false, presets: [] }
  }
  try {
    const all = await ap.list()
    return {
      available: true,
      presets: all.map((p) => ({
        id: p.id,
        name: p.name ?? p.id,
        description: p.description ?? '',
        trust: p.trust ?? 'user',
        broken: p.broken ?? false,
      })),
    }
  } catch (e) {
    return { available: false, presets: [], error: String(e) }
  }
}

/** 复制一个 preset：copy(from, to, name)。 */
async function duplicatePreset(ctx, from, to, name) {
  const ap = ctx.get('agentPresets')
  if (!ap || typeof ap.copy !== 'function') {
    return { ok: false, code: 'no-agent-presets' }
  }
  try {
    await ap.copy(from, to, name || undefined)
    return { ok: true }
  } catch (e) {
    const code = String(e?.code ?? ``)
    if (code.includes('EXISTS') || /exists/i.test(String(e?.message ?? e))) {
      return { ok: false, code: 'preset-exists', message: String(e?.message ?? e) }
    }
    return { ok: false, code: 'preset-copy-failed', message: String(e?.message ?? e) }
  }
}

/** 删除一个本地 authored preset（仅 user）；内置/system 预设拒绝。 */
async function removePreset(ctx, id) {
  const ap = ctx.get('agentPresets')
  if (!ap || typeof ap.remove !== 'function') {
    return { ok: false, code: 'no-agent-presets' }
  }
  try {
    await ap.remove(id)
    return { ok: true }
  } catch (e) {
    const msg = String(e?.message ?? e)
    // 内置预设删除会被拒绝
    const forbidden = /ships with the deployment|unknown|not found/i.test(msg)
    return { ok: false, code: forbidden ? 'preset-not-removable' : 'preset-remove-failed', message: msg }
  }
}

/** `/flock/v1/settings*` 分发。 */
async function handleSettingsV1(ctx, rest, method, req, res) {
  // GET /flock/v1/settings/capabilities —— 各服务可用性
  if (rest.length === 1 && rest[0] === 'capabilities') {
    writeJson(res, 200, { ok: true, capabilities: settingsCapabilities(ctx) })
    return
  }
  // GET /flock/v1/settings/general —— 主题 + 默认权限 + 默认 Agent 预设
  if (rest.length === 1 && rest[0] === 'general') {
    const permission = await readPermission(ctx)
    const agentPresets = await readAgentPresets(ctx)
    writeJson(res, 200, {
      ok: true,
      general: {
        permission: { available: permission.available, options: permission.names, value: permission.configuredPreset },
        agentPresets: { available: agentPresets.available, options: agentPresets.presets, value: agentPresets.defaultPreset },
        theme: { available: false }, // Flock 主题由前端本地持久化
      },
    })
    return
  }
  // PUT /flock/v1/settings/general/permission —— 设默认权限
  if (rest.length === 2 && rest[0] === 'general' && rest[1] === 'permission') {
    if (method !== 'PUT' && method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
    const body = await readJsonBody(req)
    const preset = String(body.value ?? body.defaultPreset ?? '').trim()
    if (!preset) { writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'value required' } }); return }
    const r = await writePermissionDefault(ctx, preset)
    if (!r.ok) {
      writeJson(res, r.code === 'conflict' ? 409 : 502, { ok: false, error: { code: r.code, message: r.message } })
      return
    }
    writeJson(res, 200, { ok: true, value: preset })
    return
  }
  // PUT /flock/v1/settings/general/agent-preset —— 设默认 Agent 预设
  if (rest.length === 2 && rest[0] === 'general' && rest[1] === 'agent-preset') {
    if (method !== 'PUT' && method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
    const body = await readJsonBody(req)
    const id = String(body.value ?? body.id ?? '').trim()
    if (!id) { writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'value required' } }); return }
    const r = await writeAgentPresetDefault(ctx, id)
    if (!r.ok) {
      writeJson(res, r.code === 'conflict' ? 409 : 502, { ok: false, error: { code: r.code, message: r.message } })
      return
    }
    writeJson(res, 200, { ok: true, value: id })
    return
  }
  // GET /flock/v1/settings/general/document —— 返回待打开的配置文件路径
  if (rest.length === 2 && rest[0] === 'general' && rest[1] === 'document') {
    const r = await openSettingsDocument(ctx)
    if (!r.ok) { writeJson(res, r.code === 'no-settings' ? 503 : 502, { ok: false, error: { code: r.code, message: r.message } }); return }
    writeJson(res, 200, { ok: true, path: r.path })
    return
  }

  // GET /flock/v1/settings/models —— 可配置 provider 列表 + 各凭据状态
  if (rest[0] === 'models') {
    // GET /settings/models —— 已配置（已添加）的 provider
    if (rest.length === 1) {
      try {
        const providers = await listModelsSettings(ctx)
        writeJson(res, 200, { ok: true, providers })
      } catch (e) {
        writeJson(res, 502, { ok: false, error: { code: 'models-read-failed', message: String(e) } })
      }
      return
    }
    // GET /settings/models/catalog —— 尚未添加的 provider（下拉）
    if (rest.length === 2 && rest[1] === 'catalog') {
      try {
        const catalog = await listModelsCatalog(ctx)
        writeJson(res, 200, { ok: true, providers: catalog })
      } catch (e) {
        writeJson(res, 502, { ok: false, error: { code: 'catalog-read-failed', message: String(e) } })
      }
      return
    }
    // PUT /settings/models/api-key —— 直接写某 provider 的 API Key（编辑时用）
    if (rest.length === 2 && rest[1] === 'api-key') {
      if (method !== 'PUT' && method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
      const body = await readJsonBody(req)
      const ref = String(body.ref ?? '').trim()
      const value = String(body.value ?? '').trim()
      if (!ref || !value) { writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'ref & value required' } }); return }
      const r = await writeApiKey(ctx, ref, value)
      if (!r.ok) { writeJson(res, 502, { ok: false, error: { code: r.code, message: r.message } }); return }
      writeJson(res, 200, { ok: true, ref })
      return
    }
    // POST /settings/models/add —— 添加提供方（下拉 + API Key）
    if (rest.length === 2 && rest[1] === 'add') {
      if (method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
      const body = await readJsonBody(req)
      const r = await addProvider(ctx, body)
      if (!r.ok) { writeJson(res, r.code === 'bad-request' ? 400 : 502, { ok: false, error: { code: r.code, message: r.message } }); return }
      writeJson(res, 200, { ok: true, provider: r.provider })
      return
    }
    // POST /settings/models/custom —— 添加自定义提供方
    if (rest.length === 2 && rest[1] === 'custom') {
      if (method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
      const body = await readJsonBody(req)
      const r = await addCustomProvider(ctx, body)
      if (!r.ok) { writeJson(res, r.code === 'bad-request' || r.code === 'bad-provider-id' || r.code === 'bad-protocol' || r.code === 'models-required' ? 400 : 502, { ok: false, error: { code: r.code, message: r.message } }); return }
      writeJson(res, 200, { ok: true, provider: r.provider })
      return
    }
    // POST /settings/models/discover —— 用 api地址+密钥+协议拉取可用模型（自定义提供方）
    if (rest.length === 2 && rest[1] === 'discover') {
      if (method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
      const body = await readJsonBody(req)
      const baseURL = String(body.baseURL ?? '').trim()
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey : ''
      const api = String(body.api ?? '').trim()
      if (!baseURL) { writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'api 地址必填' } }); return }
      const llm = ctx.get('llm')
      if (!llm || typeof llm.discoverModels !== 'function') { writeJson(res, 503, { ok: false, error: { code: 'no-llm', message: 'llm 服务不可用' } }); return }
      try {
        const models = await llm.discoverModels('llm-pi-ai', {
          baseURL,
          apiKey: apiKey || undefined,
          api: api || undefined,
        })
        writeJson(res, 200, { ok: true, models })
      } catch (e) {
        writeJson(res, 502, { ok: false, error: { code: 'discover-failed', message: String(e?.message ?? e) } })
      }
      return
    }
    // PUT /settings/models/:provider —— 编辑完整配置（名称/地址/协议/密钥/模型）
    if (rest.length === 2 && method === 'PUT') {
      const body = await readJsonBody(req)
      const r = await updateProvider(ctx, rest[1], body)
      if (!r.ok) { writeJson(res, 502, { ok: false, error: { code: r.code, message: r.message } }); return }
      writeJson(res, 200, { ok: true, provider: rest[1] })
      return
    }
    // DELETE /settings/models/:provider —— 删除已添加 provider
    if (rest.length === 2) {
      if (method !== 'DELETE' && method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
      const r = await removeProvider(ctx, rest[1])
      if (!r.ok) { writeJson(res, 502, { ok: false, error: { code: r.code, message: r.message } }); return }
      writeJson(res, 200, { ok: true, provider: rest[1] })
      return
    }
    writeJson(res, 404, { ok: false, error: { code: 'not-found' } })
    return
  }
  // GET /flock/v1/settings/plugins —— 插件清单（只读）
  if (rest.length === 1 && rest[0] === 'plugins') {
    const r = listPluginsSettings(ctx)
    writeJson(res, 200, { ok: true, available: r.available, entries: r.entries })
    return
  }
  // Agent 预设 roster
  if (rest[0] === 'agent-presets') {
    // GET /settings/agent-presets —— 列表
    if (rest.length === 1) {
      const r = await listAgentPresetRoster(ctx)
      writeJson(res, 200, { ok: true, available: r.available, presets: r.presets, error: r.error })
      return
    }
    // POST /settings/agent-presets/:id/duplicate —— 复制（仅限 user）
    if (rest.length === 3 && rest[2] === 'duplicate') {
      if (method !== 'POST' && method !== 'PUT') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
      const body = await readJsonBody(req)
      const to = String(body.to ?? '').trim()
      if (!to) { writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'to required' } }); return }
      const origin = String(rest[1])
      const r = await duplicatePreset(ctx, origin, to, String(body.name ?? '').trim())
      if (!r.ok) { writeJson(res, r.code === 'preset-exists' ? 409 : 502, { ok: false, error: { code: r.code, message: r.message } }); return }
      writeJson(res, 200, { ok: true, id: to })
      return
    }
    // DELETE /settings/agent-presets/:id —— 删除本地 authored 预设
    if (rest.length === 2) {
      if (method !== 'DELETE' && method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
      const r = await removePreset(ctx, rest[1])
      if (!r.ok) { writeJson(res, r.code === 'preset-not-removable' ? 409 : 502, { ok: false, error: { code: r.code, message: r.message } }); return }
      writeJson(res, 200, { ok: true, id: rest[1] })
      return
    }
    writeJson(res, 404, { ok: false, error: { code: 'not-found' } })
    return
  }
  writeJson(res, 404, { ok: false, error: { code: 'not-found' } })
}

/** `/flock/v1/...` 分发。ctx 供 POST messages 转发到 flock-runtime。 */
async function handleV1(ctx, store, req, res) {
  const url = new URL(req.url ?? '/', 'http://dsh.internal')
  const rest = (url.pathname.replace(/^\/flock\/v1\/?/, '') || '').split('/').filter(Boolean)
  const method = req.method ?? 'GET'

  // 开发期 UI 可能独立端口（vite 1420 / 打包目录）而 /flock/v1 在 DSH loopback 端口，
  // 属跨源请求：本机 loopback + trust fence 已把关，这里放行浏览器 CORS。
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-headers', 'content-type, accept')
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS')
  if (method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  if (rest.length === 0 || (rest.length === 1 && rest[0] === 'health')) {
    writeJson(res, 200, { ok: true, service: 'flock-app' })
    return
  }

  // 多 Agent 协作平台：当前用户（本地单用户，启动时随机创建）
  if (rest.length === 1 && rest[0] === 'users') {
    if (method === 'GET') {
      // GET /flock/v1/users/me：当前用户；无则创建一个默认用户。
      let me = store.getMe()
      if (!me) me = store.createUser({ nickname: defaultNickname(), bio: '', avatar: defaultAvatar() })
      writeJson(res, 200, { ok: true, user: me })
      return
    }
    if (method === 'PUT') {
      const body = await readJsonBody(req)
      let me = store.getMe()
      if (!me) me = store.createUser({ nickname: body.nickname ?? defaultNickname(), bio: body.bio ?? '', avatar: body.avatar ?? defaultAvatar() })
      else store.updateUser(me.id, { nickname: body.nickname ?? me.nickname, bio: body.bio ?? me.bio, avatar: body.avatar ?? me.avatar })
      writeJson(res, 200, { ok: true, user: store.getUser(me.id) })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // 多 Agent 协作平台：Agent 成员 CRUD
  if (rest[0] === 'agents') {
    if (rest.length === 1 && method === 'GET') {
      writeJson(res, 200, { ok: true, agents: store.listAgents() })
      return
    }
    if (rest.length === 1 && method === 'POST') {
      const body = await readJsonBody(req)
      const agent = store.createAgent({
        name: String(body.name ?? '').trim() || 'Agent',
        description: body.description ?? '',
        provider: body.provider ?? 'deepseek-official',
        model: body.model ?? 'deepseek-v4-flash',
        abilities: body.abilities ?? [],
        prompt: body.prompt ?? '',
        avatar: body.avatar ?? '',
        system_prompt: body.systemPrompt ?? '',
      })
      writeJson(res, 201, { ok: true, agent })
      return
    }
    if (rest.length === 2 && method === 'PUT') {
      const id = rest[1]
      const body = await readJsonBody(req)
      const agent = store.getAgent(id)
      if (!agent) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      store.updateAgent(id, {
        name: body.name ?? agent.name,
        description: body.description ?? agent.description,
        provider: body.provider ?? agent.provider,
        model: body.model ?? agent.model,
        abilities: body.abilities ?? agent.abilities,
        prompt: body.prompt ?? agent.prompt,
        avatar: body.avatar ?? agent.avatar,
        system_prompt: body.systemPrompt ?? agent.systemPrompt,
      })
      writeJson(res, 200, { ok: true, agent: store.getAgent(id) })
      return
    }
    if (rest.length === 2 && method === 'DELETE') {
      store.deleteAgent(rest[1])
      writeJson(res, 200, { ok: true, deleted: rest[1] })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // 多 Agent 协作平台：频道完整 CRUD + 成员管理
  if (rest[0] === 'channels') {
    if (rest.length === 1 && method === 'GET') {
      writeJson(res, 200, { ok: true, channels: store.listChannels() })
      return
    }
    if (rest.length === 1 && method === 'POST') {
      const body = await readJsonBody(req)
      const me = store.getMe()
      const channel = store.createChannel({
        name: String(body.name ?? '').trim() || '新频道',
        description: body.description ?? '',
        ownerType: 'user',
        ownerId: me?.id ?? 'local',
      })
      // 创建者自动加入频道成员（user）。
      if (me) store.addChannelMember(channel.id, { memberType: 'user', memberId: me.id })
      writeJson(res, 201, { ok: true, channel })
      return
    }
    if (rest.length === 2 && method === 'GET') {
      const id = rest[1]
      const channel = store.getChannel(id)
      if (!channel) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      const members = store.listChannelMembers(id)
      writeJson(res, 200, { ok: true, channel, members })
      return
    }
    if (rest.length === 2 && method === 'PUT') {
      const id = rest[1]
      const channel = store.getChannel(id)
      if (!channel) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      const body = await readJsonBody(req)
      store.updateChannel(id, { name: body.name ?? channel.name, description: body.description ?? channel.description })
      writeJson(res, 200, { ok: true, channel: store.getChannel(id) })
      return
    }
    if (rest.length === 2 && method === 'DELETE') {
      store.deleteChannel(rest[1])
      writeJson(res, 200, { ok: true, deleted: rest[1] })
      return
    }
    // 成员：GET/POST/DELETE /channels/:id/members
    if (rest.length === 3 && rest[2] === 'members') {
      const id = rest[1]
      const channel = store.getChannel(id)
      if (!channel) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      if (method === 'GET') {
        writeJson(res, 200, { ok: true, channelId: id, members: store.listChannelMembers(id) })
        return
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        store.addChannelMember(id, { memberType: body.memberType ?? 'agent', memberId: String(body.memberId ?? '') })
        writeJson(res, 200, { ok: true, channelId: id })
        return
      }
      if (method === 'DELETE') {
        const body = await readJsonBody(req)
        store.removeChannelMember(id, body.memberType ?? 'agent', String(body.memberId ?? ''))
        writeJson(res, 200, { ok: true, channelId: id })
        return
      }
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    // 消息：GET/POST /channels/:id/messages
    if (rest.length === 3 && rest[2] === 'messages') {
      const id = rest[1]
      const channel = store.getChannel(id)
      if (!channel) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      if (method === 'GET') {
        writeJson(res, 200, { ok: true, channelId: id, messages: store.listChannelMessages(id) })
        return
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        const senderType = body.senderType ?? 'user'
        const content = String(body.content ?? '')
        const msg = store.addChannelMessage(id, {
          senderType,
          senderId: String(body.senderId ?? ''),
          content,
          threadParentId: body.threadParentId ?? undefined,
        })
        // 用户/Agent 消息派发：@定向（按 Agent name 匹配）→ 只发给命中的 Agent；无 @→ 频道内全部 Agent 成员。
        // Agent 成员回复由 flock-runtime 的 handleSessionEvent 落库回 channel_messages，此处异步触发不阻塞响应。
        if (senderType === 'user') {
          const rt = ctx.get('flockRuntime')
          if (rt && typeof rt.dispatchSceneMessage === 'function') {
            const allAgents = channelAgentMembers(store, id)
            const mentionNames = parseAtMentions(content)
            const targets = mentionNames.length
              ? allAgents.filter((a) => mentionNames.includes(a.name))
              : allAgents
            if (targets.length) {
              // 后台派发（不等待 Agent 完成），回复落库到 channel_messages，前端轮询/SSE 刷新可见。
              void rt.dispatchSceneMessage({
                scene: 'channel',
                sceneId: id,
                targetAgents: targets.map((a) => ({ id: a.id, name: a.name, provider: a.provider, model: a.model, prompt: a.prompt })),
                content,
                sinks: undefined,
              }).catch((e) => {
                try { ctx.logger?.warn?.(`[flock-app] channel dispatch failed: ${String(e?.message ?? e)}`) } catch {}
              })
            }
          }
        }
        writeJson(res, 201, { ok: true, message: msg })
        return
      }
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // 多 Agent 协作平台：私信（DM）
  if (rest[0] === 'dms') {
    if (rest.length === 1 && method === 'GET') {
      writeJson(res, 200, { ok: true, dms: store.listDms() })
      return
    }
    if (rest.length === 1 && method === 'POST') {
      const body = await readJsonBody(req)
      const me = store.getMe()
      const agentId = String(body.agentId ?? '')
      if (!agentId) { writeJson(res, 400, { ok: false, error: { code: 'bad-request' } }); return }
      const dm = store.getOrCreateDm(me?.id ?? 'local', agentId)
      writeJson(res, 201, { ok: true, dm })
      return
    }
    // GET/POST /dms/:id/messages
    if (rest.length === 3 && rest[2] === 'messages') {
      const id = rest[1]
      const dm = store.getDm(id)
      if (!dm) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      if (method === 'GET') {
        writeJson(res, 200, { ok: true, dmId: id, messages: store.listDmMessages(id) })
        return
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        const senderType = body.senderType ?? 'user'
        const msg = store.addDmMessage(id, {
          senderType,
          senderId: String(body.senderId ?? ''),
          content: String(body.content ?? ''),
        })
        // 私信派发：发给该 DM 对应的 Agent（dm.user_id/agent_id）。Agent 回复落库回 dm_messages。
        if (senderType === 'user') {
          const dm = store.getDm(id)
          const agentDef = dm ? store.getAgent(dm.agentId) : undefined
          if (agentDef) {
            const rt = ctx.get('flockRuntime')
            if (rt && typeof rt.dispatchSceneMessage === 'function') {
              void rt.dispatchSceneMessage({
                scene: 'dm',
                sceneId: id,
                targetAgents: [{ id: agentDef.id, name: agentDef.name, provider: agentDef.provider, model: agentDef.model, prompt: agentDef.prompt }],
                content: String(body.content ?? ''),
                sinks: undefined,
              }).catch((e) => {
                try { ctx.logger?.warn?.(`[flock-app] dm dispatch failed: ${String(e?.message ?? e)}`) } catch {}
              })
            }
          }
        }
        writeJson(res, 201, { ok: true, message: msg })
        return
      }
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    if (rest.length === 2 && method === 'DELETE') {
      store.deleteDm(rest[1])
      writeJson(res, 200, { ok: true, deleted: rest[1] })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // 多 Agent 协作平台：知识文档（knowledge_docs 第二期）
  if (rest[0] === 'knowledge') {
    if (rest.length === 1 && method === 'GET') {
      writeJson(res, 200, { ok: true, docs: store.listKnowledgeDocs() })
      return
    }
    if (rest.length === 1 && method === 'POST') {
      const body = await readJsonBody(req)
      const me = store.getMe()
      const doc = store.createKnowledgeDoc({
        title: String(body.title ?? '').trim() || '未命名文档',
        content: String(body.content ?? ''),
        ownerType: body.ownerType ?? 'user',
        ownerId: body.ownerId ?? me?.id ?? 'local',
        channelId: body.channelId ?? undefined,
      })
      writeJson(res, 201, { ok: true, doc })
      return
    }
    if (rest.length === 2 && method === 'GET') {
      const doc = store.getKnowledgeDoc(rest[1])
      if (!doc) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      writeJson(res, 200, { ok: true, doc })
      return
    }
    if (rest.length === 2 && method === 'PUT') {
      const doc = store.getKnowledgeDoc(rest[1])
      if (!doc) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      const body = await readJsonBody(req)
      store.updateKnowledgeDoc(rest[1], { title: body.title ?? doc.title, content: body.content ?? doc.content })
      writeJson(res, 200, { ok: true, doc: store.getKnowledgeDoc(rest[1]) })
      return
    }
    if (rest.length === 2 && method === 'DELETE') {
      store.deleteKnowledgeDoc(rest[1])
      writeJson(res, 200, { ok: true, deleted: rest[1] })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // 多 Agent 协作平台：看板（boards + board_tasks 第二期）
  if (rest[0] === 'boards') {
    if (rest.length === 1 && method === 'GET') {
      writeJson(res, 200, { ok: true, boards: store.listBoards() })
      return
    }
    if (rest.length === 1 && method === 'POST') {
      const body = await readJsonBody(req)
      const me = store.getMe()
      const board = store.createBoard({
        name: String(body.name ?? '').trim() || '新看板',
        description: body.description ?? '',
        ownerType: 'user',
        ownerId: me?.id ?? 'local',
      })
      writeJson(res, 201, { ok: true, board })
      return
    }
    if (rest.length === 2 && method === 'GET') {
      const board = store.getBoard(rest[1])
      if (!board) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      const tasks = store.listBoardTasks(rest[1])
      writeJson(res, 200, { ok: true, board, tasks })
      return
    }
    if (rest.length === 2 && method === 'PUT') {
      const board = store.getBoard(rest[1])
      if (!board) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      const body = await readJsonBody(req)
      store.updateBoard(rest[1], { name: body.name ?? board.name, description: body.description ?? board.description })
      writeJson(res, 200, { ok: true, board: store.getBoard(rest[1]) })
      return
    }
    if (rest.length === 2 && method === 'DELETE') {
      store.deleteBoard(rest[1])
      writeJson(res, 200, { ok: true, deleted: rest[1] })
      return
    }
    // 任务：GET/POST /boards/:id/tasks
    if (rest.length === 3 && rest[2] === 'tasks') {
      const board = store.getBoard(rest[1])
      if (!board) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
      if (method === 'GET') {
        writeJson(res, 200, { ok: true, boardId: rest[1], tasks: store.listBoardTasks(rest[1]) })
        return
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        const task = store.createBoardTask({
          boardId: rest[1],
          title: String(body.title ?? '').trim() || '新任务',
          description: body.description ?? '',
          assigneeType: body.assigneeType ?? undefined,
          assigneeId: body.assigneeId ?? undefined,
          status: body.status ?? 'todo',
          priority: body.priority ?? 'normal',
          blockedBy: body.blockedBy ? JSON.stringify(body.blockedBy) : undefined,
        })
        writeJson(res, 201, { ok: true, task })
        return
      }
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // 多 Agent 协作平台：看板任务单条（PUT/DELETE /boards/tasks/:id）
  if (rest[0] === 'tasks' && rest.length === 2) {
    const task = store.getBoardTask(rest[1])
    if (!task) { writeJson(res, 404, { ok: false, error: { code: 'not-found' } }); return }
    if (method === 'PUT') {
      const body = await readJsonBody(req)
      store.updateBoardTask(rest[1], {
        title: body.title,
        description: body.description,
        assigneeType: body.assigneeType,
        assigneeId: body.assigneeId,
        status: body.status,
        priority: body.priority,
        blockedBy: body.blockedBy !== undefined ? JSON.stringify(body.blockedBy) : undefined,
      })
      writeJson(res, 200, { ok: true, task: store.getBoardTask(rest[1]) })
      return
    }
    if (method === 'DELETE') {
      store.deleteBoardTask(rest[1])
      writeJson(res, 200, { ok: true, deleted: rest[1] })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // settings：设置功能（capabilities / general / general/*）。
  if (rest[0] === 'settings') {
    // 顶层兜底：任何未捕获 rejection 都转 500，绝不冒泡干掉 DSH 进程。
    handleSettingsV1(ctx, rest.slice(1), method, req, res).catch((e) => {
      try { writeJson(res, 500, { ok: false, error: { code: 'settings-error', message: String(e) } }) } catch { /* res 已结束 */ }
    })
    return
  }

  // uploads：把用户所选附件落盘到会话工作区（供 Agent 读取真实文件，而非仅文件名文本）。
  if (rest.length === 1 && rest[0] === 'uploads') {
    if (method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
    const body = await readJsonBody(req)
    const name = String(body.name ?? '').trim().replace(/[\\/]+/g, '_') || 'file'
    const data = String(body.data ?? '')
    const cid = String(body.conversationId ?? '')
    if (!data) { writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'data required' } }); return }
    try {
      // 落盘目录：会话工作区（Agent 的 cwd）；未设工作区则用默认 Flock workspace。
      const conv = cid ? store.getConversation(cid) : undefined
      const ws = (conv && conv.workspace) || (process.env.DSH_HOME ? resolve(process.env.DSH_HOME, '..', 'workspace') : '.')
      const dir = join(ws, 'uploads')
      await mkdir(dir, { recursive: true })
      // base64 解码容忍 data URL / 纯 base64
      let b64 = data
      if (b64.includes(',')) b64 = b64.slice(b64.indexOf(',') + 1)
      b64 = b64.replace(/\s+/g, '')
      const buf = Buffer.from(b64, 'base64')
      // 防重名：目标已存在则加序号，避免覆盖用户已有文件
      const base = extname(name) ? name.slice(0, -extname(name).length) : name
      const ext = extname(name)
      let final = join(dir, name)
      let i = 1
      const exists = async (p) => { try { await access(p); return true } catch { return false } }
      while (await exists(final)) { final = join(dir, `${base}-${i++}${ext}`) }
      await writeFile(final, buf)
      writeJson(res, 200, { ok: true, path: final, name: name })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'upload-failed', message: String(e) } })
    }
    return
  }

  // fs/list：列出目录下的文件/子目录（供 @ 文件引用）
  if (rest.length === 2 && rest[0] === 'fs' && rest[1] === 'list') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.listDirectory !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    const dir = url.searchParams.get('dir') ?? ''
    try {
      const items = await rt.listDirectory(dir)
      writeJson(res, 200, { ok: true, dir, items })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  // config：新建会话默认配置（模型/权限 + 可选）
  if (rest.length === 1 && rest[0] === 'config') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.defaultConfig !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    try {
      writeJson(res, 200, { ok: true, config: rt.defaultConfig() })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  // catalog/model：模型候选目录（下拉用）
  if (rest.length === 2 && rest[0] === 'catalog' && rest[1] === 'model') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.modelCatalog !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    try {
      const c = await rt.modelCatalog()
      writeJson(res, 200, { ok: true, catalog: c })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  // catalog/presets：可选模式（agent preset 列表）
  if (rest.length === 2 && rest[0] === 'catalog' && rest[1] === 'presets') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.listPresets !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    try {
      const p = await rt.listPresets()
      writeJson(res, 200, { ok: true, presets: p })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  // catalog/workspaces：可选工作空间（“选择项目”）
  if (rest.length === 2 && rest[0] === 'catalog' && rest[1] === 'workspaces') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.listWorkspaces !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    try {
      const w = rt.listWorkspaces()
      writeJson(res, 200, { ok: true, workspaces: w })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  // approvals：权限审批未决列表 + 决策回传
  if (rest.length === 1 && rest[0] === 'approvals') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.listPendingApprovals !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    writeJson(res, 200, { ok: true, approvals: rt.listPendingApprovals() })
    return
  }
  if (rest.length === 2 && rest[0] === 'approvals') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.resolveApproval !== 'function') { writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } }); return }
    if (method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
    const body = await readJsonBody(req)
    const r = rt.resolveApproval(rest[1], body.decision)
    r.ok ? writeJson(res, 200, { ok: true, approvalId: rest[1] }) : writeJson(res, 404, { ok: false, error: { code: r.reason ?? 'not-found' } })
    return
  }

  // user-questions：Agent 询问用户做决策（ask_user_question）——未决决策列表 + 提交答案。
  if (rest.length === 1 && rest[0] === 'user-questions') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.listPendingQuestions !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    writeJson(res, 200, { ok: true, questions: rt.listPendingQuestions() })
    return
  }
  if (rest.length === 2 && rest[0] === 'user-questions') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.resolveQuestion !== 'function') { writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } }); return }
    if (method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } }); return }
    const body = await readJsonBody(req)
    const r = rt.resolveQuestion(rest[1], body.answers)
    r.ok ? writeJson(res, 200, { ok: true, questionId: rest[1] }) : writeJson(res, 404, { ok: false, error: { code: r.reason ?? 'not-found' } })
    return
  }

  // catalog/skills：列出可用技能（供 / 菜单“技能”分组）
  if (rest.length === 2 && rest[0] === 'catalog' && rest[1] === 'skills') {
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.listSkills !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    try {
      const s = await rt.listSkills()
      writeJson(res, 200, { ok: true, skills: s })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  if (rest.length === 1 && rest[0] === 'conversations') {
    if (method === 'GET') {
      writeJson(res, 200, { ok: true, conversations: store.listConversations() })
      return
    }
    if (method === 'POST') {
      const body = await readJsonBody(req)
      const created = store.createConversation({
        kind: body.kind,
        agentId: body.agentId,
        title: body.title,
        presetId: body.presetId,
        workspace: body.workspace,
      })
      writeJson(res, 201, { ok: true, conversation: created })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'rename') {
    const id = rest[1]
    const conv = store.getConversation(id)
    if (!conv) {
      writeJson(res, 404, { ok: false, error: { code: 'not-found', conversationId: id } })
      return
    }
    if (method === 'POST') {
      const body = await readJsonBody(req)
      const title = String(body.title ?? '').trim().slice(0, 80)
      if (title) {
        store.renameConversation(id, title)
        writeJson(res, 200, { ok: true, conversationId: id, title })
      } else {
        writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'title required' } })
      }
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // conversations/:id/workspace：更新会话工作目录（“选择项目”后应用到当前会话）。
  if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'workspace') {
    const id = rest[1]
    const conv = store.getConversation(id)
    if (!conv) {
      writeJson(res, 404, { ok: false, error: { code: 'not-found', conversationId: id } })
      return
    }
    if (method !== 'POST') {
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    const body = await readJsonBody(req)
    const workspace = String(body.workspace ?? '').trim()
    if (!workspace) {
      writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'workspace required' } })
      return
    }
    store.setWorkspace(id, workspace)
    writeJson(res, 200, { ok: true, conversationId: id, workspace })
    return
  }

  // conversations/:id/pin：设置会话置顶状态（置顶/取消置顶）。
  if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'pin') {
    const id = rest[1]
    const conv = store.getConversation(id)
    if (!conv) {
      writeJson(res, 404, { ok: false, error: { code: 'not-found', conversationId: id } })
      return
    }
    if (method !== 'POST') {
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    const body = await readJsonBody(req)
    const pinned = body.pinned === true || body.pinned === 1
    store.setPinned(id, pinned)
    writeJson(res, 200, { ok: true, conversationId: id, pinned })
    return
  }

  // conversations/:id/abort：中止当前运行的 Agent 任务（停止按钮）。
  if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'abort') {
    const id = rest[1]
    const conv = store.getConversation(id)
    if (!conv) {
      writeJson(res, 404, { ok: false, error: { code: 'not-found', conversationId: id } })
      return
    }
    if (method !== 'POST') {
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.abort !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    try {
      rt.abort(id)
      writeJson(res, 200, { ok: true, conversationId: id, aborted: true })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'subagents') {
    const id = rest[1]
    const conv = store.getConversation(id)
    if (!conv) {
      writeJson(res, 404, { ok: false, error: { code: 'not-found', conversationId: id } })
      return
    }
    if (method !== 'GET') {
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.listSubagents !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    try {
      const subagents = await rt.listSubagents(id)
      writeJson(res, 200, { ok: true, conversationId: id, subagents })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  // conversations/:id/subagents/:subagentId/trajectory —— 读取某子 Agent 会话的轨迹（思考/文本/工具调用）。
  if (rest.length === 5 && rest[0] === 'conversations' && rest[2] === 'subagents' && rest[4] === 'trajectory') {
    const id = rest[1]
    const subagentId = rest[3]
    const conv = store.getConversation(id)
    if (!conv) {
      writeJson(res, 404, { ok: false, error: { code: 'not-found', conversationId: id } })
      return
    }
    if (method !== 'GET') {
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    const rt = ctx.get('flockRuntime')
    if (!rt || typeof rt.subagentTrajectory !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    try {
      const trajectory = await rt.subagentTrajectory(id, subagentId)
      writeJson(res, 200, { ok: true, conversationId: id, subagentId, trajectory })
    } catch (e) {
      writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
    }
    return
  }

  if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'messages') {
    const id = rest[1]
    const conv = store.getConversation(id)
    if (!conv) {
      writeJson(res, 404, { ok: false, error: { code: 'not-found', conversationId: id } })
      return
    }
    if (method === 'GET') {
      writeJson(res, 200, { ok: true, conversationId: id, messages: store.listMessages(id) })
      return
    }
    if (method === 'POST') {
      const body = await readJsonBody(req)
      const content = String(body.content ?? '').trim()
      // 先落一条 user 消息（无论模型是否可用，用户输入都是持久事实）。
      // 落库用可读文本（去 mention ID / 引用行），发送给 DSH 用原样 content（供 Agent 解析）。
      const userMsg = store.addMessage(id, { role: 'user', content: readableUserText(content) })
      const rt = ctx.get('flockRuntime')
      const wantsSse = (req.headers.accept ?? '').includes('text/event-stream')

      if (!rt || !content) {
        // 无运行时（B1-2 回落）或空消息：仅落库。
        writeJson(res, 201, { ok: true, message: userMsg, streaming: false })
        return
      }

      // SSE 流式：POST messages → text/event-stream，把 assistant 增量实时回推。
      if (wantsSse) {
        store.setConversationStatus(id, 'running')
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        const sse = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
        sse({ type: 'message_start', conversationId: id, userMessageId: userMsg.id })
        // SSE 心跳：子 Agent 后台运行时可长时间无数据，浏览器 fetch 空闲会超时断开
        // （报 Load failed）。这里定期写一条 SSE 注释行保活；前端按 `data:` 解析会忽略它。
        const heartbeat = setInterval(() => {
          try { res.write(`: ping\n\n`) } catch { /* 连接已断 */ }
        }, 15000)
        const done = (err) => {
          clearInterval(heartbeat)
          if (err) {
            const fe = friendlyModelError(err)
            sse({ type: 'error', code: fe.code, message: fe.message, conversationId: id })
          } else {
            sse({ type: 'message_end', conversationId: id })
            sse({ type: 'run_status', conversationId: id, status: 'idle' })
          }
          store.setConversationStatus(id, err ? 'error' : 'idle')
          res.end()
        }
        try {
          await rt.stream(id, content, {
            delta: (text) => sse({ type: 'delta', conversationId: id, text }),
            meta: (proc) => sse({ type: 'proc', conversationId: id, proc }),
            // 完整 assistant 消息（对齐官方 trajectory 以 assistant/message 为权威），
            // 让同一 turn 内子 Agent 派发后的多段输出能逐条显示。turm 供前端把子任务内联到对应那一次对话。
            message: (text, turn) => sse({ type: 'assistant_message', conversationId: id, text, turn }),
            end: () => done(),
            error: (e) => done(e),
          })
        } catch (err) {
          done(err)
        }
        return
      }

      // 非 SSE：同步发送，返回 user 消息（对话回写异步落库）。
      try {
        await rt.send(id, content)
        store.setConversationStatus(id, 'running')
      } catch (err) {
        store.setConversationStatus(id, 'error')
        writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(err) } })
        return
      }
      writeJson(res, 201, { ok: true, message: userMsg, streaming: false })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // session/:id/model、session/:id/permission：当前会话模型/推理级别与权限的读写。
  if (rest.length === 3 && rest[0] === 'session') {
    const id = rest[1]
    const rt = ctx.get('flockRuntime')
    if (!rt) {
      writeJson(res, 503, { ok: false, error: { code: 'no-runtime' } })
      return
    }
    const conv = store.getConversation(id)
    if (!conv) {
      writeJson(res, 404, { ok: false, error: { code: 'not-found', conversationId: id } })
      return
    }
    if (rest[2] === 'model') {
      if (method === 'GET') {
        try {
          const m = await rt.sessionModel(id)
          writeJson(res, 200, { ok: true, conversationId: id, model: m })
        } catch (e) {
          writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
        }
        return
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        try {
          const sel = await rt.selectModel(id, {
            provider: body.provider,
            model: body.model,
            reasoningEffort: body.reasoningEffort,
          })
          writeJson(res, 200, { ok: true, conversationId: id, model: sel })
        } catch (e) {
          writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
        }
        return
      }
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    if (rest[2] === 'permission') {
      if (method === 'GET') {
        try {
          const p = await rt.sessionPermission(id)
          writeJson(res, 200, { ok: true, conversationId: id, permission: p })
        } catch (e) {
          writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
        }
        return
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        try {
          const p = await rt.setPermission(id, body.preset)
          writeJson(res, 200, { ok: true, conversationId: id, permission: p.preset })
        } catch (e) {
          writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
        }
        return
      }
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    if (rest[2] === 'commands') {
      if (method === 'GET') {
        try {
          const cmds = await rt.listCommands(id)
          writeJson(res, 200, { ok: true, conversationId: id, commands: cmds })
        } catch (e) {
          writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(e) } })
        }
        return
      }
      writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
      return
    }
    writeJson(res, 404, { ok: false, error: { code: 'not-found', path: url.pathname } })
    return
  }

  writeJson(res, 404, { ok: false, error: { code: 'not-found', path: url.pathname } })
}

export function apply(ctx) {
  const dbPath = defaultDbPath()
  const store = openFlockDb(dbPath)

  // flock-runtime 依赖的落库服务：assistant 消息与会话状态写回 flock.sqlite。
  const flockStore = {
    addMessage: (conversationId, msg) => store.addMessage(conversationId, msg),
    listMessages: (conversationId) => store.listMessages(conversationId),
    getConversation: (id) => store.getConversation(id),
    createConversation: (opts) => store.createConversation(opts),
    setConversationSessionId: (id, dshSessionId) =>
      store.setConversationSessionId(id, dshSessionId),
    setConversationStatus: (id, status) => store.setConversationStatus(id, status),
    setWorkspace: (id, workspace) => store.setWorkspace(id, workspace),
    setPinned: (id, pinned) => store.setPinned(id, pinned),
    renameConversation: (id, title) => store.renameConversation(id, title),
    // 多 Agent 协作平台：频道/私信场景的落库服务（flock-runtime 的 handleSessionEvent 会写 Agent 回复）。
    addChannelMessage: (channelId, msg) => store.addChannelMessage(channelId, msg),
    listChannelMessages: (channelId) => store.listChannelMessages(channelId),
    addDmMessage: (dmId, msg) => store.addDmMessage(dmId, msg),
    listDmMessages: (dmId) => store.listDmMessages(dmId),
  }
  ctx.provide('flockStore', flockStore)

  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'prefix',
      path: '/flock/v1',
      handler: (req, res) => handleV1(ctx, store, req, res),
    })
    return () => {
      if (typeof dispose === 'function') dispose()
      if (typeof ctx.get?.('flockRuntime')?.dispose === 'function') {
        // 可选：无运行时无需清理；run-loop 清理由运行时自身负责。
      }
      store.close()
    }
  }, '@flock/dsh-app: /flock/v1 routes + flockStore')
}
