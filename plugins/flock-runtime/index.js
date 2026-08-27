/**
 * @flock/dsh-runtime — Flock 对话执行插件（host）。
 *
 * 唯一允许深入 `ctx.sessions` / `ctx.agents` 的包（v2.0 §11.4）。
 * - provide `ctx.flockRuntime`：ensureSession / send / abort
 * - 经 `agent.followup(createFlockUserMessage(text))` 把用户消息投进 agent inbox 并唤醒 driver
 * - 事件订阅：`session/event` 在**宿主 ctx** 订阅即可收到（对齐官方 dsh-session-persistence），
 *   用 session.id 反查 conversation；DSH 产出 `assistant/message` 时经 flockStore 落回 flock.sqlite。
 * - 注意：`session/event` 的负载是 `{ type, seq, data, … }`，assistant 消息在 `event.data.message`。
 *
 * 依据：dsh-host-apiproxy（官方 web 后端）的真实用法 + docs/Flock产品需求与技术说明v2.0.md。
 * DSH 事件内部名变化时"只改本包"（v2.0 §14 风险表）。
 */

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

export const name = 'flock-runtime'

/** agents/sessions 是执行；flockStore 是 flock-app 提供的落库服务（单向依赖，无循环）。 */
export const inject = ['agents', 'sessions', 'flockStore']

/**
 * 构造一条 user 消息（内联 dsh-llm 的 createUserMessage 最小实现）。
 * 刻意不 import @deepseek-ai/dsh-llm：link 包无法跨包解析其依赖（pnpm link 隔离），
 * 消息结构只要 { id, role:'user', content, source } 满足 agent.followup 契约即可。
 */
function createFlockUserMessage(text) {
  return structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'plugin', plugin: 'flock' },
  })
}

/** 推导对话工作目录：FLOCK_CWD 覆盖 > DSH_HOME 上级 /workspace。 */
function conversationCwd() {
  if (process.env.FLOCK_CWD) return process.env.FLOCK_CWD
  const home = process.env.DSH_HOME || '.'
  return resolve(home, '..', 'workspace')
}

/** 从 ContentBlock[] 拼接纯文本。 */
function textOf(contentBlocks) {
  if (!Array.isArray(contentBlocks)) return ''
  return contentBlocks
    .map((b) => (b && (b.type === 'text' || b.type === 'output_text') ? b.text ?? '' : ''))
    .join('')
}

export function apply(ctx) {
  // conversationId → { agent, sessionId }
  const byConv = new Map()
  // sessionId → conversationId（事件反查）
  const bySession = new Map()
  // conversationId → 当前活跃 run 的回调 sinks（{ delta, end, error }）
  const activeRun = new Map()

  /**
   * 把 DSH 产生的流式文本/最终回写/run 结束转发给调用方。
   * 官方 dsh-session-persistence 用宿主 ctx 订阅 `session/event` 即可收到事件，
   * 这里同一订阅同时负责：流式 delta 泵给 SSE、assistant 落库、状态与 run 生命周期。
   */
  function handleSessionEvent(session, event) {
    try {
      if (!event || typeof event.type !== 'string') return
      const conversationId = bySession.get(session.id)
      if (!conversationId) return // 非 Flock 发起的会话不处理
      const run = activeRun.get(conversationId)

      if (event.type === 'assistant/chunk') {
        const chunk = event.data?.chunk
        if (run && chunk && chunk.type === 'text-delta' && chunk.text) {
          run.delta(chunk.text)
        }
        return
      }
      if (event.type === 'assistant/message') {
        const am = event.data?.message
        const content = am ? textOf(am.content) : ''
        if (content) {
          ctx.flockStore.addMessage(conversationId, { role: 'assistant', content })
          ctx.flockStore.setConversationStatus(conversationId, 'idle')
        }
        return
      }
      if (event.type === 'assistant/error') {
        ctx.flockStore.setConversationStatus(conversationId, 'error')
        run?.error?.(event.data?.error ?? new Error('assistant error'))
        return
      }
      if (event.type === 'turn/end') {
        // 该 conversation 当前 run（SSE）结束。
        if (run) {
          activeRun.delete(conversationId)
          run.end()
        }
      }
    } catch (err) {
      ctx.logger?.error?.(`[flock-runtime] handle session/event failed: ${err?.stack ?? err}`)
    }
  }
  ctx.on('session/event', handleSessionEvent)

  /** 取（或创建）conversation 对应的 live agent/session。 */
  async function ensureSession(conv) {
    const existing = byConv.get(conv.id)
    if (existing?.agent && ctx.agents.get(existing.sessionId)) {
      return existing
    }
    // 有 dsh_session_id 且进程内有 live session → 复用它。
    let sessionId = conv.dshSessionId
    if (sessionId && ctx.sessions.get(sessionId)) {
      const agent = ctx.agents.get(sessionId)
      if (agent) {
        const entry = { agent, sessionId }
        byConv.set(conv.id, entry)
        bySession.set(sessionId, conv.id)
        return entry
      }
    }
    // 否则创建一个 agent+session（以 conversation.id 作为稳定 sessionId）。
    if (!sessionId) sessionId = conv.id
    const handle = await ctx.agents.create({
      sessionId,
      meta: { cwd: conversationCwd() },
      // persona 的 {{model}}/{{provider}} 占位需要显式模型，否则 turn 以
      // "prompt variable {{model}} has no value" 报错。默认对齐 flock profile 的
      // agent-default-model（deepseek-official / deepseek-v4-flash），可用 env 覆盖。
      agentOptions: {
        provider: process.env.FLOCK_PROVIDER ?? 'deepseek-official',
        model: process.env.FLOCK_MODEL ?? 'deepseek-v4-flash',
      },
    })
    const entry = { agent: handle.agent, sessionId }
    byConv.set(conv.id, entry)
    bySession.set(sessionId, conv.id)
    ctx.flockStore.setConversationSessionId(conv.id, sessionId)
    return entry
  }

  /**
   * 发送一条用户消息，并可选挂载本次 run 的回调 sinks。落库职责由调用方负责。
   * @param {boolean} sinks.delta - 流式文本增量
   * @param {() => void} sinks.end - run 结束
   * @param {(e) => void} sinks.error - run 出错
   */
  async function send(conversationId, text, sinks) {
    const conv = ctx.flockStore.getConversation(conversationId)
    if (!conv) throw new Error(`conversation not found: ${conversationId}`)
    const { agent } = await ensureSession(conv)
    if (sinks) activeRun.set(conversationId, sinks)
    const message = createFlockUserMessage(text)
    agent.followup(message)
    return { accepted: true, sessionId: agent.id }
  }

  /** 流式对话：发送消息并挂载本次 run 的 sinks（delta/end/error）。返回 send 的 Promise。 */
  function stream(conversationId, text, sinks) {
    return send(conversationId, text, sinks)
  }

  /** 中止当前运行。 */
  function abort(conversationId) {
    const entry = byConv.get(conversationId)
    entry?.agent?.cancel('user-abort')
    activeRun.delete(conversationId)
  }

  ctx.provide('flockRuntime', {
    ensureSession: (conv) => ensureSession(conv),
    send,
    stream,
    abort,
  })
}
