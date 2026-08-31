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
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'

export const name = 'flock-runtime'

/** agents/sessions 是执行；flockStore 是 flock-app 提供的落库服务（单向依赖，无循环）。 */
export const inject = ['agents', 'sessions', 'flockStore', 'permissionPresets', 'agentPresets', 'workspaceRegistry']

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
    // source.kind 必须为 'user'：官方 dsh-llm 的 createUserMessage 即用 { kind: 'user' }，
    // 且 session-reference / 其它服务只在 source.kind==='user' 时才处理该消息（解析 @会话 mention、
    // 注入被引用会话快照等）。此前用 'plugin' 导致这些 pre-step 服务跳过本消息。
    source: { kind: 'user' },
  })
}

/** 推导对话工作目录：FLOCK_CWD 覆盖 > DSH_HOME 上级 /workspace。 */
function conversationCwd() {
  if (process.env.FLOCK_CWD) return process.env.FLOCK_CWD
  const home = process.env.DSH_HOME || '.'
  return resolve(home, '..', 'workspace')
}

/** 路径 basename（用于工作空间显示名）。 */
function basenamePath(p) {
  if (!p) return ''
  return String(p).split(/[\\/]/).filter(Boolean).pop() || p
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
  // conversationId → 可变模型选择 { current, assembled }（本插件自管，见下）
  const selectionByConv = new Map()
  // conversationId → Map<childSessionId, turn>：子 Agent 派生时记录其所属 turn，供前端内联子任务。
  const subagentTurnByConv = new Map()
  // 尚未关联 childId 的 subagent 委派（tool/call(subagent) 时入队，subagent/start 时按序消费）。
  const pendingSubagentSpawns = []
  // sceneKey（channelId#agentId 或 dmId#agentId）→ { sceneId, sceneKind, agent, agentId, conversationId }
  // 多 Agent 协作平台：一个 Agent 成员在某频道/私信里的独立执行单元（DSH session），绑定该 Agent 固定 model。
  const sceneAgents = new Map()
  // sessionId → sceneKey（供 session/event 反查该事件属于哪个 scene agent）。
  const sceneAgentBySession = new Map()

  // subagent/start 携带子会话 id（info.id == listChildren 的 child.id），把它绑定到最近一次 subagent 委派的 turn。
  ctx.on('subagent/start', (info) => {
    try {
      if (!info || typeof info.id !== 'string') return
      const spawn = pendingSubagentSpawns.shift()
      if (!spawn) return
      let byChild = subagentTurnByConv.get(spawn.convId)
      if (!byChild) { byChild = new Map(); subagentTurnByConv.set(spawn.convId, byChild) }
      byChild.set(info.id, spawn.turn)
    } catch (_) {}
  })

  /** 默认模型选择（对齐 flock profile 的 agent-default-model，可用 env 覆盖）。 */
  function defaultSelection() {
    return {
      provider: process.env.FLOCK_PROVIDER ?? 'deepseek-official',
      model: process.env.FLOCK_MODEL ?? 'deepseek-v4-flash',
    }
  }

  /**
   * 内联官方 dsh-agent 的 `installModelSelection`：在 agent 的 scoped ctx 上挂两个
   * waterfall 监听，把 selection 应用到 prompt 组装与请求路由。刻意不 import
   * @deepseek-ai/dsh-agent（link 包隔离），照抄其行为即可。
   */
  function installSelection(agent, selection) {
    const agentCtx = agent.ctx
    const disposeAssembly = agentCtx.on('system-prompt/assemble', async (_a, _c, next) => {
      const selected = selection.current
      const assembled = await next()
      selection.assembled = selected
      if (selected === undefined) return assembled
      return {
        ...assembled,
        variables: { ...assembled.variables, provider: selected.provider, model: selected.model },
      }
    })
    const disposeRequest = agentCtx.on('agent/request', async (_payload, next) => {
      const resolved = await next()
      const selected = selection.assembled
      if (selected === undefined) return resolved
      const { reasoningEffort: _inherited, ...rest } = resolved
      return {
        ...rest,
        provider: selected.provider,
        model: selected.model,
        ...(selected.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: selected.reasoningEffort }),
      }
    })
    return () => {
      disposeAssembly()
      disposeRequest()
    }
  }

  /** Flock 产品身份提示词（替换 DSH 默认 identity/persona，使 Agent 自我介绍为 Flock）。 */
  const FLOCK_PERSONA = `你是 Flock，一个多功能的 AI 助手，构建并深度集成在 DeepSeek Harness（@deepseek-ai/dsh）之上。
当你被问及"你是谁""介绍你自己"或类似身份问题时，请回答你是 Flock，而不是 DeepSeek Harness / DSH。
你能通过 DeepSeek 模型与各类本机工具协作完成任务。`

  /**
   * 把 Agent 的 system-prompt 里的默认 harness/persona 段替换为 Flock 身份，
   * 使模型在自我介绍身份时回答"我是 Flock"，而非"DeepSeek Harness"。
   */
  function installFlockIdentity(agent) {
    const agentCtx = agent.ctx
    if (agentCtx._flockIdentityInstalled) return
    agentCtx._flockIdentityInstalled = true
    agentCtx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const assembled = await next()
      if (!assembled || !Array.isArray(assembled.sections)) return assembled
      const persona = assembled.sections.find((s) => s && s.name === 'deployment:persona')
      if (persona) {
        persona.text = FLOCK_PERSONA
      } else {
        assembled.sections.unshift({ name: 'deployment:persona', text: FLOCK_PERSONA })
      }
      return assembled
    })
  }

  /** 当前会话模型：优先已选 selectionRef，其次已组装请求头，最后默认。 */
  function currentModel(agent, selection) {
    if (selection && selection.current !== undefined) return selection.current
    const logged = agent.session.requestHeader?.()?.config
    if (logged !== undefined && logged.model) {
      return { provider: logged.provider, model: logged.model, ...(logged.reasoningEffort !== undefined ? { reasoningEffort: logged.reasoningEffort } : {}) }
    }
    return defaultSelection()
  }

  /**
   * 把 DSH 产生的流式文本/最终回写/run 结束转发给调用方。
   * 官方 dsh-session-persistence 用宿主 ctx 订阅 `session/event` 即可收到事件，
   * 这里同一订阅同时负责：流式 delta 泵给 SSE、assistant 落库、状态与 run 生命周期。
   */
  // 收尾：把累积的 assistant 文本落库并把会话置 idle（幂等）。
  function flushAssistant(conversationId) {
    const run = activeRun.get(conversationId)
    if (!run) return
    if (run.buf && run.buf.trim()) {
      ctx.flockStore.addMessage(conversationId, { role: 'assistant', content: run.buf })
      run.buf = ''
      ctx.flockStore.setConversationStatus(conversationId, 'idle')
    }
  }

  // 结束当前 run 并让其进入完成态。
  function endOk(conversationId) {
    const run = activeRun.get(conversationId)
    // turn/end 兜底：若整个 run 从未经 assistant/message 落库（如非流式/无 message 事件），
    // 但累积了文本，才在此补落一条，避免与 assistant/message 重复。
    if (run && !run.committed) flushAssistant(conversationId)
    if (run) {
      activeRun.delete(conversationId)
      run.end()
    }
  }

  /** 该会话是否还有 running 的子 Agent（后台任务未收尾）。 */
  async function hasRunningSubagents(sessionId) {
    const subagents = ctx.get('subagents')
    if (!subagents || typeof subagents.listChildren !== 'function') return false
    try {
      const list = await subagents.listChildren(sessionId)
      return (Array.isArray(list) ? list : []).some((s) => s && s.kind === 'child' && s.activity === 'running')
    } catch {
      return false
    }
  }

  // turn/end 处理：若该会话仍有 running 子 Agent，说明后续还会有父 Agent 的 turn
  // （子 Agent 完成通知触发），保持 SSE 打开、不结束 run，等下一个 turn 继续推流；
  // 否则才真正结束 run 并关闭 SSE。参考官方 trajectory 以连续 turn 累积同一会话输出。
  async function maybeEndOk(conversationId, sessionId) {
    const run = activeRun.get(conversationId)
    if (!run) return
    if (await hasRunningSubagents(sessionId)) {
      // 子 Agent 仍在后台运行：不删 activeRun、不调 run.end()，SSE 保持打开。
      return
    }
    endOk(conversationId)
  }

  // 结束当前 run 并让其进入错误态。
  function endError(conversationId, err) {
    ctx.flockStore.setConversationStatus(conversationId, 'error')
    const run = activeRun.get(conversationId)
    if (run) {
      activeRun.delete(conversationId)
      run.error?.(err)
    }
  }

  function handleSessionEvent(session, event) {
    try {
      if (!event || typeof event.type !== 'string') return
      const conversationId = bySession.get(session.id)
      if (!conversationId) return // 非 Flock 发起的会话不处理
      const run = activeRun.get(conversationId)
      if (run) {
        if (run.buf === undefined) run.buf = ''
        if (run.committed === undefined) run.committed = false
      }

      if (event.type === 'assistant/chunk') {
        const chunk = event.data?.chunk
        if (!chunk || !run) return
        if (chunk.type === 'text-delta' && chunk.text) {
          run.buf += chunk.text
          run.delta(chunk.text)
        } else if (chunk.type === 'finish') {
          // 一个 run 结束标记；若携带错误则走错误路径。
          const r = chunk.reason
          if (r && (r.kind === 'error' || (r.failure || r.error))) {
            endError(conversationId, r.error ?? r.failure ?? new Error('run failed'))
          } else {
            // 正常 run 结束：不在此落库（权威落库在 assistant/message；无则 turn/end 兜底一次），仅收尾。
            if (run) run.delta('')
          }
        }
        return
      }
      if (event.type === 'assistant/message') {
        const am = event.data?.message
        const content = am ? textOf(am.content) : ''
        const turn = event.data?.turn
        // 多 Agent 平台：若该 session 属于某频道/私信的 Agent 执行单元，回复落库到对应场景表，
        // 并随 SSE 带上 scene 上下文；否则走原有 inbox 落库。
        const sceneKey = sceneAgentBySession.get(session.id)
        const sceneRec = sceneKey ? sceneAgents.get(sceneKey) : undefined
        if (content) {
          if (sceneRec) {
            if (sceneRec.scene === 'channel') ctx.flockStore.addChannelMessage(sceneRec.sceneId, { senderType: 'agent', senderId: sceneRec.agentId, content })
            else if (sceneRec.scene === 'dm') ctx.flockStore.addDmMessage(sceneRec.sceneId, { senderType: 'agent', senderId: sceneRec.agentId, content })
          } else {
            ctx.flockStore.addMessage(conversationId, { role: 'assistant', content, turn })
          }
          // 把【完整消息】推给前端（对齐官方 trajectory：每条 assistant 消息以
          // assistant/message 的完整块为权威）。scene 场景带上 scene 上下文。
          run?.message?.(content, turn, sceneRec ? { scene: sceneRec.scene, sceneId: sceneRec.sceneId, agentId: sceneRec.agentId } : undefined)
          if (run) {
            run.buf = '' // 以完整消息为准
            run.committed = true // 标记已落库，turn/end 不再兜底补落
          }
          ctx.flockStore.setConversationStatus(conversationId, 'idle')
        }
        return
      }
      // —— 过程事件透传：把 Agent 的“干活”步骤（工具调用/上下文注入/步骤边界）推给调用方，
      //    供前端实时渲染步骤条（bash · read · think · 上下文注入…），等待期间也能直观看到进展。——
      if (event.type === 'tool/call') {
        // 识别 subagent 委派工具（subagent / subagent_fork 等）：入队，等 subagent/start 用它关联 child→turn。
        const toolName = event.data?.name
        if (typeof toolName === 'string' && (toolName === 'subagent' || toolName.startsWith('subagent_'))) {
          pendingSubagentSpawns.push({ convId: conversationId, turn: event.data?.turn })
        }
        run?.meta?.({ type: 'tool/call', name: toolName, callId: event.data?.callId, step: event.data?.step, status: 'running' })
        return
      }
      if (event.type === 'tool/result') {
        run?.meta?.({ type: 'tool/result', callId: event.data?.callId, step: event.data?.step, status: 'done', ok: !event.data?.error })
        return
      }
      if (event.type === 'step/start') {
        run?.meta?.({ type: 'step/start', step: event.data?.step, turn: event.data?.turn })
        return
      }
      if (event.type === 'request/context') {
        // 上下文注入：只透传轻量摘要，避免大 payload。
        const d = event.data || {}
        run?.meta?.({ type: 'request/context', step: d.step, hasContent: !!(d.content && d.content.length), bytes: typeof d.content?.length === 'number' ? d.content.length : 0 })
        return
      }
      if (event.type === 'todo/write') {
        // 待办清单整表快照 → 前端 todo 卡片
        run?.meta?.({ type: 'todo/write', todos: (event.data?.todos) || [] })
        return
      }
      // —— 命令执行：斜杠命令经 commands.execute 执行，生命周期打 `command/run`→`command/done`。
      //    （admission misses——语法或未知命令——不记日志，此处不会收到。）——
      if (event.type === 'command/run') {
        run?.meta?.({ type: 'command/run', commandId: event.data?.commandId, name: event.data?.name, status: 'running' })
        return
      }
      if (event.type === 'command/done') {
        run?.meta?.({ type: 'command/done', commandId: event.data?.commandId, status: 'done', ok: event.data?.kind === 'success' })
        return
      }
      // —— 上下文压缩：长对话时 DSH 压缩/摘要上下文，`compaction/start`→`compaction/end`（可能耗时数秒）。
      if (event.type === 'compaction/start') {
        run?.meta?.({ type: 'compaction/start', compactionId: event.data?.compactionId, turn: event.data?.turn, status: 'running' })
        return
      }
      if (event.type === 'compaction/end') {
        run?.meta?.({ type: 'compaction/end', compactionId: event.data?.compactionId, status: 'done', error: !!event.data?.error })
        return
      }
      // —— LLM 请求失败/超时后的自动重试：`llm/retry` 携带重试次数与退避间隔。
      if (event.type === 'llm/retry') {
        run?.meta?.({ type: 'llm/retry', retry: event.data?.retry ?? 1, delayMs: event.data?.delayMs ?? 0 })
        return
      }
      if (event.type === 'assistant/error') {
        endError(conversationId, event.data?.error ?? new Error('assistant error'))
        return
      }
      if (event.type === 'turn/end') {
        const reason = event.data?.reason
        if (reason && reason.kind === 'error') {
          endError(conversationId, reason.error ?? new Error('turn failed'))
        } else {
          // 若该会话仍有 running 子 Agent，保持 SSE 打开并等下一个 turn（见 maybeEndOk）。
          void maybeEndOk(conversationId, session.id)
        }
      }
    } catch (err) {
      ctx.logger?.error?.(`[flock-runtime] handle session/event failed: ${err?.stack ?? err}`)
    }
  }
  ctx.on('session/event', handleSessionEvent)

  // —— 权限审批（approval/request）answerer：把权限请求抛给前端弹卡，等用户“允许一次/拒绝”。
  //    approval/request 是 agent-scoped waterfall（scopeTarget(req.agent, req.agent)），其 scope 是请求里的
  //    req.agent（非 create 时的 agent.ctx），因此用 ctx.inject(['approval']) 把 answerer 挂到 ApprovalService
  //    作用域（官方 ApprovalService 自己就用 ctx.inject 挂 scope），使瀑布能收集。保留 agent.ctx 兜底。
  const pendingApprovals = new Map()

  function installApprovalAnswerer(agent) {
    const mkHandler = () => async (req, next) => {
      const id = randomUUID()
      const outcome = await new Promise((resolve) => {
        const finish = (o) => { pendingApprovals.delete(id); resolve(o) }
        const timer = setTimeout(() => finish('rejected'), 120000)
        pendingApprovals.set(id, {
          finish,
          timer,
          toolName: req.toolName ?? 'tool',
          reason: req.reason ?? '',
          callId: req.callId ?? null,
          agentId: (req.agent && req.agent.id) || null,
          conversationId: (req.agent && bySession.get(req.agent.id)) || null,
        })
        req.signal?.addEventListener('abort', () => { clearTimeout(timer); finish('cancelled') })
      })
      return outcome
    }
    // 主：ctx.inject 挂到 ApprovalService 作用域（scope），瀑布可收集
    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['approval'], (scope) => {
          if (scope && typeof scope.on === 'function' && !scope._flockApprovalInjected) {
            scope._flockApprovalInjected = true
            scope.on('approval/request', mkHandler(), { prepend: true })
          }
        })
      }
    } catch (_) {}
    // 兜底：agent.ctx（若 ApprovalService scope 不可用）
    try {
      const ac = agent && agent.ctx
      if (ac && !ac._flockApprovalInstalled) { ac._flockApprovalInstalled = true; ac.on('approval/request', mkHandler(), { prepend: true }) }
    } catch (_) {}
  }

  /** 未决审批列表（供前端轮询弹审批卡）。 */
  function listPendingApprovals() {
    return [...pendingApprovals.entries()].map(([id, p]) => ({
      id, toolName: p.toolName, reason: p.reason, callId: p.callId, agentId: p.agentId,
      conversationId: p.conversationId,
    }))
  }
  /** 前端回传审批决定：allow-once | reject。 */
  function resolveApproval(id, decision) {
    const p = pendingApprovals.get(id)
    if (!p) return { ok: false, reason: 'not-found' }
    const outcome = decision === 'allow-once' ? 'allowed-once'
      : decision === 'reject' ? 'rejected'
      : null
    if (!outcome) return { ok: false, reason: 'invalid-decision' }
    clearTimeout(p.timer)
    p.finish(outcome)
    return { ok: true }
  }

  // —— 用户决策（ask_user_question）：与审批一致，0.1.2 的 user-questions/request 也是 agent-scoped
  //    waterfall（scopeTarget(request.agent, request.agent)），其 scope 是请求里的 request.agent。用
  //    ctx.inject(['userQuestions'])（服务名 = userQuestions，UserQuestionsService 的 provide）把 answerer
  //    挂到 UserQuestions 作用域使瀑布能收集。保留 agent.ctx 兜底。
  const pendingQuestions = new Map() // id → { finish, reject, conversationId, questions }
  function installQuestionAnswerer(agent) {
    const mkHandler = () => async (request, next) => {
      if (!request || !Array.isArray(request.questions) || request.questions.length === 0) {
        return Promise.reject(new Error('ask requires at least one question'))
      }
      const id = randomUUID()
      const conversationId = (request.agent && bySession.get(request.agent.id)) || null
      return new Promise((resolve, reject) => {
        const finish = (answer) => { if (pendingQuestions.delete(id)) resolve(answer) }
        const onAbort = () => { if (pendingQuestions.delete(id)) reject(new Error('ASK_ABORTED')) }
        pendingQuestions.set(id, { finish, reject: onAbort, conversationId, questions: request.questions })
        if (request.signal?.aborted) { onAbort(); return }
        request.signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
    // 主：ctx.inject 挂到 UserQuestions 作用域（scope），瀑布可收集
    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['userQuestions'], (scope) => {
          if (scope && typeof scope.on === 'function' && !scope._flockQuestionInjected) {
            scope._flockQuestionInjected = true
            scope.on('user-questions/request', mkHandler(), { prepend: true })
          }
        })
      }
    } catch (_) {}
    // 兜底：agent.ctx
    try {
      const ac = agent && agent.ctx
      if (ac && !ac._flockQuestionInstalled) { ac._flockQuestionInstalled = true; ac.on('user-questions/request', mkHandler(), { prepend: true }) }
    } catch (_) {}
  }

  /** 未决用户决策（供前端轮询弹决策窗口）。 */
  function listPendingQuestions() {
    return [...pendingQuestions.entries()].map(([id, p]) => ({
      id, conversationId: p.conversationId, questions: p.questions,
    }))
  }
  /** 前端回传决策答案（answers 形如 { id, selected: [], custom? }[]）。 */
  function resolveQuestion(id, answers) {
    const p = pendingQuestions.get(id)
    if (!p) return { ok: false, reason: 'not-found' }
    if (!Array.isArray(answers)) return { ok: false, reason: 'invalid-answer' }
    p.finish({ answers })
    return { ok: true }
  }

  /**
   * 为该 conversation 建立可变模型选择并安装到 agent（自管，需 api-gateway 已剔除）。
   * 幂等：重复调用只复用已建的 selectionRef。
   */
  function attachSelection(agent, conversationId) {
    let entry = selectionByConv.get(conversationId)
    if (entry && entry.agent === agent) return entry
    const selection = { current: undefined, assembled: undefined }
    installSelection(agent, selection)
    installFlockIdentity(agent)
    installApprovalAnswerer(agent)
    installQuestionAnswerer(agent)
    const sel = { agent, selection }
    selectionByConv.set(conversationId, sel)
    return sel
  }

  /** 取（或创建）conversation 对应的 live agent/session。 */
  async function ensureSession(conv) {
    const existing = byConv.get(conv.id)
    if (existing?.agent && ctx.agents.get(existing.sessionId)) {
      attachSelection(existing.agent, conv.id)
      return existing
    }
    // 有 dsh_session_id 且进程内有 live session → 复用它。
    let sessionId = conv.dshSessionId
    if (sessionId && ctx.sessions.get(sessionId)) {
      const agent = ctx.agents.get(sessionId)
      if (agent) {
        const entry = { agent, sessionId }
        afterSession(conv.id, entry)
        return entry
      }
    }

    const agentOptions = () => ({
      provider: process.env.FLOCK_PROVIDER ?? 'deepseek-official',
      model: process.env.FLOCK_MODEL ?? 'deepseek-v4-flash',
    })
    const setup = conv.presetId
      ? async (agentCtx) => {
          const presets = ctx.get('agentPresets')
          if (presets && typeof presets.mount === 'function') await presets.mount(agentCtx, conv.presetId)
        }
      : undefined

    // 创建一个 agent+session（以 conversation.id / 既有 dshSessionId 作为稳定 sessionId）。
    // 关键：ctx.agents.create 对“磁盘已有同 id 持久化日志”不一定在 create 时抛，而是 create 后
    // （followup / 持久化写入）才炸 id collision。所以必须在 create 前主动查 sessionPersistence：
    // 磁盘已有 → resume 恢复；否则 create 新建。避免 create OK 后又报 id collision。
    if (!sessionId) sessionId = conv.id
    let handle

    // ① 主动判断磁盘是否已持久化该 sessionId
    let persisted = false
    try {
      const persistence = ctx.get('sessionPersistence')
      if (persistence && typeof persistence.list === 'function') {
        const headers = await persistence.list()
        persisted = Array.isArray(headers) && headers.some((h) => h && h.id === sessionId)
      }
    } catch {
      persisted = false
    }

    // ② 磁盘已持久化 → resume 恢复（保留上下文），超时/失败则 create 兜底
    if (persisted) {
      try {
        handle = await Promise.race([
          ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: agentOptions(), ...(setup ? { setup } : {}) }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('resume timeout')), 10000)),
        ])
      } catch (resumeErr) {
        // resume 不适用（cwd/preset 不匹配、replay 失败、超时等）→ 放弃，走 create 兜底
        ctx.logger?.warn?.(`[flock-runtime] resume "${sessionId}" failed: ${String(resumeErr?.message ?? resumeErr).slice(0, 80)}`)
      }
    }

    // ③ create 兜底（无持久化，或 resume 失败/超时）：新建干净会话
    if (!handle) {
      let attempts = 0
      for (;;) {
        try {
          handle = await ctx.agents.create({
            sessionId,
            meta: {
              cwd: conv.workspace || conversationCwd(),
              ...(conv.presetId ? { agentPreset: conv.presetId } : {}),
            },
            agentOptions: agentOptions(),
            ...(setup ? { setup } : {}),
          })
          break
        } catch (err) {
          if (++attempts > 3) throw err
          sessionId = `${conv.id}#${Date.now().toString(36)}${attempts}`
          ctx.logger?.warn?.(`[flock-runtime] session "${sessionId}" unavailable (${String(err?.message ?? err).slice(0, 60)}), retrying with ${sessionId}`)
        }
      }
    }
    const entry = { agent: handle.agent, sessionId }
    afterSession(conv.id, entry)
    return entry
  }

  /** 会话就绪后的公共登记：byConv/bySession（以 conversationId 为键）+ 安装模型选择。 */
  function afterSession(conversationId, entry) {
    byConv.set(conversationId, entry)
    bySession.set(entry.sessionId, conversationId)
    attachSelection(entry.agent, conversationId)
    ctx.flockStore.setConversationSessionId(conversationId, entry.sessionId)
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
    const agent = (await ensureSession(conv)).agent
    if (sinks) activeRun.set(conversationId, sinks)

    // `/` 开头 → 作为 DSH 命令执行（不进模型，经命令系统路由）。
    if (typeof text === 'string' && /^\//.test(text.trim())) {
      const cmds = ctx.get('commands')
      const ac = new AbortController()
      if (cmds && typeof cmds.execute === 'function') {
        const exec = await cmds.execute(agent, text.trim(), [], ac.signal)
        if (exec !== undefined) {
          // 命令已执行（成功/失败）。执行结果文本经 delta 回显（如果有）。
          const r = exec.result
          if (r && r.text) {
            sinks?.delta?.(typeof r.text === 'string' ? r.text : '')
          }
          // 命令执行没有 turn 包裹：DSH 只发 command/run → command/done，不发 turn/end。
          // 因此这里必须主动结束 run（endOk 等价：落库兜底 + 关 SSE），否则前端一直卡在
          // “正在思考中…/停止转圈”，且 SSE 长连接不结束 → 浏览器超时报 Load failed。
          if (sinks) {
            const run = activeRun.get(conversationId)
            if (run && !run.committed) flushAssistant(conversationId)
            if (run) {
              activeRun.delete(conversationId)
              run.end()
            } else {
              // 无 activeRun（命令直发）：至少把状态复位为 idle，结束调用方传入的 end 回调。
              ctx.flockStore.setConversationStatus(conversationId, 'idle')
              sinks.end?.()
            }
          } else {
            // 非流式调用（send 直发，无 sinks）：复位会话状态即可。
            ctx.flockStore.setConversationStatus(conversationId, 'idle')
          }
          return { accepted: true, sessionId: agent.id, command: true }
        }
      }
      // execute 返回 undefined = 未知/非命令词。继续判断是否为技能（/skill）：
      // 若是已知技能，把 SKILL.md 内容注入上下文让模型遵循，而非仅当文本发给模型。
      const skillToken = text.trim().replace(/^\//, '').split(/\s+/)[0]
      const skill = await loadSkillContent(skillToken)
      if (skill) {
        // 先注入技能说明，再发送剩余正文（去掉 /skill 前缀）。
        await agent.followup(createFlockUserMessage(`[已激活技能: ${skill.name}]\n请严格遵循下面的技能说明来完成任务：\n\n${skill.content}`))
        const rest = text.trim().replace(/\/\S+\s*/, '')
        if (rest) await agent.followup(createFlockUserMessage(rest))
        return { accepted: true, sessionId: agent.id, skill: true }
      }
      // 真正未知 → 退化按普通消息发送（模型可能报错）。
    }

    // 普通消息（或 / 未知词）：经 agent.followup 投递给模型。
    const message = createFlockUserMessage(text)
    await agent.followup(message)
    return { accepted: true, sessionId: agent.id }
  }

  /** 流式对话：发送消息并挂载本次 run 的 sinks（delta/end/error）。返回 send 的 Promise。 */
  function stream(conversationId, text, sinks) {
    return send(conversationId, text, sinks)
  }

  /** 中止当前运行。DSH 收到 cancel 后会发 turn/end(aborted) 事件，由 handleSessionEvent 收尾清理并结束 SSE。 */
  function abort(conversationId) {
    const entry = byConv.get(conversationId)
    entry?.agent?.cancel('user-abort')
  }

  /** 读当前会话模型（provider/model/reasoningEffort）。 */
  async function sessionModel(conversationId) {
    const conv = ctx.flockStore.getConversation(conversationId)
    if (!conv) throw new Error(`conversation not found: ${conversationId}`)
    const { agent } = await ensureSession(conv)
    const sel = selectionByConv.get(conversationId)
    return currentModel(agent, sel?.selection)
  }

  /** 设置当前会话模型/推理级别。selection 需完整 provider/model，reasoningEffort 可选。 */
  async function selectModel(conversationId, next) {
    if (!next || typeof next.provider !== 'string' || !next.model) {
      throw new Error('selectModel requires { provider, model }')
    }
    const conv = ctx.flockStore.getConversation(conversationId)
    if (!conv) throw new Error(`conversation not found: ${conversationId}`)
    const { agent } = await ensureSession(conv)
    let sel = selectionByConv.get(conversationId)
    if (!sel) sel = attachSelection(agent, conversationId)
    sel.selection.current = {
      provider: next.provider,
      model: next.model,
      ...(typeof next.reasoningEffort === 'string' && next.reasoningEffort
        ? { reasoningEffort: next.reasoningEffort }
        : {}),
    }
    return sel.selection.current
  }

  // ===== 多 Agent 协作平台：频道/私信场景的 Agent 执行单元 =====

  /** 取（或创建）某个 Agent 成员在该 scene（频道/私信）里的独立执行单元（DSH session），并注入该 Agent 固定 model。
   *  @param scene   'channel' | 'dm'
   *  @param sceneId 频道/私信 id
   *  @param agentDef { id, name, provider, model, prompt }
   *  @returns { scene, sceneId, agent, agentId, conversationId, sessionId }
   */
  async function ensureSceneAgent(scene, sceneId, agentDef) {
    const key = `${sceneId}#${agentDef.id}`
    const existing = sceneAgents.get(key)
    if (existing?.agent && ctx.agents.get(existing.sessionId)) {
      return existing
    }
    let rec = sceneAgents.get(key)
    let conv
    if (rec && rec.conversationId) {
      conv = ctx.flockStore.getConversation(rec.conversationId)
    }
    if (!conv) {
      // 为该 scene+agent 建一条隐藏 conversation（kind=channel|dm），复用 inbox 的 session/事件链路。
      conv = ctx.flockStore.createConversation({
        kind: scene,
        title: `${agentDef.name} · ${scene === 'channel' ? '频道' : '私信'}`,
        workspace: conversationCwd(),
      })
    }
    const { agent, sessionId } = await ensureSession(conv)
    // 注入该 Agent 固定 model（模型是 Agent 属性，会话内不改，只能去配置中心改）。
    await selectModel(conv.id, { provider: agentDef.provider, model: agentDef.model })
    rec = { scene, sceneId, agent, agentId: agentDef.id, conversationId: conv.id, sessionId }
    sceneAgents.set(key, rec)
    sceneAgentBySession.set(sessionId, key)
    return rec
  }

  /** 把一条用户/协作消息派发给 scene 内的多个目标 Agent。
   *  @param opts { scene, sceneId, targetAgents: agentDef[], content, sinks } —— sinks 是每 Agent 的回调 { delta, end, error }。
   *  @returns 每个 Agent 的分发结果。
   */
  async function dispatchSceneMessage({ scene, sceneId, targetAgents, content, sinks }) {
    const results = []
    for (const agentDef of targetAgents) {
      try {
        const unit = await ensureSceneAgent(scene, sceneId, agentDef)
        // 为该 Agent 的 run 挂 sinks（若提供）；否则内部用默认空 sinks。
        const runSinks = sinks ? sinks(agentDef) : undefined
        const r = await send(unit.conversationId, content, runSinks)
        results.push({ agentId: agentDef.id, ok: true, accepted: r?.accepted ?? true, sessionId: unit.sessionId })
      } catch (e) {
        results.push({ agentId: agentDef.id, ok: false, error: String(e?.message ?? e) })
      }
    }
    return results
  }

  /** 可选模式（agent preset 列表）：{ id, name, description }，供前端模式下拉。 */
  async function listPresets() {
    const presets = ctx.get('agentPresets')
    if (!presets || typeof presets.list !== 'function') return []
    if (!presets || typeof presets.list !== 'function') return []
    try {
      const all = await presets.list()
      return all
        .filter((p) => !p.broken)
        .map((p) => ({ id: p.id, name: p.name ?? p.id, description: p.description ?? '' }))
    } catch {
      return []
    }
  }

  /** 可用工作空间（已注册）：{ id, title, path }，供前端“选择项目”。 */
  function listWorkspaces() {
    const w = ctx.get('workspaceRegistry')
    if (!w || typeof w.list !== 'function') return []
    try {
      return w
        .list()
        .map((x) => ({ id: x.id, title: x.title ?? basenamePath(x.path), path: x.path }))
    } catch {
      return []
    }
  }

  /** 列出目录下的文件/子目录（供 @ 文件引用）。仅允许绝对路径。 */
  async function listDirectory(dir) {
    if (typeof dir !== 'string' || !dir.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(dir)) {
      return []
    }
    try {
      const entries = await readdir(dir, { withFileTypes: true })
      return entries.slice(0, 200).map((e) => ({
        name: e.name,
        kind: e.isDirectory() ? 'folder' : 'file',
        path: `${dir}/${e.name}`,
      }))
    } catch {
      return []
    }
  }

  /** 新建工作空间（可选，用于“新建项目”）。 */
  async function createWorkspace(path, title) {
    const w = ctx.get('workspaceRegistry')
    if (!w || typeof w.create !== 'function') throw new Error('workspace service unavailable')
    const ws = await w.create(path, title)
    return { id: ws.id, title: ws.title ?? basenamePath(ws.path), path: ws.path }
  }

  /** 可用 / 命令（agent-scoped）：{ name(无斜杠), description }，供前端 / 菜单。 */
  async function listCommands(conversationId) {
    const conv = ctx.flockStore.getConversation(conversationId)
    if (!conv) return []
    const { agent } = await ensureSession(conv)
    const cmds = ctx.get('commands')
    if (!cmds || typeof cmds.list !== 'function') return []
    try {
      const list = cmds.list(agent) || []
      return list
        .map((c) => ({ name: c.name, description: typeof c.description === 'string' ? c.description : '' }))
        .filter((c) => c.name && !c.name.startsWith('__'))
    } catch {
      return []
    }
  }

  /** 可用技能根目录（agentsHome、dshHome 及项目 .agents/.dsh 的 skills 子目录）。 */
  function skillRoots() {
    return [
      process.env.DSH_AGENTS_HOME,
      homedir() + '/.agents',
      process.env.DSH_HOME,
      homedir() + '/.dsh',
    ].filter(Boolean)
  }

  /** 读取指定技能（SKILL.md）的完整内容；未找到返回 null。 */
  async function loadSkillContent(name) {
    if (!name || typeof name !== 'string') return null
    for (const home of skillRoots()) {
      for (const sub of ['skills', '.agents/skills', '.dsh/skills']) {
        try {
          const md = await readFile(`${home}/${sub}/${name}/SKILL.md`, 'utf8')
          if (md) return { name, content: md }
        } catch { /* 无此技能，继续 */ }
      }
    }
    return null
  }

  /** 列出可用技能（skills），供前端 / 菜单的“技能”分组。 */
  async function listSkills() {
    // 直接扫描各 skills 根目录（不经 ctx.skills，避免 provider 未挂载导致空列表）：
    // agentsHome($DSH_AGENTS_HOME|~/.agents)、dshHome($DSH_HOME|~/.dsh) 的 skills，
    // 以及项目目录 .agents/.dsh 的 skills。
    const homes = skillRoots()
    const entries = new Map()
    for (const home of homes) {
      for (const sub of ['skills', '.agents/skills', '.dsh/skills']) {
        const dir = home + '/' + sub
        let names
        try {
          names = await readdir(dir, { withFileTypes: true })
        } catch { continue }
        for (const e of names) {
          if (!e.isDirectory() && !e.isSymbolicLink()) continue
          if (entries.has(e.name)) continue
          try {
            const md = await readFile(`${dir}/${e.name}/SKILL.md`, 'utf8')
            const desc = /^description:\s*(.+)$/m.exec(md)?.[1]?.trim() ?? ''
            entries.set(e.name, { id: e.name, name: e.name, description: desc })
          } catch { /* 目录无 SKILL.md 跳过 */ }
        }
      }
    }
    return [...entries.values()]
  }

  /** 列出某会话派生的子 Agent（subagent），供前端“子任务”区块展示。
   *  对齐官方 dsh-subagent 的 `listChildren(parentSessionId)`：返回每个 child 的
   *  稳定 session id、durable label、mode（one-shot|continuable）、活动态（running|inactive）、
   *  是否还有后代。运行中的 child 还在创建窗口（descriptor 未落）时官方会省略该候选；
   *  这里同样接受这种省略，无子任务时返回空数组，前端无感。
   */
  async function listSubagents(conversationId) {
    const conv = ctx.flockStore.getConversation(conversationId)
    if (!conv) return []
    let sessionId = conv.dshSessionId
    // 无 dshSessionId 时尝试 ensureSession 取最新 session（前提是已在进程内）。
    if (!sessionId) {
      try {
        const { sessionId: sid } = await ensureSession(conv)
        sessionId = sid
      } catch { return [] }
    }
    const subagents = ctx.get('subagents')
    if (!subagents || typeof subagents.listChildren !== 'function') return []
    const subagentTurnByChild = subagentTurnByConv.get(conversationId)
    try {
      const list = await subagents.listChildren(sessionId)
      return (Array.isArray(list) ? list : [])
        // 只透传“子 agent 行”，diagnostic（corrupt/unavailable）跳过，前端无需展示故障行。
        .filter((s) => s && s.kind === 'child')
        .map((s) => ({
          id: s.id,
          label: s.label || s.id.slice(0, 8),
          mode: s.mode ?? 'one-shot',
          activity: s.activity ?? 'inactive',
          hasChildren: !!s.hasChildren,
          // 子任务所属 turn（派生时记录），供前端内联到对应那一次对话；未知则不设，前端归到末尾。
          turn: subagentTurnByChild?.get(s.id),
        }))
    } catch (e) {
      ctx.logger?.warn?.(`[flock-runtime] listSubagents failed: ${String(e?.message ?? e)}`)
      return []
    }
  }

  /** 读取某子 Agent 会话的事件轨迹（思考/文本/工具调用），供前端展开子任务。
   *  数据源：sessionPersistence.inspect(subagentSessionId)，返回解码后的逻辑事件
   *  （含 assistant/message 的 content blocks——reasoning/text/tool-call——与 tool/call、tool/result）。
   *  播放方式：按 time 升序，把每条 open 的轨迹片段按序平铺为数组。
   */
  async function subagentTrajectory(conversationId, subagentId) {
    const conv = ctx.flockStore.getConversation(conversationId)
    if (!conv || !subagentId) return []
    const persistence = ctx.get('sessionPersistence')
    if (!persistence || typeof persistence.inspect !== 'function') return []
    let inspection
    try {
      inspection = await persistence.inspect(subagentId)
    } catch (e) {
      ctx.logger?.warn?.(`[flock-runtime] subagent inspect failed (${subagentId}): ${String(e?.message ?? e)}`)
      return []
    }
    if (!inspection || !Array.isArray(inspection.events)) return []

    const out = []
    // 工具调用补充：callId → 工具名（从 assistant/message 的 tool-call block 也能拿到，这里兜底）。
    const toolNameByCall = new Map()
    for (const ev of inspection.events) {
      if (!ev || typeof ev.type !== 'string' || !ev.data) continue
      if (ev.type === 'assistant/message') {
        const blocks = ev.data?.message?.content
        if (!Array.isArray(blocks)) continue
        for (const b of blocks) {
          if (!b) continue
          if (b.type === 'tool-call') {
            toolNameByCall.set(b.id, b.name)
            out.push({
              kind: 'tool',
              type: 'tool-call',
              name: b.name,
              arguments: b.arguments,
              time: ev.time ?? ev.seq,
            })
          } else if (b.type === 'reasoning' && String(b.text ?? '').trim()) {
            out.push({ kind: 'reasoning', text: b.text, time: ev.time ?? ev.seq })
          } else if (b.type === 'text' && String(b.text ?? '').trim()) {
            out.push({ kind: 'text', text: b.text, time: ev.time ?? ev.seq })
          }
        }
      } else if (ev.type === 'tool/result') {
        out.push({
          kind: 'tool',
          type: 'tool-result',
          callId: ev.data?.callId,
          name: toolNameByCall.get(ev.data?.callId) ?? ev.data?.name ?? 'tool',
          error: !!ev.data?.error,
          time: ev.time ?? ev.seq,
        })
      }
    }
    // 按时间升序排列（time 可能为空，用 seq/索引兜底）。
    out.sort((a, b) => (a.time ?? 0) - (b.time ?? 0))
    return out
  }

  /** 新建会话默认配置：默认模型选择 + 默认权限 preset + 可选权限列表（供空态页展示）。 */
  function defaultConfig() {
    return {
      model: defaultSelection(),
      permission: 'workspace-write',
      presets: ['workspace-write', 'read-only', 'danger-full-access'],
    }
  }

  /** 模型候选目录：provider + 可选模型 + 推理级别（供前端下拉）。DeepSeek 推理级别为 off/low/high/max。 */
  async function modelCatalog() {
    let providers = []
    let models = []
    const llm = ctx.get('llm')
    if (llm && typeof llm.listProviders === 'function') {
      try {
        providers = (await llm.listProviders()) || []
      } catch { providers = [] }
    }
    if (llm && typeof llm.listModels === 'function' && providers.length) {
      // 汇总每个 provider 的模型（返回 LlmModelInfo，含 id/name/contextWindow）。
      // 通用多厂商：每个 provider 各自返回其 catalog（含自定义 provider）。
      for (const p of providers) {
        try {
          const list = (await llm.listModels(p.id)) || []
          models = models.concat(list.map((m) => ({ provider: p.id, id: m.id, name: m.name ?? m.id })))
        } catch { /* 单个 provider 失败不阻断 */ }
      }
    }
    // 模型列表以各 provider 官方 catalog 为准（DeepSeek 官方返回即 v4 三款），
    // 不做额外扩充——与官方 web 的模型下拉保持一致（其余 provider 走各自 listModels）。
    // 兜底：若 catalog 完全拿不到，给 DeepSeek 官方已知模型。
    if (!models.length) {
      models = [
        { provider: 'deepseek-official', id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash' },
        { provider: 'deepseek-official', id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ]
    }
    return {
      providers: providers.map((p) => p.id),
      models,
      reasoningEfforts: ['off', 'low', 'high', 'max'],
    }
  }

  /** 读当前会话权限 preset（workspace-write / read-only / danger-full-access 等）。 */
  async function sessionPermission(conversationId) {
    const conv = ctx.flockStore.getConversation(conversationId)
    if (!conv) throw new Error(`conversation not found: ${conversationId}`)
    const { agent } = await ensureSession(conv)
    // 新版 permissionPresets.current() 接收 Session 对象（内部读 session.events），
    // 不再接收 events 数组。传 agent.session（含 .events getter）而非 agent.session.events。
    return ctx.permissionPresets.current(agent.session) ?? null
  }

  /** 设置当前会话权限 preset。 */
  async function setPermission(conversationId, name) {
    if (!name || typeof name !== 'string') throw new Error('setPermission requires a preset name')
    const conv = ctx.flockStore.getConversation(conversationId)
    if (!conv) throw new Error(`conversation not found: ${conversationId}`)
    const { agent } = await ensureSession(conv)
    ctx.permissionPresets.set(agent.session, name)
    return { preset: name }
  }

  ctx.provide('flockRuntime', {
    ensureSession: (conv) => ensureSession(conv),
    /** 确保某 conversation 已建 DSH agent（无则建），供空态/底部 @// 用。 */
    async ensureAgent(conversationId) {
      const conv = ctx.flockStore.getConversation(conversationId)
      if (!conv) throw new Error(`conversation not found: ${conversationId}`)
      return ensureSession(conv)
    },
    send,
    stream,
    abort,
    sessionModel,
    selectModel,
    modelCatalog,
    defaultConfig,
    listPresets,
    listWorkspaces,
    createWorkspace,
    listDirectory,
    listCommands,
    listSkills,
    listSubagents,
    subagentTrajectory,
    listPendingApprovals,
    resolveApproval,
    listPendingQuestions,
    resolveQuestion,
    sessionPermission,
    setPermission,
    // 多 Agent 协作平台：频道/私信场景的 Agent 执行单元与消息派发。
    ensureSceneAgent,
    dispatchSceneMessage,
  })
}
