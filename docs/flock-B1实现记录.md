# Flock 阶段 B1 实现记录（2026-08-27）

> 本文记录 **2026-08-27** 完成的 Flock 阶段 B1（对话主链路）的全部实现：架构、插件、关键 API 用法、
> 踩过的坑、验证方法、以及后续排查/开发要点。**供后续排查与参考开发用**。
>
> 本次对应 git 提交：`9313a00`（阶段 B 插件化设计依据）→ `3085a6a`（UI composer 修复），共 10 个提交。
>
> 前置文档：`docs/Flock产品需求与技术说明v2.0.md`、`docs/DeepSeekHarness插件开发手册.md`、
> `docs/flock-b10-profile对照表.md`、`docs/flock-b10-web-profile-dump.md`（官方 `web` profile 插件树存档）。

---

## 1. 我们今天做了什么（一句话）

把 Flock 从「Tauri 壳 + 官方 DSH Web + mock UI」推进到了 **「安装包启动 → dsh --profile flock → 自研三插件 → /flock/v1 → 真实 DeepSeek 对话 → SSE 流式 → Flock Vue UI」** 的完整闭环。

## 2. 使用的技术栈

| 层 | 技术 |
|----|------|
| 桌面壳 | Tauri 2 + Rust（已有，阶段 A 沿用） |
| DSH 执行 | `@deepseek-ai/dsh@0.1.1-rc.2`（pin）+ Cordis 插件体系 |
| 产品后端 | Node（dsh 进程内的 host 插件）：`flock-app`（SQLite）+ `flock-runtime`（对话执行） |
| 本地库 | `node:sqlite`（Node 22+ 内置，本机 node v24，**零额外依赖**） |
| 前端 | Vue 3 + Vite + TS（`ui/`），SSE 用 fetch + ReadableStream |
| profile 构建 | `dsh plugin`（转发给 pnpm）；`build-flock-profile.sh` 打自包含模板 |

本地环境：node `v24.14.0`（nvm）、pnpm `10.33.0`、cargo/rustc `1.88`（`~/.cargo/bin`，需加到 PATH）。

## 3. 架构（最终形态）

```text
Flock.app (Tauri)
└── dsh --profile flock                 # 壳改 --profile flock，不再是裸 dsh web
     ├── @deepseek-ai/dsh-base          # 官方核心（llm/session/agent/tools...）
     ├── @deepseek-ai/dsh-web-app       # 官方传输层（webserver/web-runtime）+ 前端
     └── flock-app                      # 产品域：/flock/v1 + flock.sqlite
         └── flock-runtime              # 唯一碰 ctx.agents/sessions 的包
              └── ctx.flockRuntime      # ensureSession / send / stream / abort
```

**请求路径（SSE 对话）**：
```text
Flock UI → fetch /flock/v1/conversations/:id/messages (Accept: text/event-stream)
→ flock-app（落 user 消息到 flock.sqlite）
→ flock-runtime.stream → ctx.agents.create/followup
→ DSH agent-loop → 真实模型
→ session/event（assistant/chunk·text-delta 实时）
→ flock-runtime 泵 delta 给 flock-app → SSE data:帧回前端
→ assistant/message → flockStore.addMessage 落库
```

**关键解耦（v2.0 §11）**：
- `flock-app` **禁止**直接碰 `ctx.sessions`/`ctx.agents`；只经 `ctx.flockRuntime` 调发送。
- `flock-runtime` 是**唯一**深入 `ctx.agents` 的包；DSH 事件名变化时「只改这一包」。
- 前端不 `import` 任何 dsh 内部包，只打 `/flock/v1`。
- SQLite 只存产品事实（列表/历史）；真正送给模型的经 inbox/inject 进 DSH session log（"Model-visible means logged"）。

## 4. 各提交与对应实现

### 4.1 `9313a00` — 阶段 B 插件化设计依据
- 新增两份文档：`Flood 插件开发手册.md`（DSH Plugin/Bundle/Profile 概念）与 `Flock产品需求与技术说明v2.0.md`。
- 关键决策：**弃 `flock-server` 独立进程路线**，改 **dsh 插件化**；`flock-worker` 是内部 DSH profile 名。

