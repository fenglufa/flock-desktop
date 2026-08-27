# Flock 产品需求与技术说明（PRD）v2.0

**日期：** 2026-08-27  
**状态：** 阶段 A 已完成；Web UI 已作为默认界面接入；本文指导 **DSH 插件化产品** 的下一阶段。  
**基座决策：** 只绑定 DeepSeek Harness（pin 版本），功能以 **自研 host 插件 + flock profile** 实现，不接其它 harness，不做官方 `/api` 逆向，不依赖社区网关作为运行时。

---

## 0. 当前真实进度（以你们现状为准）

| 项 | 状态 | 含义 |
|----|------|------|
| 桌面壳 / 启停 DSH | **已完成（原阶段 A）** | 安装包可拉起本机 DSH |
| 默认进入 **Flock Web UI** | **已完成** | 不再以官方 SPA 为首页 |
| 三栏信息架构 | **UI 已有** | 对话 / 消息 / 频道 / 看板 / 知识 / Agents + 头像菜单 |
| 对话空态 + 气泡左右 | **UI 已有** | 尚未接模型 |
| flock profile / 自研插件 | **未做** | UI 很可能仍是「壳打开的静态/独立前端」，尚未成为 DSH 组合里的 frontend 插件 |
| SQLite 产品库、流式对话 | **未做** | |
| 具名 Agent / 频道 / 看板 / 知识后端 | **未做** | |

**因此本文对「已实现」的改法是：壳和 UI 尽量留，把 UI 收编进 DSH 组合，并补产品插件；不要推倒重做三栏。**

---

## 1. 产品一句话

Flock 是跑在 **钉死版 DSH** 上的 **人机混编工作台**：默认助手承担 ChatGPT 式轻量对话；具名 Agent 与人同为一级公民；频道里共事；看板管任务；知识库存文档。

差异不在「再做一个大输入框」，而在 **成员、频道、任务责任人**。

---

## 2. 目标与非目标

### 目标

- 用户打开 Flock 即进入自有 UI，能完成真实「对话」闭环（流式、历史、新建会话）。  
- Agent 可创建、私信、入频道、当看板负责人。  
- 执行层只用 DSH（任意已配置模型）。  
- 安装包内含：DSH runtime + flock profile + 自研插件。

### 非目标

- 适配其它 Agent harness。  
- 以官方 Web UI 为产品。  
- 社区 `dsh-api-gateway` 作为生产依赖。  
- 第一期多人云协作、邮箱体系做满、Monogram 级 GenUI 铺满频道。

---

## 3. 整体架构

```text
Flock.app (Tauri，阶段 A 已有)
└── 启动 DSH --profile flock   （或等价组合入口）
      ├── 官方插件（保留）
      │     webserver / session / agent-loop / llm / tools / credentials …
      ├── 剔除或旁路
      │     官方 frontend-static（不再当默认页面）
      └── 自研插件（打进包）
            flock-web      现有三栏 UI
            flock-app      产品域 + SQLite + /flock HTTP
            flock-runtime  把「发送」接到 ctx.sessions
            flock-agents   Agent 人设 ↔ DSH session 策略（可先并进 flock-app）
            flock-collab   频道 / 看板 / 知识（阶段 C 再拆或先放 app）
```

**请求路径（对话）：**

```text
WebView
  → 同源  http://127.0.0.1:{dsh_port}/flock/...
  → flock-app
  → flock-runtime → ctx.sessions / agent
  → SSE/WS 回 UI
```

不再默认存在独立 `flock-server` 进程。若当前 UI 是另一端口的静态站，**阶段 B 要改成由 DSH webserver 提供 UI + /flock**（见 §8）。

---

## 4. 功能与插件对照

原则：**按层拆插件，不按菜单一人一个进程。**

