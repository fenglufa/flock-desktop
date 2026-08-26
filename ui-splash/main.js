(function () {
  "use strict";

  const tauri = window.__TAURI__;
  const statusEl = document.getElementById("status");
  const detailEl = document.getElementById("detail");
  const actionsEl = document.getElementById("actions");
  const keyWizard = document.getElementById("key-wizard");
  const keyInput = document.getElementById("api-key");

  function setStatus(text) {
    statusEl.textContent = text;
  }
  function setDetail(text) {
    detailEl.textContent = text || "";
  }
  function showActions(visible) {
    actionsEl.hidden = !visible;
  }
  function showKeyWizard(visible) {
    keyWizard.hidden = !visible;
  }
  function navigate(url) {
    if (url) {
      window.location.replace(url);
    }
  }

  async function invoke(name, args) {
    if (tauri && tauri.core && typeof tauri.core.invoke === "function") {
      try {
        return await tauri.core.invoke(name, args);
      } catch (err) {
        console.error("invoke failed:", name, err);
        return null;
      }
    }
    return null;
  }

  function isReadyish(payload) {
    return payload && (payload.phase === "ready" || !!payload.dshBaseUrl);
  }

  function handle(payload) {
    if (!payload) return;
    const phase = payload.phase;

    switch (phase) {
      case "ready":
        setStatus("运行时就绪，正在打开…");
        setDetail("");
        showActions(false);
        showKeyWizard(false);
        if (payload.dshBaseUrl) navigate(payload.dshBaseUrl);
        break;
      case "starting":
        setStatus("正在启动运行时…");
        setDetail(payload.lastError || "正在启动 DSH 后端。");
        showActions(false);
        showKeyWizard(false);
        break;
      case "degraded":
        setStatus("多次启动失败，已暂停自动重试");
        setDetail(payload.lastError || "请查看日志后重试。");
        showActions(true);
        showKeyWizard(false);
        break;
      case "stopped":
      case "stopping":
        setStatus("运行时已停止");
        setDetail(payload.lastError || "正在退出…");
        showActions(false);
        showKeyWizard(false);
        break;
      case "idle":
        // 仅在确实没有 key（真需要引导）时弹出向导；有 key（如 dsh web 里配过）
        // 的短暂 idle 不应闪现向导。
        if (payload.needsKeySetup) {
          showKeyWizard(true);
          setStatus("需要 API Key");
          setDetail("请输入你的 DeepSeek API Key 以启动运行时。");
        } else {
          showKeyWizard(false);
          setStatus("正在启动运行时…");
          setDetail("");
        }
        break;
      default:
        break;
    }
  }

  // 事件负载有两种形态：新事件用 `{ phase, lastError }`，
  // 兼容旧 race 守卫里的 ready 事件。两者都处理。
  async function init() {
    document.getElementById("retry").addEventListener("click", function () {
      setStatus("正在启动运行时…");
      setDetail("");
      showActions(false);
      invoke("retry_start");
    });
    document.getElementById("quit").addEventListener("click", function () {
      invoke("quit_app");
    });
    keyWizard.addEventListener("submit", async function (e) {
      e.preventDefault();
      const key = keyInput.value.trim();
      if (!key) return;
      setStatus("正在保存并启动…");
      setDetail("");
      const ok = await invoke("set_api_key", { key });
      if (ok === null) {
        setDetail("保存失败，请重试。");
      }
      // 成功则 supervisor 会发出 starting/ready 事件。
    });
    // 「稍后设置」：不填 key，直接启动 dsh（dsh web 会提供它自己的 key 引导）。
    document.getElementById("skip-key").addEventListener("click", function () {
      setStatus("正在启动运行时…");
      setDetail("可稍后在设置中配置 API Key。");
      showKeyWizard(false);
      invoke("start_dsh");
    });

    if (tauri && tauri.event && typeof tauri.event.listen === "function") {
      try {
        await tauri.event.listen("runtime://status", function (event) {
          handle(event.payload);
        });
        await tauri.event.listen("runtime://ready", function (event) {
          const p = event.payload || {};
          setStatus("运行时就绪，正在打开…");
          if (p && p.url) navigate(p.url);
        });
        await tauri.event.listen("runtime://error", function (event) {
          const p = event.payload || {};
          handle({ phase: p.phase || "degraded", lastError: p.message });
        });
      } catch (err) {
        console.error("tauri event listen failed", err);
      }
    }

    // Race guard：后端可能已在监听器挂上之前 Ready。
    const status = await invoke("runtime_status");
    if (status) {
      handle(status);
    }
  }

  init();
})();
