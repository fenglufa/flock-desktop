<script setup lang="ts">
import { onMounted } from "vue";
import { useRuntimeStatus, fetchStatus, openLogDir } from "../../runtime";

const runtime = useRuntimeStatus();

onMounted(() => {
  void fetchStatus();
});

const phaseText: Record<string, string> = {
  idle: "空闲",
  starting: "启动中",
  ready: "就绪",
  degraded: "故障（熔断）",
  stopping: "已停止",
};

const phaseColor: Record<string, string> = {
  idle: "var(--dim)",
  starting: "var(--amber)",
  ready: "var(--green)",
  degraded: "var(--rose)",
  stopping: "var(--dim)",
};

function fmt(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  return String(v);
}

async function refresh() {
  await fetchStatus();
}
</script>

<template>
  <div class="runtime-settings">
    <div class="rs-head">
      <h3>运行时</h3>
      <p class="rs-sub">Flock 桌面壳与 DeepSeek Harness（DSH）后端运行状态。</p>
    </div>

    <section class="rs-group">
      <div class="rs-row">
        <div class="rs-info">
          <div class="rs-title">运行状态</div>
          <div class="rs-desc">DSH 后端生命周期状态</div>
        </div>
        <div class="rs-value" :style="{ color: phaseColor[runtime.phase] ?? 'var(--text)' }">
          {{ phaseText[runtime.phase] ?? runtime.phase }}
        </div>
      </div>

      <div class="rs-row">
        <div class="rs-info">
          <div class="rs-title">端口</div>
          <div class="rs-desc">DSH webserver 监听端口（127.0.0.1）</div>
        </div>
        <div class="rs-value mono">{{ fmt(runtime.dshPort) }}</div>
      </div>

      <div class="rs-row">
        <div class="rs-info">
          <div class="rs-title">基址</div>
          <div class="rs-desc">本站 API 基地址</div>
        </div>
        <div class="rs-value mono small">{{ fmt(runtime.dshBaseUrl) }}</div>
      </div>

      <div class="rs-row">
        <div class="rs-info">
          <div class="rs-title">DSH 版本</div>
          <div class="rs-desc">@deepseek-ai/dsh 版本</div>
        </div>
        <div class="rs-value mono">{{ fmt(runtime.dshVersion) }}</div>
      </div>

      <div class="rs-row">
        <div class="rs-info">
          <div class="rs-title">进程 PID</div>
          <div class="rs-desc">DSH 子进程</div>
        </div>
        <div class="rs-value mono">{{ fmt(runtime.pid) }}</div>
      </div>

      <div v-if="runtime.lastError" class="rs-row">
        <div class="rs-info">
          <div class="rs-title">最近错误</div>
          <div class="rs-desc">最近一次启动/运行错误</div>
        </div>
        <div class="rs-value small err">{{ runtime.lastError }}</div>
      </div>
    </section>

    <section class="rs-actions">
      <button type="button" class="rs-btn" @click="refresh">刷新状态</button>
      <button type="button" class="rs-btn" @click="openLogDir">打开日志目录</button>
    </section>
  </div>
</template>

<style scoped>
.runtime-settings {
  padding: 22px 26px;
  overflow: auto;
  height: 100%;
}
.rs-head {
  margin-bottom: 18px;
}
.rs-head h3 {
  font-size: 17px;
  font-weight: 700;
  margin: 0 0 4px;
}
.rs-sub {
  font-size: 12.5px;
  color: var(--muted);
  margin: 0;
}
.rs-group {
  display: flex;
  flex-direction: column;
}
.rs-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 4px;
  border-bottom: 1px solid var(--border);
}
.rs-row:last-child {
  border-bottom: none;
}
.rs-info {
  flex: 1;
  min-width: 0;
}
.rs-title {
  font-size: 13.5px;
  font-weight: 600;
}
.rs-desc {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 2px;
}
.rs-value {
  font-size: 13px;
  font-weight: 600;
  text-align: right;
  max-width: 50%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rs-value.mono {
  font-family: var(--font);
  font-variant-numeric: tabular-nums;
}
.rs-value.small {
  font-size: 12px;
  font-weight: 400;
  color: var(--muted);
  white-space: normal;
  overflow: visible;
  text-align: right;
}
.rs-value.err {
  color: var(--rose);
  white-space: normal;
  overflow: visible;
}
.rs-actions {
  display: flex;
  gap: 10px;
  margin-top: 24px;
}
.rs-btn {
  background: var(--ctrl-bg);
  border: 1px solid var(--ctrl-border);
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  padding: 8px 14px;
  border-radius: 5px;
  cursor: pointer;
}
.rs-btn:hover {
  background: var(--ctrl-border-2);
}
</style>
