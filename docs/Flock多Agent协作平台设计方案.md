# Flock 多 Agent 协作平台设计方案

**日期：** 2026-08-31
**状态：** 待审核（确认后开始实现）
**关联文档：** `Flock产品需求与技术说明v2.0.md`、`设置页实现方案.md`

---

## 0. 背景与定位

当前 Flock 是「单 Agent 助手」（用户 ↔ 一个助手）。本方案将其升级为 **多 Agent 协作平台**：**Agent 是一级成员**，和用户一样参与协作。

**核心产品形态：**
- **消息（私信 DM）**：用户 ↔ Agent 一对一对话。
- **频道（群聊）**：用户 + 多个 Agent 成员在频道里讨论工作。
- **看板**：安排/跟踪任务（指定负责人、状态流转）。
- **知识**：协作产出沉淀为文档。
- **Agents**：配置每个 Agent 的**名称、介绍、模型、能力、提示词**。

> **产品核心就是多 Agent**。因此不再讨论 subagent 作为产品形态；Agent 是产品的一级成员。

---

## 1. 已确认的核心决策

| # | 决策 | 说明 |
|---|------|------|
| 1 | **Agent 是持久身份** | 在 Agents 配置中心预配置，之后可反复加入频道/私信，不是临时创建的。 |
| 2 | **一个 Agent 成员可同时出现在多个频道** | agent 与 channel 是多对多关系（membership 表）。 |
| 3 | **模型是 Agent 的固定属性** | 配置哪个用哪个；**会话内不可修改**，只能去 Agents 配置中心改。 |
| 4 | **接受 DSH agent-team 的实验性风险** | 但**不用 agent-team 作为产品底座**（见 §6），DSH 只做单 Agent 执行引擎。 |
| 5 | **私信（DM）独立一张表** | 不复用 channels。 |
| 6 | **频道内 @ 定向** | 用户 `@某Agent` 只发给该 Agent；不 @ 则广播给频道内所有 Agent 成员。 |
| 7 | **用户是一级成员** | 有身份（头像/昵称/介绍）。启动时**随机创建**一个本地用户（免登录）。左侧导航底部显示当前用户头像，点击弹出个人资料。 |
| 8 | **为云端版铺路** | 多种成员类型从一开始就支持：`member_type = 'user' \| 'agent'`。后续云端版频道的成员可以是其它用户。 |
| 9 | **Agent 能力是自由文本** | 用户自己编辑一段提示词，作为该 Agent 的角色/能力描述。 |
| 10 | **频道内 Agent 只在被 @ 时响应** | 未被 @ 的其它消息，Agent 不自动搭话。 |
| 11 | **频道完整 CRUD** | 创建/删除/重命名/成员管理等频道相关操作都要实现，不遗漏。 |

---

## 2. 技术选型与架构

### 2.1 架构原则
- **Flock 是主，DSH 是引擎**：产品级数据模型（成员/频道/看板/知识/Agent 配置）全部由 **Flock 自建（SQLite）**；DSH 只负责「把某个已配置的 Agent 按它固定的 model 拉起来干活」。
- **DSH agent-team 不用作产品底座**（原因见 §6.2），改用现有**单 Agent 会话**为每个 Agent 在频道/私信建独立 session。

### 2.2 为什么不用 DSH agent-team 做底座
调研 0.1.2-alpha.2 的 `agent-team`（`ctx.agentTeams` TeamService）结论：
- roster 是 **agent-only**（role 只有 `lead | teammate`），**用户不在 roster 里**。
- teammate 是**一次性 spawn** 的，不是产品预配置的持久 Agent 身份。
- `SpawnTeammateRequest` 有 `provider` **无独立 `model`**（model 继承 lead）。
- 工具名与 subagent 控制重叠（会改写 subagent）。

→ 这些都不符合"Agent 持久成员、进多频道、固定模型、用户参与"的产品要求。**所以 Flock 自建成员系统，DSH 只做执行。**

---

## 3. 数据模型（Flock SQLite）

沿用现有 `conversations`/`messages`（kind 已预留 `dm|channel`），**新增**以下表。所有成员关系表都带 `member_type`，为云端多用户铺路。

### 3.1 用户与 Agent（成员身份）

```sql
-- 当前用户（本地单用户；为云端铺路）
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  nickname   TEXT NOT NULL,
  bio        TEXT DEFAULT '',
  avatar     TEXT DEFAULT '',          -- 头像（图片路径/色块标识）
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Agent 成员（持久身份）
CREATE TABLE IF NOT EXISTS agents (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,         -- 名称
  description   TEXT DEFAULT '',      -- 介绍
  provider      TEXT NOT NULL,        -- 模型供应商
  model         TEXT NOT NULL,        -- 固定模型
  abilities     TEXT DEFAULT '[]',    -- 自由文本能力标签（JSON 数组）
  prompt        TEXT DEFAULT '',      -- 角色提示词（用户编辑）
  avatar        TEXT DEFAULT '',
  system_prompt TEXT DEFAULT '',      -- 可选系统提示词
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
```