| 产品功能 | 插件 | 阶段 |
|----------|------|------|
| 三栏壳、空态、气泡、头像菜单 | flock-web | 已有 UI → B 收编 |
| 对话（默认助手）、最近会话、新建会话 | flock-app + flock-runtime | B |
| 消息（私信具名 Agent）、Agent 主动汇报 | flock-app + flock-runtime | B2 / C |
| Agent 档案（头像、角色、模型、编辑、进行中任务） | flock-app（数据）+ flock-web（页） | B2 |
| 频道、成员、系统派活 | flock-collab 或 flock-app | C |
| 看板 + 任务状态 | flock-collab | C |
| 知识库目录/文档、检索注入 | flock-collab | C |
| Agent / 任务状态点 | flock-app 投影 + UI | B 起占位，C 做满 |
| 运行时与 API Key、打开官方 DSH | 壳菜单 + 官方 credentials；profile 可切 | A 已有，B 接到头像菜单 |
| 轻量 GenUI（确认按钮） | flock-web + flock-app 事件 | B 对话内最小集 |

推荐仓库形态：

```text
plugins/
  flock-web/
  flock-app/
  flock-runtime/
profiles/
  flock.yaml          # 组合清单
```

第一期允许 **flock-agents / flock-collab 的代码先写在 flock-app 包内**，目录先分模块，稳定后再拆包，避免过早微服务化。

---

## 5. flock profile（组合）

**保留官方（名称以你们 pin 版文档为准）：**

- host webserver  
- session、agent、agent-loop  
- llm 适配、credentials、settings  
- 必要 tools（对话一期可先最少工具，降低跑飞风险）

**默认不要当首页：**

- 官方 frontend-static  

**新增：**

```yaml
# 示意，字段以官方 composition 为准
- id: flock-app
- id: flock-runtime
- id: flock-web          # 接管 index / 静态资源 fallback
```

调试：头像菜单「打开官方 DSH Web」= 另启官方 profile 或临时加载官方 frontend，**不是**把官方 SPA 嵌回默认首页。

---

## 6. 产品信息架构（已定，插件按此实现）

左侧导航：

```text
FL 品牌
对话     默认助手，ChatGPT 式
消息     与具名 Agent 1:1（角标）
频道
看板
知识
Agents
（底）用户头像 → 资料 / 运行时与 Key / 通知 / 官方 DSH / 退出
```

中栏每类有「新建…」。  
对话空态：问候 + 中央输入 + 快捷胶囊；开聊后用户右、助手左。  
频道顶栏：对话 | 看板 | 知识。  
Agents 主区：档案 + 发起会话 + 进行中任务。

状态两套：

- Agent：空闲 / 执行中 / 等待你 / 失败 / 离线  
- 任务：排队 / Running / Review / Blocked / Done / Failed  

---

## 7. 数据（flock-app SQLite）

路径：`{Flock 用户数据}/flock.sqlite`（不要当 DSH session 主库）。

核心表（对话期先建前 4 张，其余可空表）：

- `conversations`（kind=`inbox|dm|channel`，`agent_id`，`dsh_session_id`，title，status）  
- `messages`（role=`user|assistant|system|agent`，content）  
- `runs`（dsh 一轮，status，error）  
- `agents`（name，role，description，model，prompt，status）  
- `channels` / `channel_members`  
- `boards` / `cards`  
- `knowledge_nodes`  

DSH session 只存执行痕迹；用户刷新看到的列表以 SQLite 为准。

---

## 8. 阶段 A 已完成后，现在要改什么

### 8.1 建议立刻改的（架构对齐）

1. **确认 Web UI 是怎么被打开的**  
   - 若 Tauri 加载的是 `file://` 或独立端口静态站：阶段 B 改为加载 `http://127.0.0.1:{dsh_port}/`（flock-web 提供的页面）。  
   - 壳里「Ready 后 navigate」的 URL 从「你们自己的静态地址」改为 **DSH 端口**（仍可读 `runtime.json`）。  

