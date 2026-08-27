# 附件：DeepSeek Harness 插件开发手册（Flock 研发用）

**依据：** [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 当前公开文档（Architecture、Cordis Primer、Package and install a plugin、Cookbook、Web Server 子系统等）。  
**注意：** DSH 处于 developer preview，**会 breaking**。本手册讲的是官方机制；具体 `ctx` 方法名、patch YAML 字段以你们 **pin 版本** 的文档与 `dsh --dump-config` 为准。  
**官方仓库暂不接受外部 PR**；Flock 插件做 **树外 bundle**，用 `dsh plugin add` 或安装包预置进 profile，不要 fork 进上游 monorepo。

官方入口文档：

- 架构：[docs/architecture.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)  
- 安装插件：[Package and install a plugin](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish)  
- Cordis：[docs/cordis-primer.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cordis-primer.md)  
- 扩展地图：architecture 文末 *Where new behavior goes*  
- HTTP：[HTTP 服务器](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-server)

---

## 1. 先建立官方心智模型

DSH 的口号是 **Everything is a Plugin**。底层是 **Cordis**：没有「只能改源码的特权内核」；扩展方式是 **在组合里再挂一个插件**，注册都是可撤销的 effect，插件卸载时拆掉。

五个 Cordis 概念（写插件前必懂）：

1. **插件**是带 `apply(ctx)` 的对象，或 `Service` 子类。  
2. **Context** 是服务仓库：别人用 `ctx.sessions`、`ctx.llm`、`ctx.webServer`，不 import 实现类。  
3. **`inject`** 声明依赖。缺服务就等，不要靠「谁写在 YAML 前面」。  
4. **事件**有 `emit` / `waterfall` / `parallel` / `serial`。waterfall 必须 `next()`，不调用等于截断。  
5. **注册必须可逆**：`ctx.effect()` / `ctx.on()` / `webServer.register` 的返回 disposer。

一次运行中的 `dsh` = 启动时按层叠出来的 **插件树**，不是一个写死的单体。

---

## 2. 三个必须分清的词

| 词 | 是什么 | 回答的问题 | 声明 |
|----|--------|------------|------|
| **Plugin** | 一段 `apply(ctx)` 代码 | 运行时做什么 | `export const name` + `apply` |
| **Bundle** | npm 包 + 一层配置 | 这个包装进组合的哪些行 | `package.json` → `dsh.bundle.patch` |
| **Profile** | `$DSH_HOME/profiles/<name>` | 启动时叠哪些 bundle、什么顺序 | `dsh.profile.bundles` |

官方原话：**bundle 是你写出来分发的；profile 是用户 `dsh --profile <name>` 启动的。两者不是同一个东西。**

发行版自带模板 profile：

- **`web`**：`dsh-base` + `dsh-web-app`（浏览器应用）  
- **`headless`**：无 HTTP 服务器的一次性 runner  

`dsh-base` 是几乎所有 profile 的第一层：模型、工具、持久化、沙箱、审批、设置、凭据。

查看机器上真正启动的树：

```sh
dsh --profile web --dump-config
```

打印出的 **每一行都可以被你们的 patch 整行替换**。

---

## 3. 配置叠加顺序（官方规定）

从空列表开始，后写的覆盖先写的（按 **行 id**，且是 **整份 config 替换，不是 deep merge**）：

1. profile 里 `dsh.profile.bundles` **按数组顺序** 的每个 bundle patch（一般 `@deepseek-ai/dsh-base` 最先）  
2. 该 profile 自己的 `cordis.patch.yml`  
3. 整机 `$DSH_HOME/cordis.patch.yml`  
4. 命令行 `--patch <file>`（按参数顺序）

对 Flock 的含义：

- 覆盖官方 frontend / 插入 `/flock` 路由：写在 **你们 bundle 的 `cordis.patch.yml`** 或 flock profile 的 patch 里。  
- 改某一行时必须 **重写该行需要的全部 config 键**，只改一个键会把其它键抹掉。

---

## 4. 官方最小插件（必须能手写一遍）

官方教程目录：

```text
hello-plugin/
  package.json
  cordis.patch.yml
  index.js
```

`package.json`：

```json
{
  "name": "dsh-hello-plugin",
  "version": "0.1.0",
  "type": "module",
  "main": "index.js",
  "files": ["index.js", "cordis.patch.yml"],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" }
  }
}
```

没有 `dsh.bundle` 的包也能被 pnpm 装进 profile，但 **不会作为一层激活**，只当库。

插件入口：

```js
export const name = 'hello-plugin'

export function apply() {
  console.log('[hello-plugin] plugin loaded!')
}
```

`cordis.patch.yml`（插入一行，用 **包名** 而不是相对路径，以便安装后 Node 能解析）：

```yaml
- insert:
    - id: hello
      name: dsh-hello-plugin
```

安装与验证：

```sh
dsh plugin --profile demo add ./hello-plugin
dsh --profile demo --dump-config    # 应出现 # == dsh-hello-plugin
dsh --profile demo
```

`dsh plugin --profile X add|remove ...` 在该 profile 目录里转发给 **pnpm**。  
**不要手写 profile 的 package.json**，由 `dsh plugin` 维护。首次 add 会建 profile，并自动把 `@deepseek-ai/dsh-base` 放第一层。

从 GitHub 装 TypeScript 插件：git 装的是源码，**不会替你跑 build**。官方要求作者提供自包含 `prepare` 构建 `lib/`，或发 **已构建的 npm / tgz**。pnpm 10+ 还要在 profile 里 `allowBuilds`。  
**Flock 发版应打 tgz / 预置 lib，不要让用户 allowBuilds。**

---

## 5. 插件代码形态

### 5.1 函数插件（最常见）

```ts
export const name = 'flock-app'
export const inject = ['webServer', 'sessions'] // 服务名以 dump-config / 类型为准

export function apply(ctx: any, config?: any) {
  const dispose = ctx.webServer.register({
    kind: 'prefix',
    path: '/flock/v1',
    handler: (req, res) => { /* ... */ },
  })
  ctx.effect(() => () => dispose())
}
```

`inject` 未满足时 **本行不激活**。不要在 `apply` 里假设「webServer 一定已经 listen 完」——webserver 文档写的是激活时立即 listen，失败则整段 fiber 启动失败。

### 5.2 带 Config

官方 in-tree 包常用 Zod/`schemastery` 的 `Config`。树外插件同样可以；用户 override 的是 **整行 config**。

### 5.3 事件

| 模式 | 行为 |
|------|------|
| emit | 通知，无返回 |
| waterfall | 中间件，必须 `next()` |
| parallel | 并行 await |
| serial | 顺序，有返回 |

和 loop 相关的 `agent/pre-step`、`agent/request`、`llm/stream`、`tools/pre-execute|execute|post-execute` 是 **waterfall**。乱截断会让一轮对话直接停。

Flock 对话更应：**调服务方法**（创建 session、投递 inbox），而不是改 loop 源码。架构表写得很清楚：加 UI / 编辑器集成 → **drive `ctx.agents`，从 `session/event` 渲染**。

---

## 6. Host / Client / Agent 预设（别挂错层）

| 层 | 干什么 | Flock 放哪 |
|----|--------|------------|
| **Host 组合** | 端口、路由、全局 session 服务、设置 | flock-app、flock-runtime、HTTP |
| **Client（浏览器半边）** | `dsh.client`、`exports["./client"]`、插官方设置页/会话节点 | 仅当要嵌进 **官方 SPA** |
| **Agent 预设** | 某一个 Agent 的工具/提示，常要 `isolate` | Nova 的写作 skills，不是「会话列表 API」 |

官方 cookbook：设置页是 **一个包里 Host + `src/client`**，`package.json` 写 `dsh.client`。

Flock 自有三栏 UI：**不要走官方 Client slot**（那是给官方 Web 插件市场用的）。  
flock-web 应成为 **静态资源 + index fallback 的主人**，或完全独立页面只打 `/flock/v1`。

官方 webserver：

- `register({ kind: 'exact'|'prefix', path, handler })`  
- 匹配：先 exact，再最长 prefix，最后 **唯一** fallback  
- **fallback 第二次注册抛错**  
- 路径无尾斜杠  
- handler 可挂住 SSE  
- `registerUpgrade` 做 WebSocket，未匹配的 upgrade 会被关掉  

Flock：`/flock/v1` 用 prefix 独占；不要和官方 `/api` 抢同一 path。

---

## 7. 官方「新行为挂哪」——对照 Flock

摘自 architecture *Where new behavior goes*：

| 你想做的 | 官方机制 | Flock 用法 |
|----------|----------|------------|
| 加模型厂商 | `ctx.llm` 注册 adapter | 用户已有设置即可，B1 不必写 |
| 给模型新能力 | `ctx.tools` 注册 schema | 后期知识检索 tool |
| 某一路会话不同能力 | agent preset + `isolate` | 默认助手 vs Nova |
| 拦截一轮 / 工具 | `agent/*`、`tools/*` waterfall | 谨慎；默认助手可禁危险 tool |
| 给模型塞上下文 | `agent.inject()` | 注入知识片段 |
| **加自己的 UI** | drive `ctx.agents`，渲染 `session/event` | flock-runtime 订 session 事件，转 SSE |
| 持久化新事实 | 扩 `SessionEventMap` | 产品列表仍用自己的 SQLite；DSH log 只保证模型可见事实 |
| 加 HTTP | `ctx.webServer.register` | `/flock/v1` |
| 人打的斜杠命令 | `ctx.commands`（不走模型回合） | `/` 命令以后再做 |

**Session 规则（官方强调）：Model-visible means logged。**  
凡是要进模型请求的内容，必须能从 session log 重建。不要只写在 Flock SQLite 却指望模型「记得」。做法：产品库存 UI 历史；真正送给模型的，经 inbox / inject 进入 DSH log。

一轮对话的官方骨架：

```text
turn/start
  agent/pre-step
  step/start
  user/message（入 log）
  agent/request → llm/stream → assistant/chunk* → assistant/message
  tool/call → tools/* → tool/result
  step/end
turn/end
```

Flock「发送」= 往该 session 的 inbox 塞一条会唤醒 driver 的消息，然后订 `assistant/chunk` 做流式。

---

## 8. Flock 三包怎么用这套机制落地

不要把 Flock 插件写进 `deepseek-harness/packages/`（那是上游 monorepo 规范，含 README Model Experience 门禁，与树外产品无关）。

```text
plugins/flock-app/          # bundle
  package.json              # dsh.bundle.patch
  cordis.patch.yml
  src/index.ts
  lib/                      # 发版只带这个
plugins/flock-runtime/
plugins/flock-web/
```

### flock-app（Host）

- `inject`: `webServer`（必有）  
- `register({ kind:'prefix', path:'/flock/v1', handler })`  
- SQLite、conversations CRUD、SSE 封装  

### flock-runtime（Host）

- `inject`: `sessions`、`agents`（以 pin 版类型为准）  
- `ensureSession` / `deliverUserMessage` / 订阅 `session/event`  
- **禁止** 让 flock-web import 这个包  

### flock-web

两种合法做法（选一，写进 profile）：

**A. 替换官方 SPA（推荐产品默认）**  
bundle patch **按 id 覆盖** `dsh-web-app` 里负责 frontend-static / fallback 的那一行，改为你们的静态目录。必须先：

```sh
dsh --profile web --dump-config
```

找到 frontend / fallback 的 **精确 id 和完整 config**，整行重写。

**B. 官方 SPA 仍在，Flock UI 只是另一套静态 + `/flock`**  
壳打开 `/flock/app` 或你们 register 的路径。fallback 仍归官方。适合开发对照。

发版用 A；开发可 B。

### 装进 profile

开发机：

```sh
dsh plugin --profile flock add ./plugins/flock-app
dsh plugin --profile flock add ./plugins/flock-runtime
dsh plugin --profile flock add ./plugins/flock-web
dsh --profile flock --dump-config
dsh web --profile flock
```

（`web` 子命令与 profile 的准确拼法以 pin 版 CLI 为准；有的入口是 `dsh --profile flock` 由 bundle 的 startup 提供 web。）

安装包：不现场 `plugin add`。把 profile 目录和已构建 bundle **打进 DSH_HOME 模板或资源目录**，壳启动 `--profile flock`。

---

## 9. 团队开发流程（建议写进 onboarding）

1. 安装与你们壳相同的 pin 版 `dsh`。  
2. `dsh --profile web --dump-config > /tmp/web-tree.yml` 存档，作为覆盖官方行的对照。  
3. 用官方 hello-plugin 在 `demo` profile 跑通 add / dump-config / 启动。  
4. 新建 `flock-app`，只注册 `GET /flock/v1/health` → `{"ok":true}`。  
5. 浏览器或 curl 打 `http://127.0.0.1:<port>/flock/v1/health`。  
6. 再接到现有 UI（fetch 同源 `/flock/v1`）。  
7. 最后写 flock-runtime 接 session。  

调试：

- 路由冲突：重复 `(kind,path)` 或两个 fallback → 启动直接抛错，查 dump-config。  
- 插件没加载：缺 `dsh.bundle`，或 TypeScript 没出 `main` 指向的文件。  
- inject 不满足：dump-config 里该行未激活。  

---

## 10. 规范清单（Code Review 用）

- [ ] 包是 bundle：有 `dsh.bundle.patch`，patch 用包名引用  
- [ ] 行有稳定 `id`（如 `flock-app`），方便用户/上层 patch  
- [ ] `inject` 写全，不靠 YAML 顺序  
- [ ] 所有 `register` / `on` 有 disposer  
- [ ] 不占用官方 `/api` 路径  
- [ ] 不修改 loop 源码；产品事实进自己的 SQLite，模型可见事实进 session log  
- [ ] 发版产物含 `lib/` + patch，不依赖用户执行 prepare  
- [ ] pin DSH 版本；升级只允许 flock-runtime 先适配  
- [ ] Host 业务不放进某个 agent preset  
- [ ] waterfall 监听必须理解 `next()`  

---

## 11. 不要做的事

- Fork 官方仓库往 `packages/` 里塞 Flock（贡献指南：上游暂不收外部 PR；in-tree 还有一整套 README 门禁）。  
- 把产品当官方 Client 插件插进「设置页卡片」就当作完成了 Flock UI。  
- 依赖社区网关插件作为运行时。  
- 假设存在稳定 OpenAI 兼容 `POST /v1/chat/completions`（官方没有这一产品承诺）。  
- patch 只改一个 config 键。  

---

## 12. 官方阅读顺序（新人一周）

1. README：`dsh web` 能起来  
2. architecture.md 全文  
3. cordis-primer.md  
4. develop/basic/publish（hello bundle）  
5. `dsh --profile web --dump-config` 通读一遍行 id  
6. subsystems/web-server  
7. subsystems/session + architecture 的 turn flow  
8. cookbook：tool / conversation node / settings card（按需，Flock 自有 UI 可后读 node）  

CLI 层细节：[apps/cli/reference](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/reference/README.md)

---

## 13. 和 Flock 现状怎么接

你们已经：壳启动 DSH + 自有 Web UI。  
手册要求的第一步不是学完所有 cookbook，而是：

1. 把现有 UI 的 API 基址改为「当前 DSH 端口 + `/flock/v1`」；  
2. 做一个最小 **flock-app bundle**（health 即可）；  
3. `dsh plugin --profile flock add` 后 dump-config 能看到该层；  
4. 壳改为 `--profile flock`。  

health 通了，再写会话与 runtime。这就是官方规定的扩展方式： **挂插件，不改内核。**