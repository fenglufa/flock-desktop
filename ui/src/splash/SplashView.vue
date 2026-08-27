<script setup lang="ts">
import { ref, computed } from "vue";
import { useRuntimeStatus, setApiKey, startDsh, retryStart, quitApp } from "../runtime";

const runtime = useRuntimeStatus();
const inputKey = ref("");
const saving = ref(false);
const detail = ref("");

const statusText = computed(() => {
  switch (runtime.phase) {
    case "ready":
      return "运行时就绪，正在打开…";
    case "degraded":
      return "多次启动失败，已暂停自动重试";
    case "stopping":
      return "运行时已停止";
    case "idle":
      return runtime.needsKeySetup ? "需要 API Key" : "正在启动运行时…";
    default:
      return "正在启动运行时…";
  }
});

const subDetail = computed(
  () => runtime.lastError || (runtime.phase === "starting" ? "正在启动 DSH 后端。" : "") || detail.value,
);

const showWizard = computed(() => runtime.needsKeySetup && runtime.phase !== "ready");
const showActions = computed(() => runtime.phase === "degraded");

async function onSave() {
  const k = inputKey.value.trim();
  if (!k || saving.value) return;
  saving.value = true;
  detail.value = "";
  try {
    await setApiKey(k);
  } catch (e) {
    detail.value = `保存失败：${String(e)}`;
  } finally {
    saving.value = false;
  }
  inputKey.value = "";
}

async function onSkip() {
  detail.value = "可稍后在设置中配置 API Key。";
  try {
    await startDsh();
  } catch (e) {
    detail.value = `启动失败：${String(e)}`;
  }
}
</script>

<template>
  <main class="splash">
    <div class="mark" aria-hidden="true">
      <span class="dot dot-a"></span>
      <span class="dot dot-b"></span>
      <span class="dot dot-c"></span>
    </div>
    <h1>Flock</h1>
    <p class="status">{{ statusText }}</p>
    <p class="detail">{{ subDetail }}</p>

    <form v-if="showWizard" class="key-wizard" @submit.prevent="onSave">
      <label for="api-key">DeepSeek API Key</label>
      <input id="api-key" v-model="inputKey" type="password" autocomplete="off" placeholder="sk-…" />
      <p class="hint">Key 仅保存在本机钥匙串，不会上传。</p>
      <div class="wizard-actions">
        <button type="submit" class="btn btn-primary" :disabled="saving">
          {{ saving ? "保存中…" : "保存并启动" }}
        </button>
        <button type="button" class="btn" @click="onSkip">稍后设置</button>
      </div>
    </form>

    <div v-if="showActions" class="actions">
      <button class="btn btn-primary" @click="retryStart">重试</button>
      <button class="btn" @click="quitApp">退出</button>
    </div>
  </main>
</template>

<style scoped>
.splash {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 32px;
  background: radial-gradient(1200px 700px at 50% -10%, #1b2750 0%, #0a0e1a 55%);
  color: #e8ecf7;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.mark { position: relative; width: 88px; height: 88px; margin-bottom: 20px; }
.dot { position: absolute; background: #fff; border-radius: 50%; }
.dot-a { width: 40px; height: 40px; left: 24px; top: 6px; }
.dot-b { width: 26px; height: 26px; left: 8px; bottom: 12px; }
.dot-c { width: 26px; height: 26px; right: 8px; bottom: 12px; }
h1 { font-size: 28px; font-weight: 700; margin-bottom: 12px; }
.status { font-size: 15px; font-weight: 500; min-height: 22px; }
.detail {
  margin-top: 8px; font-size: 12.5px; color: #98a2c3; line-height: 1.5;
  white-space: pre-wrap; word-break: break-word; max-width: 360px; min-height: 36px;
}
.key-wizard { margin-top: 16px; text-align: left; width: 300px; }
.key-wizard label { display: block; font-size: 12.5px; color: #98a2c3; margin-bottom: 6px; }
.key-wizard input {
  width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid #2c3a5c;
  background: #1a2338; color: #e8ecf7; font-size: 13px; outline: none;
}
.hint { margin: 6px 0 12px; font-size: 11.5px; color: #98a2c3; }
.wizard-actions { display: flex; gap: 10px; }
.wizard-actions .btn { flex: 1; }
.actions { margin-top: 20px; display: flex; gap: 10px; }
.btn {
  padding: 9px 16px; border-radius: 8px; border: 1px solid transparent;
  background: #1a2338; color: #e8ecf7; font-size: 13px; font-weight: 600; cursor: pointer;
}
.btn:disabled { opacity: 0.6; cursor: default; }
.btn-primary { background: linear-gradient(180deg, #4d6bfe, #2b3a8f); }
</style>