2. **启动参数改为 flock profile**  
   - 现在若是裸 `dsh web`，应改为加载 `profiles/flock`。  
   - 官方 SPA 从默认组合移除，避免和 flock-web 抢 fallback。  

3. **UI 里所有「以后打 flock-server」的假设作废**  
   - fetch 基址 = 当前页 origin，路径前缀 `/flock/v1`。  

4. **保留壳能力**  
   - 托盘、单实例、杀进程树、Key、runtime.json、熔断 **不要重写**。  

### 8.2 可以暂时不动的

- 三栏视觉与文案  
- 空态问候 / 胶囊  
- 头像菜单结构（先绑定空实现）  

### 8.3 明确不要做的

- 再起一个长期 flock-server 进程当主后端  
- 把对话历史只存在 DSH 官方侧栏  
- 为了快去接社区网关当生产路径  

---

## 9. 分阶段实现

### 阶段 A — 已完成

桌面壳 + DSH 拉起 + 进入 Flock UI。

### 阶段 B1 — 对话闭环（当前唯一 P0）

**交付**

- flock profile 能启动，默认就是现有 UI  
- `/flock/v1/conversations*` 可用  
- 空态发送 → 流式回复 → 落库 → 刷新仍在  
- 新建会话、最近列表  
- DSH 挂了有错误态  

**插件：** flock-web 收编、flock-app（对话表）、flock-runtime（session+stream）

**验收：** 见 §12。

### 阶段 B2 — Agent 与消息

- Agent CRUD + 档案页接真数据  
- 「消息」线程；可从对话「转给 Nova」（可先做成开一条 dm + 带上下文）  
- Agent 状态点  

### 阶段 C — 协作

- 频道、看板、知识、任务状态、顶栏三视图  
- Agent 主动汇报（run 结束写一条 dm/系统消息）  

### 阶段 D — 体验

- GenUI 在对话做满；频道内谨慎加  
- 检索注入、工作目录、计划模式等（空态控件先可禁用）  

---

## 10. B1 接口（页面只打这些）

```text
GET    /flock/v1/health
GET    /flock/v1/conversations
POST   /flock/v1/conversations
GET    /flock/v1/conversations/:id/messages
POST   /flock/v1/conversations/:id/messages     → SSE
POST   /flock/v1/conversations/:id/abort
```

SSE：`message_start` / `delta` / `message_end` / `error` / `run_status`。

实现全在 flock-app + flock-runtime，**不要让 flock-web 直接碰 ctx.sessions**。

---

## 11. 如何开发 DSH 插件（给研发的规范）

以下按官方公开模型整理；**包名、inject 字段、组合文件格式以你们 pin 的 DSH 文档 / examples 为准**，升级时只改插件，不改 UI 契约。

### 11.1 两类插件

| 类型 | 放哪 | Flock |
|------|------|--------|
| **Host 插件** | web 组合、和 UI/端口同生 | flock-web / app / runtime **全部 host** |
| **Agent 预设内插件** | 某个 agent 的 tools/skills | 不要把「创建会话列表」放这里 |

对话、路由、SQLite 属于 host。

### 11.2 包结构（建议）

```text
plugins/flock-app/
  package.json          name: @flock/dsh-app
  src/index.ts          export apply(ctx) 或 Service
  README.md
```

典型形态（示意）：

```ts
export const name = 'flock-app'
export const inject = ['webServer', 'sessions'] // 按实际服务名

export function apply(ctx) {
  ctx.webServer.register({
    kind: 'prefix',
    path: '/flock/v1',
    handler: flockRouter(ctx),
  })
}
```

- 路由冲突会抛错：`/flock` 前缀由 **flock-app 独占**。  
- 流式可在 handler 里保持连接（官方 webserver 允许 SSE）。  
- 注册必须可卸载（`register` 返回 disposer / `ctx.effect`），避免 HMR 重复挂路由。

### 11.3 flock-web

