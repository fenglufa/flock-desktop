<script setup lang="ts">
// 设置页中间栏：设置项导航（左导航保持不变，右侧详情由 SettingsView 渲染）。
defineProps<{
  active: string;
}>();

const emit = defineEmits<{
  (e: "select", key: string): void;
}>();

export type SettingsSectionKey =
  | "general"
  | "models"
  | "agentPresets"
  | "plugins"
  | "runtime"
  | "updates"
  | "about";

const sections: { key: SettingsSectionKey; label: string; icon: string; desc: string }[] = [
  { key: "general", label: "通用设置", icon: "⚙", desc: "主题 / 权限 / 预设" },
  { key: "models", label: "模型管理", icon: "◈", desc: "Provider / API Key / 模型" },
  { key: "agentPresets", label: "Agent 预设", icon: "♧", desc: "预设 roster 管理" },
  { key: "plugins", label: "插件管理", icon: "⊞", desc: "插件配置与清单" },
  { key: "runtime", label: "运行状态", icon: "◉", desc: "DSH 运行状态 / 日志" },
  { key: "updates", label: "更新软件", icon: "↻", desc: "检查并应用新版本" },
  { key: "about", label: "关于 Flock", icon: "ⓘ", desc: "版本 / 协议 / 反馈" },
];
</script>

<template>
  <div class="settings-nav">
    <div class="sn-head">
      <h2>设置</h2>
    </div>
    <div class="sn-list">
      <button
        v-for="s in sections"
        :key="s.key"
        type="button"
        class="sn-item"
        :class="{ on: active === s.key }"
        @click="emit('select', s.key)"
      >
        <span class="sn-ico">{{ s.icon }}</span>
        <span class="sn-label">{{ s.label }}</span>
        <span class="sn-desc">{{ s.desc }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.settings-nav {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--bg-list);
  border-right: 1px solid var(--border);
}
.sn-head {
  padding: 14px 14px 10px;
  border-bottom: 1px solid var(--border);
}
.sn-head h2 {
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  margin: 0;
}
.sn-list {
  flex: 1;
  overflow: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sn-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  color: var(--text);
  padding: 10px;
  border-radius: 10px;
  cursor: pointer;
  border: 1px solid transparent;
}
.sn-item:hover {
  background: var(--ctrl-bg);
}
.sn-item.on {
  background: var(--ctrl-bg-hover);
  border-color: var(--ctrl-border);
}
.sn-ico {
  font-size: 15px;
  width: 18px;
  text-align: center;
  color: var(--accent);
  flex-shrink: 0;
  line-height: 1;
  transform: translateY(1px);
}
.sn-label {
  font-size: 13.5px;
  font-weight: 600;
  white-space: nowrap;
}
.sn-desc {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-left: auto;
}
</style>
