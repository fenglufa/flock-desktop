# flock profile 保留/剔除对照表（B1-0）

**依据：** 官方 `web` profile 插件树（pin 0.1.1-rc.2），存档见 `flock-b10-web-profile-dump.md`。
**生成：** `DSH_HOME=/tmp/xxx node resources/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js web --dump-config`
**目标：** B1 的第一件产出——写清楚 flock profile「保留 / 剔除 / 保持禁用」各有哪些行、为什么，供 B1-1 实际建 profile 与后续 patch 用。

---

## 0. 原则（来自 v2.0 + 插件手册）

- **挂插件、不改内核**：不 fork 上游 `deepseek-harness/packages/`，Flock 插件做树外 bundle，`dsh plugin --profile flock add`。
- **三层角色分清**：Plugin（`apply(ctx)` 代码）/ Bundle（npm 包+`dsh.bundle.patch`）/ Profile（组合清单，`dsh plugin` 维护，**不手写 profile package.json**）。
- **传输层必须留**：`webserver` + `web-startup` + `web-runtime`（提供端口、trustedHosts、fallback 框架）。
- **前端唯一主人**：fallback 只能一个 owner；官方 UI roster（`ui-*`/`client-*`）与官方 frontend dist 由 flock-web 接管。
- **一期最少工具**：沿用官方 web「禁用大部分 tool」的做法，防默认助手跑飞。

---

## 1. 保留（host 核心，对话闭环/产品库依赖）

| id | 包 | 为什么留 |
|----|----|----------|
| `timer` | `@deepseek-ai/cordis-plugin-timer` | 基础定时器服务 |
| `llm` / `llm-deepseek` | `@deepseek-ai/dsh-llm(+deepseek)` | 模型执行 |
| `session` | `@deepseek-ai/dsh-session` | 会话存储与事件（flock-runtime 依赖） |
| `agent` / `agent-loop` / `agent-default-model` | `@deepseek-ai/dsh-agent*` | 对话驱动（flock-runtime） |
| `session-persistence-jsonl` | `@deepseek-ai/dsh-session-persistence-jsonl` | 会话落盘（DSH log） |
| `session-title(llm)` | `@deepseek-ai/dsh-session-title*` | 会话标题 |
| `settings` / `credentials` | `@deepseek-ai/dsh-settings-file` / `dsh-credentials-local` | 配置与凭据 |
| `approval` / `permission` | `@deepseek-ai/dsh-user-approval` / `dsh-permission-presets` | 权限/审批 |
| `shell-env` | `@deepseek-ai/dsh-shell-env` | DSH_WEB 变量、host 归属 |
| `commands` / `command-feedback` | `@deepseek-ai/dsh-commands*` | 斜杠命令体系 |
| `goal` / `goal-round-driver` / `command-goal` | `@deepseek-ai/dsh-goal*` | 目标会话（可暂不启用但保留） |
| `subagent` / `subagent-*-in-process` | `@deepseek-ai/dsh-subagent*` | 子代理注册（一期对话可省但保留） |
| `tool-subagent-report` | `@deepseek-ai/dsh-tool-subagent-report` | host 平面（不可省） |
| `token-meter` | `@deepseek-ai/dsh-token-meter` | 上下文计量 |
| `timeout-policy` / `repeat-tool-reminder` | `@deepseek-ai/dsh-*` | 超时与重试提醒 |
| `spill-local` / `spill-policy` / `session-checkpoint-policy` | `@deepseek-ai/dsh-*` | 溢出/检查点 |
| `web` / `web-search-deepseek` | `@deepseek-ai/dsh-web` / `dsh-web-search-deepseek` | 联网搜索（可暂禁但保留） |
| `system-prompt` | `@deepseek-ai/dsh-system-prompt` | 系统提示（flock 可覆盖 persona） |
| `agent-presets` | `@deepseek-ai/dsh-agent-presets` | agent preset 机制（B2 用） |
| `session-query-sqlite` | `@deepseek-ai/dsh-session-query-sqlite` | **SQLite 能力**（flock-app 产品库原型可参照） |

## 2. 传输层（必须保留，且是 flock-web 覆盖点）

| id | 包 | 保留理由 / 覆盖动作 |
|----|----|---------------------|
| `web-startup` | `@deepseek-ai/dsh-web-app/startup` | 提供 `webStartup` 服务：`--host/--port/--no-open` 的解析来源。**保留原样** |
| `webserver` | `@deepseek-ai/dsh-host-webserver` | HTTP 路由载体：`register({kind,path,handler})`，flock-app 的 `/flock/v1` 挂这。**保留原样** |
| `web-runtime` | `@deepseek-ai/dsh-web-app` | 提供 `webRuntime.trustedHosts`（trust fence 依赖）+ 挂 **frontend-static fallback owner**。**flock 需要它**，但要**覆盖其 distIndex 为 flock-web 的 dist**（或由 flock-web patch 接管 fallback） |

