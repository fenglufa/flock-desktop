# Flock 开发测试指南（方案 A：tauri dev，免重打包）

> 目标：日常迭代**不卸载、不打包、不重装**。前端 vitess 热更新，后端改完用脚本同步 + 重启 DSH。
> 前提：已安装 rustup/cargo、node/pnpm、本仓库 Fock。

## 一次性准备

首次需要：

```bash
cd /Users/flf/Desktop/ProjectCode/flock-desktop
npm install            # 装根依赖（含 @tauri-apps/cli）
cd ui && npm install   # 装前端依赖
```

> Rust target 早已编译过（`src-tauri/target`，约 6.9G），`cargo check` 增量约几十秒。

## 日常开发

### 启动开发版（替代"打包安装的 app"）

```bash
cd /Users/flf/Desktop/ProjectCode/flock-desktop
npm run dev        # = tauri dev：起 vite(1420) + 编译 Rust + 开窗口 + 拉 DSH
```

- 首次启动会从 `resources/runtime/flock-profile` 把 flock profile 复制到
  `~/Library/Application Support/Flock/dsh-home/profiles/flock`（只首次；删除该目录会重新复制）。
- 窗口与安装版基本一致。

### 改前端（`ui/src/**`）

- vite 热更新：**保存即生效**，无需 build、无需重启。

### 改后端（`plugins/flock-app` / `plugins/flock-runtime`）

```bash
cd /Users/flf/Desktop/ProjectCode/flock-desktop
bash scripts/dev-restart-dsh.sh    # 同步插件到 profile + kill 旧 DSH + 提示
```

脚本会提示下一步。因为 tauri dev 的壳只 spawn 一次 DSH（不自动监视重启），**最稳妥是 Ctrl+C 停掉 `npm run dev` 再重新跑**（重走完整启动，加载新后端）。若你不介意保留 vue 界面，也可以在脚本 kill 后手动重启 DSH 进程，但一般直接重启 dev 最省心。

> 后端改动**必须**重启 DSH（或重启 dev）才生效；前端改动不需要。

## 脚本内容（`scripts/dev-restart-dsh.sh`）

- 把 `plugins/flock-app/index.js`、`db.js` → `$DSH_HOME/profiles/flock/node_modules/@flock/dsh-app/`
- 把 `plugins/flock-runtime/index.js` → `.../dsh-runtime/`
- `pkill` 掉所有 `--profile flock` 的 DSH
- 打印下一步提示

DSH_HOME 可用环境变量覆盖；默认 `~/Library/Application Support/Flock/dsh-home`（与壳 `paths.rs` 一致）。

## 常见问题

- **首次 profile 用的是旧后端**：因为 `resources/runtime/flock-profile` 模板里是打包时的旧插件。
  首次 `npm run dev` 创建 profile 后再跑 `scripts/dev-restart-dsh.sh` 同步新后端即可。
- **想彻底干净**：删掉 `~/Library/Application Support/Flock/dsh-home/profiles/flock` 再跑一次 `npm run dev` + 同步脚本。
- **开发版与旧安装版冲突**：安装版已卸载；若日后又装了，先退出安装版再跑 dev，避免抢同一份 profile / 端口。
