# Flock B2 实现记录——对话体验优化 + Agent 过程展示

> 日期：2026-08-29  ·  分支：main
> 范围：B1（对话闭环）之后的这一整批工作，包含多轮用户反馈修复与新增的「过程步骤条 / 权限审批 / 待办清单」。
> 对应 commit：见正文「提交序列」。

---

## 1. 目标与背景

Flock 基于 DSH（DeepSeek Harness，pin `0.1.1-rc.2`）作为执行引擎，请求路径为：
`WebView → 同源 http://127.0.0.1:{dsh_port}/flock/v1 → flock-app → flock-runtime → ctx.sessions → SSE`。

本批次聚焦两件事：
1. **把 B1 之后一系列对话/UI 体验问题修稳定**（会话列表、输入框、@/ @ 菜单、模型/权限显示、消息收发等）。
2. **让「等待期间」可见**——Agent 思考/执行工具/注入上下文/走审批/维护待办时，前端能直观看到过程，避免误以为卡死。

---

## 2. 关键结论 / 根因回顾（踩坑记录）

- **凭证权限**：`~Library/…/Flock/dsh-home/.credentials.yaml` 必须为 `0600`，否则 dsh `credentials-local` 拒绝启动（`persist_dsh_credentials` 用 `fs::write` 默认 0644 踩坑）。
- **前端基址**：dsh 每次启动随机换端口，前端每次调 `/flock/v1` 前必须 `fetchStatus()` 刷新最新 `dshBaseUrl`，否则连旧端口/3080。
- **Agent 工具运行时**：flock profile 若缺 dsh-base 的 server 插件（如 `dsh-agent-loop`、`dsh-tools`），`ctx.tools[TOOL_RUNTIME_SCHEDULER]` 为 undefined，Agent 一跑就崩 `Cannot read properties of undefined (reading 'prepare')`。补装全套 dsh-base 插件解决。
- **技能（skills）**：`dsh plugin add` 只装依赖、核心 registry `dsh-skill` 需显式补装；且 `ctx.skills.list()` 在 provider 未挂载时返回空——改为 `flock-runtime.listSkills` **直接扫描** `~/.agents`、`~/.dsh` 及项目 `.agents/.dsh` 下的 `skills/*/SKILL.md`。
- **消息重复 / 顺序稳定**：
  - 会话列表按「最后一条消息时间」排序（不再用 `updated_at`，避免读/状态变化抖动）。
  - Agent 回复只落库一次：以 `assistant/message` 为权威（`run.committed` 标记），`chunk(finish)` 不落库，`turn/end` 仅未提交时兜底。
  - 同名会话列表用 `convId` 精确定位打开，不再命中第一条。
- **contenteditable 输入框（@/ token 变蓝）** 三连坑：
  1. `watch(refChips)` 对 `ref<数组>` 的 `push` 深比较不触发 → pick 末尾**显式** `rebuild*Html()`。
  2. scoped style 的 `.tok` 编译成 `.tok[data-v-xxx]`，手动 `innerHTML` 插入的元素无该属性不匹配 → 改 `:deep(.tok)`。
  3. contenteditable 会折叠普通空格、且光标放在 `&nbsp;` 前时空格被“号住”不可见 → 渲染用 `&nbsp;`，光标移到整段末尾（token+空格之后）。
- **过程事件**：DSH 通过 `session/event` 暴露完整事件（`tool/call`、`tool/result`、`step/start`、`request/context`、`todo/write`、`approval/*`……），此前 flock 只消费 `assistant/chunk`，其余丢弃 → 等待不透明。

---

## 3. 提交序列（main，倒序）

| commit | 说明 |
|---|---|
| `0a4d190` | **权限审批 + 待办清单**：approval/request answerer；`GET /approvals`+`POST /approvals/:id`；前端轮询弹审批浮层；`todo/write`→todo 卡片 |
| `c717650` | **过程步骤条**：`tool/call`/`result`、`step/start`、`request/context` → SSE `{type:'proc'}`；前端实时步骤条 |
| `238f8e2` | 删除引用后输入全变蓝修复：onEditorInput 同步过滤 refChips |
| `cfe56ae` | 选中后看不到空格：光标移到 token+空格之后 |
| `f0f1289` | 选中引用后空格可见：renderRefs 空格→`&nbsp;` |
| `cebb060` | @/ 变蓝根因：scoped `.tok`→`:deep(.tok)` |
| `750882c` | @/ 选中变蓝/加空格：pick 末尾显式 rebuild |
| `c70234a` | 输入框改 contenteditable、内联 token、光标定位 |
| `059307f` | ①Agent 回复重复落库 ②发送后清空输入框 ③同名会话按 convId |
| `207a0d5` | 恢复 resources/runtime/.gitkeep |
| `3b258ee` | @/ 选中不显示内容：watch deep:true + 光标 setTimeout |
| `ba0728b` | 输入框改 contenteditable（移除浮层 chips） |
| `0a748c8` | `/` 技能不出现：补装 dsh-skill + listSkills 直接扫目录；底部推理默认“高” |
| `71256f9` | 9 项体验优化：命名为工作空间、权限中文、输入框加宽、模型只显 3 个、@/菜单分类着色、/命令技能分类、session 冲突重试等 |
| `297af9f` | 删底部多余模型 tchip；补装 dsh-base server 插件（修 agent 工具运行时崩溃） |
| `40cf7d1` | 底部 composer 控件归位（+号/权限/推理/模型收入输入框） |
| `a333a4f` | 会话列表按消息时间排序（点击不跳动） |
| `c1f2632` | 消息无响应修复：session/event 累积 chunk+收尾+错误识别 |
| `e2cc32f` | `.credentials.yaml` 权限 0600（否则 dsh 拒绝启动） |
| `de947ab` | 前端每次调 /flock/v1 前刷新 runtime_status（拿最新端口） |

