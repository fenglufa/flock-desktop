/**
 * @flock/dsh-app — Flock 产品域 host 插件。
 *
 * 在 dsh 的 webserver 上注册 `/flock/v1` 前缀路由，提供：
 *   GET  /flock/v1/health
 *   GET  /flock/v1/conversations           最近会话列表
 *   POST /flock/v1/conversations           新建会话
 *   GET  /flock/v1/conversations/:id/messages  消息历史
 *   POST /flock/v1/conversations/:id/messages  落一条 user 消息（B1-2 不跑模型；B1-3 接 run）
 *
 * 依据：docs/DeepSeekHarness插件开发手册.md §5.1、docs/Flock产品需求与技术说明v2.0.md §10。
 * - 触发方式：webServer.register({kind:'prefix', path:'/flock/v1', handler})
 * - 可卸载：ctx.effect(() => dispose)
 * - 禁止 import 深 dsh 会话内部实现；对话执行交给 flock-runtime（B1-3）。
 */

import { openFlockDb, defaultDbPath } from './db.js'

export const name = 'flock-app'

/** host 侧依赖；SQLite 产品库在 apply 内自建（node:sqlite）。 */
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

/** `/flock/v1/...` 前缀（由注册行为首段）；本函数做其后的一段/两段分发。 */
async function handleV1(store, req, res) {
  const url = new URL(req.url ?? '/', 'http://dsh.internal')
  // 去掉固定前缀 `/flock/v1` 与其可能的尾斜杠
  const rest = (url.pathname.replace(/^\/flock\/v1\/?/, '') || '').split('/').filter(Boolean)
  const method = req.method ?? 'GET'

  if (rest.length === 0 || (rest.length === 1 && rest[0] === 'health')) {
    writeJson(res, 200, { ok: true, service: 'flock-app' })
    return
  }

  // conversations（无 id）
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
      })
      writeJson(res, 201, { ok: true, conversation: created })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  // conversations/:id/messages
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
      const msg = store.addMessage(id, { role: body.role ?? 'user', content: body.content ?? '' })
      writeJson(res, 201, { ok: true, message: msg })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
    return
  }

  writeJson(res, 404, { ok: false, error: { code: 'not-found', path: url.pathname } })
}

export function apply(ctx) {
  const dbPath = defaultDbPath()
  const store = openFlockDb(dbPath)
  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'prefix',
      path: '/flock/v1',
      handler: (req, res) => handleV1(store, req, res),
    })
    return () => {
      if (typeof dispose === 'function') dispose()
      store.close()
    }
  }, '@flock/dsh-app: /flock/v1 routes + flock.sqlite')
}