### 3.2 私信（DM）

```sql
-- 私信会话：user ↔ agent 一对一
CREATE TABLE IF NOT EXISTS dms (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 私信消息
CREATE TABLE IF NOT EXISTS dm_messages (
  id          TEXT PRIMARY KEY,
  dm_id       TEXT NOT NULL REFERENCES dms(id),
  sender_type TEXT NOT NULL,          -- user | agent
  sender_id   TEXT NOT NULL,
  content     TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
```

### 3.3 频道（群聊）

```sql
-- 频道
CREATE TABLE IF NOT EXISTS channels (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT DEFAULT '',
  owner_type  TEXT NOT NULL,          -- user | agent
  owner_id    TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- 频道成员（多态：user | agent，多对多）
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id  TEXT NOT NULL REFERENCES channels(id),
  member_type TEXT NOT NULL,          -- user | agent
  member_id   TEXT NOT NULL,
  joined_at   INTEGER NOT NULL,
  PRIMARY KEY (channel_id, member_type, member_id)
);

-- 频道消息
CREATE TABLE IF NOT EXISTS channel_messages (
  id               TEXT PRIMARY KEY,
  channel_id       TEXT NOT NULL REFERENCES channels(id),
  sender_type      TEXT NOT NULL,     -- user | agent
  sender_id        TEXT NOT NULL,
  content          TEXT NOT NULL DEFAULT '',
  thread_parent_id TEXT,              -- 线程（可选，回复某条时）
  created_at       INTEGER NOT NULL
);
```

### 3.4 看板与知识（第二期，设计先定）

```sql
-- 看板任务
CREATE TABLE IF NOT EXISTS board_tasks (
  id            TEXT PRIMARY KEY,
  board_id      TEXT NOT NULL,
  title         TEXT NOT NULL,
  description   TEXT DEFAULT '',
  assignee_type TEXT,                -- user | agent
  assignee_id   TEXT,
  status        TEXT NOT NULL DEFAULT 'todo',   -- todo | doing | done
  priority      TEXT DEFAULT 'normal',
  blocked_by    TEXT DEFAULT '[]',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

-- 知识文档
CREATE TABLE IF NOT EXISTS knowledge_docs (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  content      TEXT DEFAULT '',
  owner_type   TEXT NOT NULL,
  owner_id     TEXT NOT NULL,
  channel_id   TEXT,                 -- 来源频道（可选）
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
```

---

## 4. 关键流程

### 4.1 启动创建用户（改 flock-app 启动初始化）
- 检查 `users` 表，无则**随机生成**一个默认用户（自动生成昵称 + 初始头像色块），写入。
- 前端左侧导航**底部显示当前用户头像**；点击头像弹「个人资料」→ 查看/编辑昵称、介绍、头像。
- 本地版免登录；后续云端版再接入账号体系（数据模型已预留多用户）。

### 4.2 创建/编辑 Agent（Agents 配置中心）
- 填：名称、介绍、模型（provider+model）、能力标签（自由文本）、提示词、头像 → 写 `agents` 表。
- 模型固定，会话内不可改，只能在此中心改。

### 4.3 频道 @ 定向讨论
示例：频道「产品组」有用户 + Agent「审阅」「写作」。
- 用户发 `@审阅 看看这个方案` → **只发给** Agent「审阅」，其独立 session 处理并回复。
- 用户发 `大家讨论下方案`（不 @）→ **广播**给频道内所有 Agent 成员。
- 用户发 `@写作 @审阅 一起看` → 发给两者。
- 每个 Agent 在频道内有**独立 DSH session**（见 §5.2）。
- Agent 回复 → 写 `channel_messages`（sender_type='agent'）→ 前端在它自己头像旁显示。

### 4.4 私信（DM）
- `dms` 一对一（user ↔ agent），`dm_messages` 存消息，派发给该 Agent 的独立 session。

### 4.5 看板任务指派（第二期）
- 任务 `assignee` = 某 Agent（或 user）→ 推送认领/推进。

### 4.6 知识沉淀（第二期）
- 频道讨论产出 / Agent 完成 → 可保存为 `knowledge_docs`。

---

## 5. 频道相关接口（完整 CRUD，不遗漏）