- 认领 **index / 静态资源 fallback**（官方文档：fallback 只能有一个主人）。  
- 构建产物放到插件资源目录，由组合加载。  
- 前端 `base` = `/`，API = `/flock/v1`。  
- 不要在 React/Vue 里 `import` DSH 内部包去调 session。

### 11.4 flock-runtime

- 唯一允许深入 `ctx.sessions` / agent 的包。  
- 对外函数：`ensureSession(conversation)`、`send(content, onDelta)`、`abort()`。  
- DSH 内部事件名变化时 **只改这一包**。  
- 对话一期可限制工具集，默认助手少跑破坏性 tool。

### 11.5 组合与本地开发

```text
# 示意
dsh web --profile ./profiles/flock.yaml
# 或文档中的 compose / overlay 方式
```

开发：

1. 官方文档：architecture、web-server、session、Cordis primer。  
2. 先让 `/flock/v1/health` 在 DSH 端口 200。  
3. 再接 UI。  
4. 用官方 Web 仅作对照，不作为依赖。

钉版本：`scripts/pin-dsh-version.txt` 与插件 `peer` 范围写死，升级单独开任务。

### 11.6 编码约定

- 只绑定 `127.0.0.1`（沿用壳策略）。  
- 不把模型 Key 下发浏览器。  
- 日志带 `conversation_id` 与 `dsh_session_id`。  
- 同一 conversation 同时只跑一个 run。  
- MIT/DSH 许可证与自研插件版权分开声明。

### 11.7 测试

- flock-app：SQLite + mock runtime 测 API。  
- flock-runtime：对着 pin 版 DSH 打一条真实 session（CI 可用 mock llm）。  
- 壳：profile 启动后必现 Flock UI 而非官方 SPA。

---

## 12. 阶段 B1 验收

1. 打开 Flock → 仍是你们的三栏空态对话。  
2. 发送或点胶囊 → 流式字，用户右、助手左。  
3. 重启 App，最近对话和全文还在（SQLite）。  
4. 新建会话回空态，旧会话仍在中栏。  
5. 进程列表仍是「壳 + 一份 DSH」，没有第三个业务 Node（除非你们临时开发用 vite，发版必须收掉）。  
6. 关掉 DSH 或拔模型 Key → UI 明确错误，可重试。  

---

## 13. 研发任务拆分（B1 开工包）

| ID | 任务 | 产出 |
|----|------|------|
| B1-0 | 对照 pin 版写出 `profiles/flock`（保留/剔除清单） | 能启动且无官方 SPA |
| B1-1 | flock-web 接管静态与 fallback；壳 navigate 到 dsh_port | 现有 UI 同源 |
| B1-2 | flock-app：health + conversations CRUD + SQLite | 不连模型也能存假消息 |
| B1-3 | flock-runtime：session + stream | health 之后的真模型 |
| B1-4 | UI 接 `/flock/v1`（空态/列表/SSE） | B1 验收 1–4 |
| B1-5 | 错误、中止、单 run 锁、日志 | 验收 6 |

---

## 14. 风险

| 风险 | 缓解 |
|------|------|
| DSH preview breaking | pin 版本；破裂只进 flock-runtime |
| 官方与 flock 抢 web fallback | profile 明确单一 fallback 主人 |
| 插件过碎 | B1 只三包 |
| UI 已独立端口，收编成本 | 发版走同源；开发可 vite proxy 到 dsh_port |

---

## 15. 给技术负责人的一句话

> 阶段 A 的壳和三栏 UI 留下。下一件事不是再写 flock-server，而是：**用 flock profile 换掉官方前端，把现有 UI 变成 flock-web，用 flock-app/runtime 在同一 DSH 进程里把「对话」接进 ctx.sessions。**

需要下一份附件时，优先做 **`profiles/flock` 保留/剔除对照表（按你们 pin 的包名填空）**，而不是再扩产品范围。