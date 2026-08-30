<script setup lang="ts">
import { ref, onMounted } from "vue";
import {
  fetchSettingsAgentPresets,
  duplicatePreset,
  deletePreset,
  saveDefaultAgentPreset,
  type AgentPresetRosterItem,
} from "../api";

const loading = ref(true);
const error = ref("");
const presets = ref<AgentPresetRosterItem[]>([]);
const defaultId = ref("");

/** 复制对话框状态。 */
const dup = ref<{ from: AgentPresetRosterItem | null; to: string; name: string }>({
  from: null,
  to: "",
  name: "",
});
const busy = ref(false);

async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    const r = await fetchSettingsAgentPresets();
    if (r.ok && r.available) presets.value = r.presets;
    else error.value = "Agent 预设服务不可用";
  } catch (e) {
    error.value = `读取 Agent 预设失败：${String(e)}`;
  } finally {
    loading.value = false;
  }
}

onMounted(() => void refresh());

function openDup(p: AgentPresetRosterItem) {
  error.value = "";
  dup.value = { from: p, to: `${p.id}-copy`, name: `${p.name} 副本` };
}
async function confirmDup() {
  if (!dup.value.from) return;
  const to = dup.value.to.trim();
  if (!to) return;
  busy.value = true;
  error.value = "";
  try {
    await duplicatePreset(dup.value.from.id, to, dup.value.name.trim());
    dup.value.from = null;
    await refresh();
  } catch (e) {
    error.value = `复制失败：${String(e)}`;
  } finally {
    busy.value = false;
  }
}
async function confirmDelete(p: AgentPresetRosterItem) {
  if (p.trust !== "user") return;
  if (!confirm(`删除预设「${p.name}」？该操作不可撤销。`)) return;
  busy.value = true;
  error.value = "";
  try {
    await deletePreset(p.id);
    if (defaultId.value === p.id) defaultId.value = "";
    await refresh();
  } catch (e) {
    error.value = `删除失败：${String(e)}`;
  } finally {
    busy.value = false;
  }
}
async function setDefault(p: AgentPresetRosterItem) {
  if (p.trust === "system") return;
  busy.value = true;
  error.value = "";
  try {
    await saveDefaultAgentPreset(p.id);
    defaultId.value = p.id;
  } catch (e) {
    error.value = `设为默认失败：${String(e)}`;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="ap-settings">
    <div class="ap-head">
      <h3>Agent 预设</h3>
      <p class="ap-sub">管理可用预设；系统预设随部署提供，本地可复制与删除。</p>
    </div>

    <div v-if="error" class="ap-error">{{ error }}</div>
    <div v-if="loading" class="hint">正在读取预设…</div>

    <div v-else class="ap-list">
      <div v-for="p in presets" :key="p.id" class="ap-card">
        <div class="ap-row">
          <div class="ap-info">
            <div class="ap-name">
              {{ p.name }}
              <span class="ap-tag" :class="{ sys: p.trust === 'system' }">
                {{ p.trust === "system" ? "系统" : "自定义" }}
              </span>
              <span v-if="p.id === defaultId" class="ap-tag def">默认</span>
            </div>
            <div v-if="p.description" class="ap-desc">{{ p.description }}</div>
          </div>
          <div class="ap-actions">
            <button type="button" class="ap-btn" @click="openDup(p)">复制</button>
            <button
              v-if="p.trust === 'user'"
              type="button"
              class="ap-btn danger"
              @click="confirmDelete(p)"
            >
              删除
            </button>
            <button
              v-if="p.trust === 'user'"
              type="button"
              class="ap-btn"
              :disabled="p.id === defaultId"
              @click="setDefault(p)"
            >
              设为默认
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 复制对话框 -->
    <div v-if="dup.from" class="ap-modal">
      <div class="ap-modal-box">
        <h3>复制预设</h3>
        <p class="ap-modal-sub">基于「{{ dup.from.name }}」创建新预设。</p>
        <label>新 ID（目录名，需唯一）</label>
        <input v-model="dup.to" class="ap-input" spellcheck="false" />
        <label>显示名</label>
        <input v-model="dup.name" class="ap-input" />
        <div class="ap-modal-actions">
          <button type="button" class="ap-btn" :disabled="busy" @click="confirmDup">创建</button>
          <button type="button" class="ap-btn" @click="dup.from = null">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ap-settings {
  padding: 22px 26px;
  overflow: auto;
  height: 100%;
}
.ap-head {
  margin-bottom: 18px;
}
.ap-head h3 {
  font-size: 17px;
  font-weight: 700;
  margin: 0 0 4px;
}
.ap-sub {
  font-size: 12.5px;
  color: var(--muted);
  margin: 0;
}
.ap-error {
  background: rgba(240, 113, 120, 0.12);
  color: var(--rose);
  border: 1px solid rgba(240, 113, 120, 0.3);
  border-radius: 10px;
  padding: 10px 14px;
  font-size: 12.5px;
  margin-bottom: 16px;
}
.ap-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ap-card {
  background: var(--bg-list);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px 16px;
}
.ap-row {
  display: flex;
  align-items: center;
  gap: 16px;
}
.ap-info {
  flex: 1;
  min-width: 0;
}
.ap-name {
  font-size: 14px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}
.ap-tag {
  font-size: 10.5px;
  color: var(--muted);
  background: var(--ctrl-bg);
  border: 1px solid var(--ctrl-border);
  padding: 2px 7px;
  border-radius: 4px;
  font-weight: 500;
}
.ap-tag.sys {
  color: var(--accent);
}
.ap-tag.def {
  color: var(--green);
}
.ap-desc {
  font-size: 12px;
  color: var(--muted);
  margin-top: 4px;
  line-height: 1.5;
}
.ap-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.ap-btn {
  background: var(--ctrl-bg);
  border: 1px solid var(--ctrl-border);
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  padding: 6px 12px;
  border-radius: 5px;
  cursor: pointer;
}
.ap-btn:hover {
  background: var(--ctrl-border-2);
}
.ap-btn.danger:hover {
  border-color: var(--rose);
  color: var(--rose);
}
.ap-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.ap-modal {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: grid;
  place-items: center;
  z-index: 80;
}
.ap-modal-box {
  width: 380px;
  background: #161a22;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 20px;
  color: var(--text);
}
.ap-modal-box h3 {
  font-size: 16px;
  margin: 0 0 4px;
}
.ap-modal-sub {
  font-size: 12.5px;
  color: var(--muted);
  margin: 0 0 14px;
  line-height: 1.6;
}
.ap-modal-box label {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin: 10px 0 4px;
}
.ap-input {
  width: 100%;
  background: var(--ctrl-bg);
  border: 1px solid var(--ctrl-border);
  border-radius: 5px;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  padding: 8px 10px;
  outline: none;
}
.ap-input:focus {
  border-color: var(--accent);
}
.ap-modal-actions {
  display: flex;
  gap: 10px;
  margin-top: 18px;
}
.hint {
  color: var(--muted);
  font-size: 13px;
  padding: 24px;
}
</style>
