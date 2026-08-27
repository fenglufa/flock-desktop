/**
 * @flock/dsh-app — Flock 产品域 host 插件。
 *
 * B1 最小形态：在 dsh 的 webserver 上注册 `/flock/v1` 前缀路由，先提供
 * `GET /flock/v1/health`（信号量），后续在同一个 handler 里扩展 conversations
 * CRUD / SQLite / SSE。
 *
 * 依据：docs/DeepSeekHarness插件开发手册.md §5.1、docs/Flock产品需求与技术说明v2.0.md §10。
 * - 触发方式：webServer.register({kind:'prefix', path:'/flock/v1', handler})
 * - 可卸载：ctx.effect(() => dispose)
 * - 禁止 import 深 dsh 会话内部实现；对话执行交给 flock-runtime（后续）。
 */

export const name = 'flock-app'

/** host 侧只依赖 webServer；后续 + sessions / sqlite 时再扩展 inject 列表。 */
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

/** /flock/v1 分发器：B1 只有 health，其余 404。 */
function handleV1(req, res) {
  const url = new URL(req.url ?? '/', 'http://dsh.internal')
  const path = url.pathname
  // /flock/v1 前缀由本插件独占；handle 只负责其后的一级路径。
  if (path === '/flock/v1' || path === '/flock/v1/health') {
    writeJson(res, 200, { ok: true, service: 'flock-app', path })
    return
  }
  writeJson(res, 404, { ok: false, error: { code: 'not-found', path } })
}

export function apply(ctx) {
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/flock/v1',
      handler: (req, res) => handleV1(req, res),
    }),
  )
}