### 4.2 `7198905` — flock profile 对照表 + flock-app 最小插件
- `docs/flock-b10-web-profile-dump.md`：用打包 dsh 真实 `web --dump-config` 抓 503 行官方插件树（权威覆盖依据）。
- `docs/flock-b10-profile对照表.md`：flock profile **保留/剔除/禁用**清单。
  - 保留 host 核心：`llm`/`session`/`agent`/`agent-loop`/`agent-default-model`/`settings`/`credentials`/`approval`/`permission`/`session-query-sqlite`… + 传输层 `web-startup`/`webserver`/`web-runtime`。
  - 剔除官方前端 roster：`ui-*`、`client-*`/`modules`/`connection`、`dsh-web-frontend`。
  - 保持禁用：`tool-bash/fs/skill/subagent/todo/web`…（web profile 原样 `disabled:true`）。
- `plugins/flock-app` 最小 host 插件：`/flock/v1/health`.

### 4.3 `7d586ad` — flock-app 接 flock.sqlite（B1-2）
- `plugins/flock-app/db.js`：`node:sqlite DatabaseSync` 初始化 `flock.sqlite`，建 `conversations`/`messages` 表 + CRUD 辅助。
- `plugins/flock-app/index.js`：`/flock/v1/conversations`（GET/POST）+ `:id/messages`（GET/POST）JSON 路由。
- 修了一个真坑：cordis `ctx.effect(fn, label?)` 的**第二参是字符串 label 不是 disposer**；清理函数要放进 `execute` 的返回值。

### 4.4 `5fce591` — flock-runtime 接 ctx.agents（B1-3，真实对话）
- `plugins/flock-runtime`：`inject: ['agents','sessions','flockStore']`；`provide ctx.flockRuntime`（`ensureSession`/`send`/`abort`）。
- `ensureSession`：`ctx.agents.create({ sessionId, meta:{cwd}, agentOptions })`（以 conversation.id 作稳定 sessionId）；进程内复用 via `byConv`。
- `send`：`agent.followup(createFlockUserMessage(text))`。
- 宿主 `ctx.on('session/event')`：`assistant/message` 时 `event.data.message` → `flockStore.addMessage`（对齐官方 `dsh-session-persistence` 的订阅方式）。
- `flock-app` `provide ctx.flockStore`，`POST messages` 经 `ctx.get('flockRuntime')` 委托（**用 ctx.get 避免循环 inject**）。

### 4.5 `93b2244` — POST messages 改 SSE 流式（B1-4）
- `flock-runtime` 加 `activeRun` sink Map + `stream(conversationId, text, sinks)`：
  - `assistant/chunk`（`text-delta`）→ `run.delta(text)`
  - `assistant/error` → `run.error`
  - `turn/end` → `run.end`（并清 activeRun）
- `flock-app` POST messages：`Accept: text/event-stream` → SSE（`message_start`/`delta`/`message_end`/`run_status`/`error` 帧）；非 SSE 保留 JSON。

### 4.6 `52404ce` — 前端 ui 接 /flock/v1（B1-5）
- `ui/src/flock/api.ts`：`@flock/v1` 客户端（list/createConversation/listMessages + `sendMessageStreaming` 用 `fetch` + `ReadableStream` 按 `\n\n` 拆帧解析 SSE）。
- `FlockView.vue`：inbox 会话列改后端数据、发送走真实对话 + SSE 流式增量渲染、打开已有会话拉历史；其它视图（dms/channel/看板/知识）仍 mock。
- `flock-app` `/flock/v1` 加 CORS（`access-control-allow-origin: *` + OPTIONS 预检），支撑开发期独立端口前端跨源。

### 4.7 `e2e8e6f` — 壳切 flock profile + 安装包预置（B1-6）
- `scripts/build-flock-profile.sh`（新）：打包时 `dsh plugin --profile flock add @deepseek-ai/dsh-web-app` + `plugins/flock-app|runtime`；把**插件的 pnpm link 物化为真实副本**（自包含）；输出 `resources/runtime/flock-profile/`（~34M）。
- `scripts/bundle-runtime.sh`：结尾调用 `build-flock-profile.sh` 打模板进安装包。
- `paths.rs`：新增 `flock_profile_template` 字段。
- `dsh_sidecar.rs`：`copy_dir_recursive` + `ensure_flock_profile`（首启把模板复制到 `dsh_home/profiles/flock`，幂等）；`spawn` 改 `--profile flock`（无模板回落 web）。
- 新增单测 `ensure_flock_profile_stages_template`。

### 4.8 三个 bug 修复（`18ee692`/`23c8aa9`/`3085a6a`）
详见 §6「排查记录」。

