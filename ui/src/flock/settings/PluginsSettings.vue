<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { fetchSettingsPlugins, type PluginEntryInfo } from "../api";

const tab = ref<"inventory" | "config">("inventory");
const loading = ref(true);
const error = ref("");
const entries = ref<PluginEntryInfo[]>([]);
const search = ref("");

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return entries.value;
  return entries.value.filter(
    (e) => e.moduleName.toLowerCase().includes(q) || e.entryId.toLowerCase().includes(q),
  );
});

onMounted(async () => {
  loading.value = true;
  try {
    const r = await fetchSettingsPlugins();
    if (r.ok && r.available) entries.value = r.entries;
    else error.value = "插件清单服务不可用";
  } catch (e) {
    error.value = `读取插件清单失败：${String(e)}`;
  } finally {
    loading.value = false;
  }
});

function phaseLabel(p?: string | null): string {
  if (!p) return "—";
  const map: Record<string, string> = { active: "运行中", paused: "暂停", pending: "待定" };
  return map[p] ?? p;
}
</script>

<template>
  <div class="plugins-settings">
    <div class="ps-head">
      <h3>插件</h3>
      <div class="ps-tabs">
        <button
          type="button"
          class="ps-tab"
          :class="{ on: tab === 'inventory' }"
          @click="tab = 'inventory'"
        >
          插件清单
        </button>
        <button
          type="button"
          class="ps-tab"
          :class="{ on: tab === 'config' }"
          @click="tab = 'config'"
        >
          插件配置
        </button>
      </div>
    </div>

    <div v-if="error" class="ps-error">{{ error }}</div>
    <div v-if="loading" class="hint">正在读取插件清单…</div>

    <template v-if="!loading && tab === 'inventory'">
      <input v-model="search" class="ps-search" placeholder="搜索插件…" />
      <div class="ps-list">
        <div v-for="e in filtered" :key="e.entryId" class="ps-item">
          <span class="ps-dot" :class="{ on: e.enabled }"></span>
          <span class="ps-name" :title="e.entryId">{{ e.moduleName }}</span>
          <span class="ps-phase">{{ phaseLabel(e.fiberPhase) }}</span>
        </div>
        <div v-if="!filtered.length" class="ps-empty">无匹配插件</div>
      </div>
    </template>

    <template v-if="tab === 'config'">
      <div class="ps-config-empty">
        <p>插件配置面向有能力表单的 host 插件（如 bash、agent-loop、web-search-deepseek）。</p>
        <p>当前 Flock 组合中暂无带配置的表单，留待后续接入。</p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.plugins-settings {
  padding: 22px 26px;
  overflow: auto;
  height: 100%;
}
.ps-head {
  margin-bottom: 16px;
}
.ps-head h3 {
  font-size: 17px;
  font-weight: 700;
  margin: 0 0 10px;
}
.ps-tabs {
  display: inline-flex;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 3px;
  background: var(--ctrl-bg);
}
.ps-tab {
  border: 0;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 12.5px;
  padding: 6px 14px;
  border-radius: 4px;
  cursor: pointer;
}
.ps-tab.on {
  background: var(--accent);
  color: #fff;
}
.ps-error {
  background: rgba(240, 113, 120, 0.12);
  color: var(--rose);
  border: 1px solid rgba(240, 113, 120, 0.3);
  border-radius: 10px;
  padding: 10px 14px;
  font-size: 12.5px;
  margin-bottom: 16px;
}
.ps-search {
  width: 100%;
  background: var(--ctrl-bg);
  border: 1px solid var(--ctrl-border);
  border-radius: 5px;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  padding: 8px 10px;
  outline: none;
  margin-bottom: 14px;
}
.ps-search:focus {
  border-color: var(--accent);
}
.ps-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ps-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border: 1px solid var(--ctrl-border-2);
  border-radius: 7px;
  background: var(--ctrl-bg);
}
.ps-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--dim);
  flex-shrink: 0;
}
.ps-dot.on {
  background: var(--green);
}
.ps-name {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: var(--font);
}
.ps-phase {
  font-size: 11px;
  color: var(--muted);
  flex-shrink: 0;
}
.ps-empty,
.hint {
  color: var(--muted);
  font-size: 13px;
  padding: 16px;
}
.ps-config-empty {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
  padding: 8px 2px;
}
</style>
