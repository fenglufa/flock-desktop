<script setup lang="ts">
import { ref, onMounted } from "vue";
import {
  fetchSettingsModels,
  saveApiKey,
  type ModelProviderInfo,
} from "../api";

const loading = ref(true);
const error = ref("");
const providers = ref<ModelProviderInfo[]>([]);

/** 正在填 key 的 provider（展开其输入行）。 */
const editingRef = ref<string | null>(null);
/** 各 ref 的输入缓冲。 */
const keyInputs = ref<Record<string, string>>({});
const saving = ref(false);

async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    const r = await fetchSettingsModels();
    if (r.ok) providers.value = r.providers;
  } catch (e) {
    error.value = `读取模型设置失败：${String(e)}`;
  } finally {
    loading.value = false;
  }
}

onMounted(() => void refresh());

function startEdit(p: ModelProviderInfo) {
  error.value = "";
  editingRef.value = editingRef.value === p.apiKeyRef ? null : p.apiKeyRef;
  keyInputs.value[p.apiKeyRef ?? ""] = "";
}

async function confirmSave(p: ModelProviderInfo) {
  const value = (keyInputs.value[p.apiKeyRef ?? ""] ?? "").trim();
  if (!p.apiKeyRef || !value) return;
  saving.value = true;
  error.value = "";
  try {
    const r = await saveApiKey(p.apiKeyRef, value);
    void r;
    editingRef.value = null;
    // 刷新以更新状态点
    await refresh();
  } catch (e) {
    error.value = `保存 ${p.displayName} API Key 失败：${String(e)}`;
  } finally {
    saving.value = false;
  }
}

/** provider 显示名：DeepSeek 保留官方名，其余来自目录。 */
function shortName(p: ModelProviderInfo): string {
  if (p.provider === "deepseek-official") return "DeepSeek（官方）";
  return p.displayName ?? p.provider;
}
</script>

<template>
  <div class="models-settings">
    <div class="ms-head">
      <h3>模型</h3>
      <p class="ms-sub">配置各个 Provider 的 API Key（Key 不会回显）。</p>
    </div>

    <div v-if="error" class="ms-error">{{ error }}</div>
    <div v-if="loading" class="hint">正在读取模型设置…</div>

    <div v-else class="ms-list">
      <div v-for="p in providers" :key="p.provider" class="ms-card">
        <div class="ms-row">
          <div class="ms-info">
            <div class="ms-name">{{ shortName(p) }}</div>
            <div class="ms-meta">
              <span v-if="p.baseURL" class="ms-url" :title="p.baseURL">{{ p.baseURL }}</span>
              <span v-else class="ms-url">—</span>
            </div>
          </div>
          <div class="ms-actions">
            <span class="ms-status" :class="{ ok: p.apiKeyConfigured }">
              {{ p.apiKeyConfigured ? "已配置" : "未配置" }}
            </span>
            <button
              v-if="p.apiKeyRef"
              type="button"
              class="ms-btn"
              @click="startEdit(p)"
            >
              {{ p.apiKeyConfigured ? "更新" : "设置 Key" }}
            </button>
          </div>
        </div>

        <!-- 展开的 Key 输入行 -->
        <div v-if="editingRef === p.apiKeyRef" class="ms-edit">
          <div class="ms-edit-row">
            <input
              v-model="keyInputs[p.apiKeyRef ?? '']"
              type="password"
              placeholder="粘贴 API Key…"
              spellcheck="false"
              class="ms-input"
              @keydown.enter.prevent="confirmSave(p)"
            />
            <button
              type="button"
              class="ms-btn primary"
              :disabled="saving"
              @click="confirmSave(p)"
            >
              保存
            </button>
            <button type="button" class="ms-btn" @click="editingRef = null">取消</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.models-settings {
  padding: 22px 26px;
  overflow: auto;
  height: 100%;
}
.ms-head {
  margin-bottom: 18px;
}
.ms-head h3 {
  font-size: 17px;
  font-weight: 700;
  margin: 0 0 4px;
}
.ms-sub {
  font-size: 12.5px;
  color: var(--muted);
  margin: 0;
}
.ms-error {
  background: rgba(240, 113, 120, 0.12);
  color: var(--rose);
  border: 1px solid rgba(240, 113, 120, 0.3);
  border-radius: 10px;
  padding: 10px 14px;
  font-size: 12.5px;
  margin-bottom: 16px;
}
.ms-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ms-card {
  background: var(--bg-list);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
}
.ms-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 16px;
}
.ms-info {
  flex: 1;
  min-width: 0;
}
.ms-name {
  font-size: 14px;
  font-weight: 600;
}
.ms-url {
  font-size: 11.5px;
  color: var(--dim);
  margin-top: 2px;
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 420px;
}
.ms-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
.ms-status {
  font-size: 11.5px;
  color: var(--amber);
  background: rgba(245, 185, 66, 0.12);
  padding: 3px 8px;
  border-radius: 4px;
}
.ms-status.ok {
  color: var(--green);
  background: rgba(61, 214, 140, 0.12);
}
.ms-btn {
  background: var(--ctrl-bg);
  border: 1px solid var(--ctrl-border);
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  padding: 6px 12px;
  border-radius: 5px;
  cursor: pointer;
}
.ms-btn:hover {
  background: var(--ctrl-border-2);
}
.ms-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.ms-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.ms-edit {
  border-top: 1px solid var(--border);
  padding: 12px 16px;
  background: var(--bg-list);
}
.ms-edit-row {
  display: flex;
  gap: 10px;
}
.ms-input {
  flex: 1;
  background: var(--ctrl-bg);
  border: 1px solid var(--ctrl-border);
  border-radius: 5px;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  padding: 8px 10px;
  outline: none;
}
.ms-input:focus {
  border-color: var(--accent);
}
.hint {
  color: var(--muted);
  font-size: 13px;
  padding: 24px;
}
</style>