## 5. 关键 API 用法速查（排查/开发必看）

### 5.1 Cordis
- `ctx.protect`：`ctx.provide('name', value)` 返回 disposer。
- `ctx.effect(fn, label?)`：`fn` 返回 disposer/清理；**第二参是 label 字符串**。
- `ctx.on('event', handler)`：注册监听，返回 unsubscribe。
- `ctx.get('service')`：延迟/可选取服务（用 `ctx.get('flockRuntime')` 而非硬 inject 避免依赖循环）。
- `inject` 未满足时该插件行**不激活**——排查插件没生效先 `dsh --dump-config` 看行是否激活。

### 5.2 dsh-host-webserver
- `register({ kind: 'exact'|'prefix', path, handler })`：handler 收 node http `(req, res)`；重复 `(kind,path)` 抛错；`registerFallback` 唯一 owner（二次抛错）。
- handler 可保持 SSE（`res.write('data: {...}\n\n')`），勿关闭连接直到结束。
- 手动写 JSON：`res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify(...))`（无 res.json 便捷方法）。
- 错误统一 400；未匹配路由 404（无 fallback 时）。

### 5.3 DSH agent/session（flock-runtime 用）
- `ctx.agents.create({ sessionId, meta:{cwd}, agentOptions }) → Promise<AgentHandle>`（`.agent` 是 `Agent`）。
- **必传 `agentOptions: { provider, model }`**：否则 persona 的 `{{model}}` 无值，turn 直接 error
  （"prompt variable \"{{model}}\" has no value"）。
- `ctx.agents.resume({ resumeSessionId })`：冷恢复持久化会话（B1 先用 create，未用 resume）。
- `agent.followup(userMessage)`：投递并唤醒；`agent.cancel('user-abort')` 中止；`agent.steer` 做打断。
- `session/event` 事件负载：**`assistant/message` 在 `event.data.message`**（不在 `event.message`）！
  `assistant/chunk` 的 `event.data.chunk.type === 'text-delta' => chunk.text`。
- 订阅方式：**宿主 ctx `ctx.on('session/event')` 即可收到**（对齐官方 `dsh-session-persistence`，无需 agent-scoped）。
- 消息类型：`{ id, role:'user', content:[{type:'text',text}], source:{kind:'plugin',plugin:'flock'} }`（够 `followup` 契约即可；不必深冻结）。

### 5.4 node:sqlite（flock-app）
- `new DatabaseSync(path)`；`data.prepare(sql).run(...)/get(...)/all(...)`。
- DB 路径：默认 `dirname(DSH_HOME)/flock.sqlite`，可用 `FLOCK_DB_PATH` 覆盖（测试隔离）。

## 6. 本期踩坑 / 排查记录（重点）

### 6.1 pnpm link 插件不能 import 外部包
**现象**：`flock-runtime` import `@deepseek-ai/dsh-llm`，启动报 `ERR_MODULE_NOT_FOUND`。
**根因**：`dsh plugin add <link>` 的 link 包只从自己 link 目录解析依赖；声明 dependencies 也不一定被 pnpm 解析。
**解法**：插件**只 import node 内置**；需要的外部函数（如 `createUserMessage`）**内联最小实现**。

### 6.2 persona {{model}} 无值
**现象**：对话 turn 以 error 结束，session 日志 `turn/end` 报 `prompt variable "{{model}}" has no value`。
**解法**：`ctx.agents.create` 显式传 `agentOptions: { provider:'deepseek-official', model:'deepseek-v4-flash' }`（可用 `FLOCK_PROVIDER`/`FLOCK_MODEL` env 覆盖）。

### 6.3 session/event 负载结构（`event.data.message`）
**现象**：监听 `assistant/message` 但取 `event.message` 取不到，落库为空。
**根因**：cordis 派发的 event 是 `{ type, seq, data, ... }`，消息在 `event.data.message`。
**解法**：从 `event.data.message.content` 提取 text blocks。