---

## 4. 新增能力详情

### 4.1 过程步骤条（`c717650`）
- **后端**：`flock-runtime/handleSessionEvent` 透传 `tool/call`→meta、`tool/result`→meta、`step/start`→meta、`request/context`(仅轻量摘要)→meta；`flock-app` 在 `rt.stream` 挂 `meta` 回调，SSE 输出 `{type:'proc', proc}`。
- **前端**：`api.ts` 新增 `ProcEvent` 并入 `StreamEvent`；`FlockView.procSteps` + `applyProc`；消息区上方步骤条——进行中工具带转圈（`.proc-spin`）、完成后变绿。
- 效果：复杂问题上等待时可见 `注入上下文 · bash ● · read ✅ …`。

### 4.2 权限审批（`0a4d190`）
- **后端**：flock-runtime 注册 `approval/request` answerer——把 `{toolName, reason, callId}` 存入 `pendingApprovals` 并 await 决策；返回 `allowed-once` / `rejected`；`signal` 中止→`cancelled`；120s 超时自动拒绝。
- **flock-app**：`GET /flock/v1/approvals`（未决列表）、`POST /flock/v1/approvals/:id`（`{decision:'allow-once'|'reject'}`）。
- **前端**：`onMounted` 起 1.5s 轮询未决审批 → 命中弹**审批浮层**（Agent 请求的 toolName + reason + 允许一次/拒绝）。

### 4.3 待办清单（`0a4d190`）
- 后端：`todo/write` 事件（整表快照 `event.data.todos = TodoItem[]{ content, status:'pending|in_progress|completed' }`）→ meta 透传。
- 前端：消息区 **todo 卡片**，完成项勾选/划线，展示 Agent 规划与进度。

### 4.4 模型 / 权限 / 技能显示
- 模型列表只取官方 catalog（删硬编码 deepseek-v4/chat/reasoner 扩充），DeepSeek 下只显 3 款。
- 权限中文映射：`允许只读 / 默认权限 / 完全允许`。
- `/` 菜单：命令组（上）+ 技能组（下），独立加载 `listSkills`。

### 4.5 输入框 / @/ 菜单
- 命名 - 工作空间；输入框加宽；底部 composer 控件归位为框内 `.box-bar`。
- @ 列表：文件组（上）+ 会话组（下）；选中引用在输入框内渲染为蓝色 token 并自动加空格；光标定位到引用之后。
- 删除引用后同步清理 refChips（不再残留变蓝）。

---

## 5. 验证

- 前端：`cd ui && npm run build`（vue-tsc strict + vite）通过。
- 后端：插件 `node --check`（flock-runtime / flock-app / flock-app:db）通过。
- 隔离冒烟（假 key + 隔离 DSH_HOME）：`/flock/v1` 链路、技能目录扫描命中 `~/.agents/skills`（20 个）、发送消息得到 `message_start→…` 而非崩溃。
- 工作区干净（`git status --short` 无改动）。

---

## 6. 现状限制 / 已知事项

- **重打包注意**：改了很多前后端 + profile 需重建，务必
  ```sh
  rm -rf "$HOME/Library/Application Support/Flock/dsh-home/profiles/flock"
  ./scripts/bundle-runtime.sh
  npm run build
  ```
- 审批浮层为轮询实现（1.5s），非实时 SSE 推送；决策即时回传。
- 审批需要 profile 内置审批服务可挂 answerer（`dsh-user-approval`）；若部署后未出现审批，检查 profile 是否含该插件。
- 步骤条/待办/审批仅覆盖**当前会话视图**；历史回放未做步骤条。
- 其它 DSH 事件（`command/run`、`compaction/start`、`llm/retry`、`subagent`、`team/*`、`web-search` 等）尚未在 UI 展示，属可选扩展。
- `resources/runtime/.gitkeep` 会被打包流程误删，每次恢复。

---

## 7. 相关文档
- `docs/Flock产品需求与技术说明v2.0.md`
- `docs/DeepSeekHarness插件开发手册.md`
- `docs/flock-B1实现记录.md`（上一阶段）
- `docs/flock-b10-profile对照表.md` / `flock-b10-web-profile-dump.md`（官方 profile 存档）
