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

/** `/flock/v1/...` 分发。ctx 供 POST messages 转发到 flock-runtime。 */
async function handleV1(ctx, store, req, res) {
  const url = new URL(req.url ?? '/', 'http://dsh.internal')
  const rest = (url.pathname.replace(/^\/flock\/v1\/?/, '') || '').split('/').filter(Boolean)
  const method = req.method ?? 'GET'

  if (rest.length === 0 || (rest.length === 1 && rest[0] === 'health')) {
    writeJson(res, 200, { ok: true, service: 'flock-app' })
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
      })
      writeJson(res, 201, { ok: true, conversation: created })
      return
    }
    writeJson(res, 405, { ok: false, error: { code: 'method-not-allowed', method } })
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
      const userMsg = store.addMessage(id, { role: 'user', content })
      // 委托 flock-runtime 触发真实对话（无该插件则仅落库，B1-2 回落行为）。
      try {
        const rt = ctx.get('flockRuntime')
        if (rt && content) {
          await rt.send(id, content)
          store.setConversationStatus(id, 'running')
        }
      } catch (err) {
        store.setConversationStatus(id, 'error')
        writeJson(res, 502, { ok: false, error: { code: 'runtime-error', message: String(err) } })
        return
      }
      writeJson(res, 201, { ok: true, message: userMsg })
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

  // flock-runtime 依赖的落库服务：assistant 消息与会话状态写回 flock.sqlite。
  const flockStore = {
    addMessage: (conversationId, msg) => store.addMessage(conversationId, msg),
    listMessages: (conversationId) => store.listMessages(conversationId),
    getConversation: (id) => store.getConversation(id),
    setConversationSessionId: (id, dshSessionId) =>
      store.setConversationSessionId(id, dshSessionId),
    setConversationStatus: (id, status) => store.setConversationStatus(id, status),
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
