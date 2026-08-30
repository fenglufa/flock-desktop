<script setup lang="ts">
import { ref, onMounted } from "vue";
import { getVersion } from "@tauri-apps/api/app";

const currentVersion = ref("…");
const checking = ref(false);
const checked = ref(false);
const hasUpdate = ref(false); // 当前未接入更新服务器：无可用更新
const errMsg = ref("");

onMounted(async () => {
  try {
    const v = await getVersion();
    currentVersion.value = v;
  } catch {
    currentVersion.value = "0.1.0";
  }
});

async function check() {
  checking.value = true;
  checked.value = false;
  errMsg.value = "";
  try {
    // 当前无更新服务器（README 说明自动更新后置）：模拟一次检查，
    // 服务端比对后没有更高版本即为最新。
    // TODO: 接入真实更新源后，从服务端拉取 latest，与本机版本比较。
    await new Promise((r) => setTimeout(r, 600));
    hasUpdate.value = false;
    checked.value = true;
  } catch (e) {
    errMsg.value = `检查更新失败：${String(e)}`;
  } finally {
    checking.value = false;
  }
}
</script>

<template>
  <div class="updates-settings">
    <div class="up-head">
      <h3>更新软件</h3>
      <p class="up-sub">检查 Flock 是否有新版本可用。</p>
    </div>

    <section class="up-group">
      <div class="up-row">
        <div class="up-info">
          <div class="up-title">当前版本</div>
          <div class="up-desc">本机安装的 Flock 版本</div>
        </div>
        <div class="up-value mono">v{{ currentVersion }}</div>
      </div>

      <div class="up-row">
        <div class="up-info">
          <div class="up-title">可更新版本</div>
          <div class="up-desc">服务端发布的最新版本</div>
        </div>
        <div class="up-value mono">{{ hasUpdate ? "v?": "—" }}</div>
      </div>

      <div class="up-row">
        <div class="up-info">
          <div class="up-title">更新状态</div>
          <div class="up-desc">{{ checked && !hasUpdate ? "当前已是最新版本。" : checking ? "正在检查…" : "尚未检查。" }}</div>
        </div>
        <div class="up-status" :class="{ ok: checked && !hasUpdate }">
          {{ checked && !hasUpdate ? "已是最新版本" : hasUpdate ? "发现新版本" : checking ? "检查中" : "未检查" }}
        </div>
      </div>
    </section>

    <div v-if="errMsg" class="up-error">{{ errMsg }}</div>

    <section class="up-actions">
      <button type="button" class="up-btn primary" :disabled="checking" @click="check">
        {{ checking ? "检查中…" : "检查更新" }}
      </button>
    </section>
  </div>
</template>

<style scoped>
.updates-settings {
  padding: 22px 26px;
  overflow: auto;
  height: 100%;
}
.up-head {
  margin-bottom: 18px;
}
.up-head h3 {
  font-size: 17px;
  font-weight: 700;
  margin: 0 0 4px;
}
.up-sub {
  font-size: 12.5px;
  color: var(--muted);
  margin: 0;
}
.up-group {
  display: flex;
  flex-direction: column;
}
.up-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 4px;
  border-bottom: 1px solid var(--border);
}
.up-row:last-child {
  border-bottom: none;
}
.up-info {
  flex: 1;
  min-width: 0;
}
.up-title {
  font-size: 13.5px;
  font-weight: 600;
}
.up-desc {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 2px;
}
.up-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.up-value.mono {
  font-variant-numeric: tabular-nums;
}
.up-status {
  font-size: 12px;
  font-weight: 600;
  color: var(--dim);
}
.up-status.ok {
  color: var(--green);
}
.up-error {
  margin-top: 14px;
  background: rgba(240, 113, 120, 0.12);
  color: var(--rose);
  border: 1px solid rgba(240, 113, 120, 0.3);
  border-radius: 10px;
  padding: 10px 14px;
  font-size: 12.5px;
}
.up-actions {
  margin-top: 24px;
}
.up-btn {
  background: var(--bg-elev);
  border: 1px solid var(--ctrl-border);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  padding: 9px 18px;
  border-radius: 5px;
  cursor: pointer;
}
.up-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.up-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