### 5.1 频道
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/flock/v1/channels` | 频道列表 |
| POST | `/flock/v1/channels` | 创建频道 |
| GET | `/flock/v1/channels/:id` | 频道详情（含成员） |
| PUT | `/flock/v1/channels/:id` | 重命名/改描述/改所有者 |
| DELETE | `/flock/v1/channels/:id` | 删除频道 |
| GET | `/flock/v1/channels/:id/messages` | 拉频道消息（含线程） |
| POST | `/flock/v1/channels/:id/messages` | 发送频道消息（支持 @ 提及） |
| GET | `/flock/v1/channels/:id/members` | 成员列表 |
| POST | `/flock/v1/channels/:id/members` | 添加成员（用户/Agent） |
| DELETE | `/flock/v1/channels/:id/members` | 移除成员 |

### 5.2 Agent 在频道内的执行会话（DSH 侧复用）
- 复用现有 `ensureSession` + `installModelSelection`（已支持 per-conversation model）。
- `sessionId = ${channel_id}#${agent_id}`：每个 Agent 在频道内是独立、稳定的 session。
- `agentOptions` 注入该 Agent 的 `provider/model`（固定）。
- 频道消息送达目标 Agent 时，用它的 session 发送并收回复，落库 `channel_messages`。

### 5.3 其它接口（一期）
- `users`：GET `/flock/v1/users/me`，PUT `/flock/v1/users/me`
- `agents`：GET `/flock/v1/agents`，POST，PUT `/:id`，DELETE `/:id`
- `dms`：GET `/flock/v1/dms`，POST `/flock/v1/dms`，GET/POST `/:id/messages`

### 5.4 第二期接口
- `boards`：GET/POST，GET/POST `tasks`，PUT `tasks/:id`
- `knowledge`：GET/POST，GET/PUT `/:id`

---

## 6. DSH（DeepSeek Harness）接入说明

### 6.1 DSH 的角色
只做「单 Agent 执行引擎」：为每个已配置的 Agent 在频道/私信建独立 session，注入其固定 model，接收消息、产出回复。

### 6.2 明确不用 agent-team 作为底座
- roster agent-only，用户不在其中。
- teammate 一次性 spawn，非持久身份。
- 无独立 model 字段。
- 实验性，会改写 subagent 工具。

### 6.3 模型的设置
- Agent 的 `provider` + `model` 是固定属性。
- 创建其 session 时通过 `agentOptions`/`selectionByConv` 注入，**会话内不改**。

---

## 7. 前端改造（mock → 真实）

- **左侧导航**：`对话`(inbox) / `消息`(dms) / `频道`(channels) / `看板`(boards) / `知识`(knowledge) / `Agents`(agents) 从静态 mock 改为真实 API 驱动。
- **底部当前用户**：显示头像，点击弹「个人资料」（昵称/介绍/头像编辑）。
- **频道详情**：消息流（多成员发言，按 sender 显示不同头像/颜色/名字）+ 成员列表 + @ 提及（点击 @ 触发补全）。
- **Agents 配置中心**：创建/编辑 Agent（名称/介绍/模型/能力/提示词）。
- **DM 列表 + 单聊**。

---

## 8. 分阶段实施计划

### 第一期（主链路）
1. 数据层：建「users / agents / dms / dm_messages / channels / channel_members / channel_messages」表（含幂等迁移）。
2. 用户：启动随机创建用户 + `/flock/v1/users/me`。
3. Agent：Agents 配置中心（创建/编辑/删除）。
4. 频道：完整 CRUD + 成员管理 + 消息（@ 定向）。
5. DM：私信列表 + 单聊 + 派发 Agent session。
6. 前端：导航 + 各视图接通真实 API。

### 第二期
- 看板（board_tasks）+ 知识（knowledge_docs）+ 沉淀流程。

---

## 9. 待确认 / 风险

- **DSH 执行引擎稳定性**：单个 Agent 在多个频道/私信各有一个 session，多 session 并发执行能力需实测。
- **@ 提及解析**：`@Agent名` 的解析规则（空格/标点边界）需定义清晰，避免误判。
- **频道无 @ 广播**：广播给所有 Agent 时，多 Agent 同时响应可能刷屏，需讨论是否需要「谁最适合回答」的轻量引导（一期先广播，后续再优化）。
- **本地用户模型**：一期单用户，云端版需迁移到多用户 + 账号体系（数据模型已预留）。

---

## 10. 结束语

本方案把 Flock 从「单 Agent 助手」升级为「多 Agent 协作平台」，Agent 是一级成员。关键架构决策：**Flock 自建产品级数据模型，DSH 只做单 Agent 执行引擎**。核心主链路（用户 + Agent + 频道 @ 讨论 + 私信 DM）在一期跑通，看板/知识二期。

> 待你审核确认后开始实现。