### 6.4 前端发送"无反应"（本次线上 bug，两个根因）
**根因 A（静默失败）**：`flock-app` 的 `POST messages` 若 flock-runtime 缺失仅落库；前端 `createConversation` 在 try-catch **外**，reject 被 `void` 吞 → UI 完全无反应。
**修复**（`18ee692`）：发送/建会话全流程纳入 try-catch，失败在对话里显示 `⚠ 发送失败: <err>` + `console.error`。
**根因 B（端口回落到 3080）**：Console 报 `Fetch API cannot load http://127.0.0.1:3080/...`，而真实端口是 55653。
**深因**：Rust `emit_status`/`status()` 构造的 `RuntimeStatus` **`dsh_base_url`/`dsh_port` 永远 None**，仅在一次性 `runtime://ready` 事件里有地址。前端错过该事件（靠 status 事件/轮询拿 ready）→ `dshBaseUrl` 为 null → `api.ts` fallback `3080`。
**修复**（`23c8aa9`）：`Supervisor::set_ready` 把真实地址写进共享 status 并重发 `runtime://status`；`mark_ready` 调用它。前端从 status 通道也能拿对地址。
**排查工具**：`fetch("http://127.0.0.1:<port>/flock/v1/conversations")` 在 WebView devtools 手动跑，可一锤定音区分"网络/CORS" vs "端口/基址"。

### 6.5 空态首页出现两个输入框
**修复**（`3085a6a`）：composer 的 v-if 加 `!(mode==='inbox' && !inboxStarted)`；空态只留中间大框，发送后切到 composer。

### 6.6 `bundle-runtime.sh rm -rf $STAGE` 误删 `resources/runtime/.gitkeep`
每次跑打包会删 .gitkeep；记得 `git checkout -- resources/runtime/.gitkeep` 恢复（该目录是 gitignored 构建产物，.gitkeep 保目录进 git）。

### 6.7 开发期 node/pnpm 不在 PATH
本机 node/pnpm 在 `~/.nvm`，但当前 shell 不一定加载。可用打包的 node：`resources/runtime/node resources/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js ...`。Rust 工具链在 `~/.cargo/bin`（`export PATH="$HOME/.cargo/bin:$PATH"`）。

### 6.8 禁用 api-gateway（架构决策，B2 引入）
**它是什么 / 哪来的**：`api-gateway` 行（包 `@deepseek-ai/dsh-host-apiproxy`）是**官方 `dsh-web-app`（web profile）自带的**，见 `flock-b10-web-profile-dump.md`。它是官方 Web 前端的 RPC 网关（`/api` HTTP-RPC bridge），承载 `session.selectModel`/`session.models`/发消息/命令等 RPC，并为每个 agent 安装 per-agent 的 model selection（`installModelSelection(agent.ctx, selection)`，同时持有/管理该会话的模型选择）。**官方浏览器前端（client-connection / `ui-*`）就是靠打 `/api` 跟后端通信的。**

**为什么要禁**：我们自研 Flock UI 只打 `/flock/v1`（经 flock-app → flock-runtime），不走官方 `/api`，所以这个网关对我们没用。而它会给每个 agent 装一份 model selection；我们要实现"模型/推理选择"，flock-runtime 也要给 agent 自管 model selection（`selectionByConv` + 内联 `installSelection`）。若 api-gateway 还在，两者会**同时监听 `system-prompt/assemble` 与 `agent/request` waterfall，都改 provider/model，相互覆盖/冲突**，模型选择行为不可预期。禁掉它 = 关掉用不到的 `/api` 网关 + 消除双份 model-selection 安装，让 flock-runtime 唯一管理。

**在哪禁用**：`scripts/build-flock-profile.sh` 在建 profile 后向 profile 的 `cordis.patch.yml` append 一行 `- id: api-gateway` / `disabled: true`（我在 build-flock-profile.sh 里加的）。

**禁用影响**：
- ✅ 无功能损失：自研 UI 不依赖 `/api`；前端打 `/flock/v1`、命令走 `ctx.commands.execute`、模型选择由 flock-runtime 自管——B2 冒烟 21/21 全绿（含 `/permission` 命令执行、`selectModel` 生效）已验证。
- ❗ 唯一副作用：**官方 dsh Web 前端（"打开官方 DSH Web"调试入口）会失去 `/api` 通道而不可用**（官方 SPA 页面发不出会话请求）。这是预期的、可接受——我们以 Flock 自研 UI 为默认界面，官方 Web 仅作调试。

**排查提示**：若未来要恢复官方 dsh Web 调试页，需启用 api-gateway 并接受它与 flock-runtime 的 model selection 冲突（需协调，通常二选一管理）。

## 7. 验证方法（可复现）