> 结论：官方 `web-runtime` 里的前段 dist 解析 + fallback 挂载，是「把官方 SPA 换成 flock-web」的杠杆点。B1-1 在此覆盖。

## 3. 剔除（官方前端 roster，flock-web 接管）

| 类别 | 行 id | 不装的理由 |
|------|-------|-----------|
| 官方浏览器 roster | `client-hmr` `modules` `connection` `api-remotes` `client-runtime` `cordis-client-runner` | 这些是官方 SPA 的浏览器半边，Flock 自有三栏 UI，不走官方 client slot |
| 官方 UI 插件 | `ui-theme` `ui-layout` `ui-renderer` `ui-sidebar` `ui-settings*` `ui-conversation` `ui-brand-official` `ui-attachment` `ui-tool` `ui-cordis` `ui-workflow-run` `ui-deliverables` `ui-workspace` `ui-input-trigger` `ui-commands` `ui-skill` `ui-subagent` `ui-reference` `ui-jobs` `ui-goal` `ui-message-feedback` `ui-model-selection` `ui-permission` `ui-agent-preset` `ui-settings-plugins` `ui-plan` `ui-user-questions` `ui-trajectory` … | 官方 Web UI 半边，与 flock-web 冲突；不装则 `window.__DSH_BOOT__` 只含 flock 需要的部分 |
| 官方前端 dist | `@deepseek-ai/dsh-web-frontend` | 官方静态产物，Flock 用自研 dist |

## 4. 保持禁用（还原官方 web 的 `disabled: true` 工具行，防默认助手跑飞）

> 官方 web 因「web 偏对话」把以下工具禁用；Flock 一期对话沿用同一策略（v2.0 §4「对话一期可先最少工具，降低跑飞风险」）。**保留这些行的 `disabled: true`**，不要把工具重新点开。

| 行 id |
|-------|
| `hmr`（disabled:true 原样） |
| `tool-bash` `tool-pwsh` `tool-jobs` `tool-fs` `tool-fs-search` `tool-skill` `tool-subagent-control` `tool-subagent-list-agents` `tool-subagent` `tool-subagent-fork` `workflow-worker-thread` `tool-workflow` `tool-goal` `plan-mode` `compaction-basic` `command-compact` `tool-result-pruner` `tool-todo` `tool-ralph` `tool-str-replace-editor` `tool-web` `skill-filesystem` `agent-instructions` |

## 5. 后续 patch 提示（写进 B1-1 再看）

1. **flock profile 组成**（示意，字段以 pin 版 dump 为准）：
   ```yaml
   # dsh-web-app 已是 web profile 的一层；flock profile 在其上叠加：
   #  - 覆盖 web-runtime：distIndex → flock-web 的 dist/index.html
   #  - 剔除（或不加载）官方 ui-*/client-* roster
   #  - insert flock-app（/flock/v1）、flock-runtime、flock-web
   ```
2. **不要手写 profile 的 package.json**：用 `dsh plugin --profile flock add ./plugins/flock-app` 等让它维护。
3. **升级只进 flock-runtime**：DSH pin 不变，`dump-config` 行 id/包名变化只适配这一包（v2.0 §14 风险表）。

## 6. 待确认（B1-1 决定）

- flock-web 嵌入法：**A 替换官方 SPA fallback**（发版推荐） vs **B 官方 SPA 仍在、flock 走 `/flock/app`**（开发对照）。v2.0 倾向 A。
- `web-runtime` 保留 vs 完全自建 fallback（B1-1 实测 patch 下跑通后定）。
- `modules` / `connection` 是**双面**行（node 半边同时是 host）：`modules`（@deepseek-ai/dsh-client-modules）扫描浏览器 roster 进 `window.__DSH_BOOT__`，`connection`（@deepseek-ai/dsh-client-connection）把网关绑到 webserver `/api`。若 flock 不用官方 client 且不走 `/api`，可让这些行不激活；但若 `/flock/v1` 仍走官方 webserver 的 gateway，需验证**不加载这些行是否影响 webserver 正常 serve**——B1-1 dump-config 复核。
- 一期是否保留 `goals`/`subagent`（建议保留但 default 不启用，避免过早裁剪官方行）。

---

**对照表结束。** B1-1 用本表实际建 `profiles/flock`：先 `dsh plugin --profile flock add`，再 dump-config 校验「无官方 SPA、/flock 可挂」。
