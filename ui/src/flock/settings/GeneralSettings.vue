<script setup lang="ts">
import { ref, onMounted } from "vue";
import { getThemePref, setThemePref, type ThemePref } from "../../theme";
import {
  fetchSettingsGeneral,
  saveDefaultPermission,
  saveDefaultAgentPreset,
  fetchSettingsDocument,
  type SettingsGeneral,
} from "../api";

const emit = defineEmits<{
  (e: "open-document", path: string): void;
}>();

const loading = ref(true);
const error = ref("");
const saving = ref(false);

const general = ref<SettingsGeneral>({
  permission: { available: false, options: [], value: undefined },
  agentPresets: { available: false, options: [], value: undefined },
  theme: { available: false },
});

const permissionValue = ref<string>("");
const agentPresetValue = ref<string>("");
const themeValue = ref<ThemePref>(getThemePref());

function onThemeChange() {
  setThemePref(themeValue.value);
}

let loaded = false;

/** 权限预设显示名（kebab-case → Title Case）。 */
function presetLabel(name: string): string {
  if (!name) return name;
  return name
    .replace(/[-_]([a-z])/g, (_m, c: string) => " " + c.toUpperCase())
    .replace(/[a-z]/, (c) => c.toUpperCase());
}

async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    const r = await fetchSettingsGeneral();
    if (r.ok) {
      general.value = r.general;
      permissionValue.value = r.general.permission.value ?? "";
      agentPresetValue.value = r.general.agentPresets.value ?? "";
    }
    loaded = true;
  } catch (e) {
    error.value = `读取设置失败：${String(e)}`;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void refresh();
});

async function savePermission() {
  if (!permissionValue.value) return;
  saving.value = true;
  error.value = "";
  try {
    const r = await saveDefaultPermission(permissionValue.value);
    void r;
  } catch (e) {
    error.value = `保存权限默认失败：${String(e)}`;
  } finally {
    saving.value = false;
  }
}

async function saveAgentPreset() {
  if (!agentPresetValue.value) return;
  saving.value = true;
  error.value = "";
  try {
    const r = await saveDefaultAgentPreset(agentPresetValue.value);
    void r;
  } catch (e) {
    error.value = `保存 Agent 预设失败：${String(e)}`;
  } finally {
    saving.value = false;
  }
}

async function openDocument() {
  error.value = "";
  try {
    const r = await fetchSettingsDocument();
    if (r.ok && r.path) {
      emit("open-document", r.path);
    } else {
      error.value = "当前未启用配置文件（无 settings 文档）。";
    }
  } catch (e) {
    error.value = `打开配置文件失败：${String(e)}`;
  }
}
</script>

<template>
  <div class="general-settings" v-if="loading && !loaded">
    <div class="hint">正在读取设置…</div>
  </div>
  <div class="general-settings" v-else>
    <div class="gs-head">
      <h3>通用设置</h3>
      <p class="gs-sub">新会话的默认策略；不影响已开始的会话。</p>
    </div>

    <div v-if="error" class="gs-error">{{ error }}</div>

    <section class="gs-group">
      <div class="gs-row">
        <div class="gs-info">
          <div class="gs-title">默认权限预设</div>
          <div class="gs-desc">选择后仅对之后新建的会话生效。</div>
        </div>
        <div class="gs-control">
          <select
            v-model="permissionValue"
            :disabled="!general.permission.available"
            @change="savePermission"
          >
            <option v-if="!permissionValue" value="">（未设置）</option>
            <option v-for="o in general.permission.options" :key="o" :value="o">
              {{ presetLabel(o) }}
            </option>
          </select>
          <span v-if="!general.permission.available" class="gs-badge">不可用</span>
        </div>
      </div>

      <div class="gs-row">
        <div class="gs-info">
          <div class="gs-title">默认 Agent 预设</div>
          <div class="gs-desc">新会话默认使用的 agent preset。</div>
        </div>
        <div class="gs-control">
          <select
            v-model="agentPresetValue"
            :disabled="!general.agentPresets.available"
            @change="saveAgentPreset"
          >
            <option v-if="!agentPresetValue" value="">（跟随部署默认）</option>
            <option v-for="o in general.agentPresets.options" :key="o.id" :value="o.id">
              {{ o.name }}
            </option>
          </select>
          <span v-if="!general.agentPresets.available" class="gs-badge">不可用</span>
        </div>
      </div>

      <div class="gs-row">
        <div class="gs-info">
          <div class="gs-title">主题</div>
          <div class="gs-desc">界面外观，支持深色 / 浅色 / 跟随系统。</div>
        </div>
        <div class="gs-control">
          <select v-model="themeValue" @change="onThemeChange">
            <option value="dark">深色</option>
            <option value="light">浅色</option>
            <option value="system">跟随系统</option>
          </select>
          <span class="gs-badge">已应用</span>
        </div>
      </div>

      <div class="gs-row">
        <div class="gs-info">
          <div class="gs-title">配置文件</div>
          <div class="gs-desc">在系统编辑器中打开 DSH settings.yaml。</div>
        </div>
        <div class="gs-control">
          <button type="button" class="gs-btn" :disabled="saving" @click="openDocument">
            打开配置文件
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.general-settings {
  padding: 22px 26px;
  overflow: auto;
  height: 100%;
}
.gs-head {
  margin-bottom: 18px;
}
.gs-head h3 {
  font-size: 17px;
  font-weight: 700;
  margin: 0 0 4px;
}
.gs-sub {
  font-size: 12.5px;
  color: var(--muted);
  margin: 0;
}
.gs-error {
  background: rgba(240, 113, 120, 0.12);
  color: var(--rose);
  border: 1px solid rgba(240, 113, 120, 0.3);
  border-radius: 10px;
  padding: 10px 14px;
  font-size: 12.5px;
  margin-bottom: 16px;
}
.gs-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.gs-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 4px;
  border-bottom: 1px solid var(--border);
}
.gs-row:last-child {
  border-bottom: none;
}
.gs-info {
  flex: 1;
  min-width: 0;
}
.gs-title {
  font-size: 14px;
  font-weight: 600;
}
.gs-desc {
  font-size: 12px;
  color: var(--muted);
  margin-top: 2px;
}
.gs-control {
  display: flex;
  align-items: center;
  gap: 10px;
}
.gs-control select {
  min-width: 180px;
  background: var(--bg-elev);
  border: 1px solid var(--ctrl-border);
  border-radius: 5px;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  padding: 8px 10px;
  outline: none;
}
.gs-control select:hover,
.gs-control select:focus {
  border-color: var(--accent);
}
.gs-control select:disabled {
  opacity: 0.5;
}
.gs-badge {
  font-size: 11px;
  color: var(--dim);
  background: var(--ctrl-bg);
  padding: 3px 8px;
  border-radius: 4px;
  white-space: nowrap;
  border: 1px solid var(--ctrl-border-2);
}
.gs-btn {
  background: var(--ctrl-bg);
  border: 1px solid var(--ctrl-border);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  padding: 8px 14px;
  border-radius: 5px;
  cursor: pointer;
}
.gs-btn:hover {
  background: var(--ctrl-border-2);
}
.gs-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.hint {
  color: var(--muted);
  font-size: 13px;
  padding: 24px;
}
</style>