### 7.1 端到端真机对话（真 DEEPSEEK_API_KEY）
```sh
# 读取真机 Flock key（隔离环境用，不落盘仓库）
DSH_HOME=/tmp/... FLOCK_DB_PATH=/tmp/flock.sqlite DEEPSEEK_API_KEY="$(从 ~/Library/Application Support/Flock/dsh-home/.credentials.yaml 取)" \
  resources/runtime/node .../bin.js --profile flock --host 127.0.0.1 --port 34917 --no-open
# 另终端：
curl -sN --max-time 60 -X POST http://127.0.0.1:34917/flock/v1/conversations/:id/messages \
  -H 'content-type: application/json' -H 'accept: text/event-stream' --data-binary @body.json
# 期望流式 data:{"type":"delta","text":"..."} → message_end → run_status:idle
```
SSE 帧序（对齐 v2.0 §10）：`message_start → delta*(text) → message_end → run_status(idle)`；错误发 `error` 帧。

### 7.2 单测
- Rust：`cd src-tauri && cargo test -- --test-threads=1`（14 passed）。
  - **注意**：默认并行跑时 `save_mirrors_key_into_process_env` 偶发失败——是**既有的 env 竞争**（多测试并发 set/remove `DEEPSEEK_API_KEY`），单线程全绿，与本改动无关。后续应把该测试隔离到独立 env。
- 前端：`cd ui && npm run build`（vue-tsc strict + vite）。

### 7.3 构建自包含 flock profile 模板
```sh
DSH_VERSION=0.1.1-rc.2 NPM_REGISTRY=https://registry.npmjs.org sh scripts/build-flock-profile.sh resources/runtime <out>
# 产出 <out>/flock-profile（~34M，插件已物化非 link），复制到 DSH_HOME/profiles/flock 即可 --profile flock 启动
```

## 8. 现状与已知限制（后续开发参考)

- **前端进 Flock UI 用 `runtime.dshBaseUrl` 作基址**（绝对地址 + CORS）。**发版最优是改同源**（壳 navigate 到 `http://127.0.0.1:{dsh_port}/`，由 flock-web 提供页面，前端走相对 `/flock/v1`）——v2.0 §8.1 既定路线，可彻底去掉 CORS/跨源/绝对基址问题。
- **`/abort` 中止接口还没实现**（v2.0 §10 有 `POST /conversations/:id/abort` 契约；`flock-runtime` 已有 `abort()`，但未暴露 HTTP 路由）。
- **会话 title 回填**：当前 conversation 用首条消息前 14 字作 title；`session-title` 服务可生成更智能标题（未接）。
- **其它视图仍是 mock**：dms/频道/看板/知识/Agent 档案还是 `data.ts` 静态数据，未接真后端（B2）。
- **多轮并发**：v2.0 §11.6 要求同一 conversation 同时只跑一个 run；`flock-runtime` 的 `activeRun` 已按 conversation 单 run，但 `sendInboxText` 前端用 `streaming` 标志挡了并发，需确认。
- **`resources/runtime` 是 gitignored 构建产物**：`plugins/` 与 `scripts/` 是源码（进 git）。当前本机 `resources/runtime` 无 `flock-profile`（未跑完整 bundle），开发态壳回落 `web`。

## 9. 关键文件清单

| 文件 | 作用 |
|------|------|
| `plugins/flock-app/` | 产品域 host 插件（package.json/cordis.patch/index.js/db.js） |
| `plugins/flock-runtime/` | 对话执行 host 插件（唯深入 ctx.agents） |
| `ui/src/flock/api.ts` | 前端 /flock/v1 客户端 + SSE 解析 |
| `ui/src/flock/FlockView.vue` | 三栏 UI（inbox 已接真后端，其余 mock） |
| `scripts/build-flock-profile.sh` | 打自包含 flock-profile 模板 |
| `scripts/bundle-runtime.sh` | 打 node+dsh+flock-profile 进 resources/runtime |
| `src-tauri/src/dsh_sidecar.rs` | 壳 spawn `--profile flock` + 模板复制 |
| `src-tauri/src/supervisor.rs` | 生命周期 + **status 携带 dshBaseUrl/dshPort** |
| `src-tauri/src/paths.rs` | `flock_profile_template` 字段 |

---

**文档结束。** 后续开发请以 `docs/Flock产品需求与技术说明v2.0.md` 的阶段 B1/B2 排期为纲，本记录作为已落地实现的映射与排查手册。
