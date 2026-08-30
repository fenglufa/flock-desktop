<script setup lang="ts">
import GeneralSettings from "./GeneralSettings.vue";
import ModelsSettings from "./ModelsSettings.vue";
import RuntimeSettings from "./RuntimeSettings.vue";
import PluginsSettings from "./PluginsSettings.vue";
import AgentPresetsSettings from "./AgentPresetsSettings.vue";
import UpdatesSection from "./UpdatesSection.vue";
import AboutSection from "./AboutSection.vue";

defineProps<{
  section: string;
}>();

const emit = defineEmits<{
  (e: "open-document", path: string): void;
}>();

/** 打开配置文件：把路径交给壳（App），由壳在系统文件管理器中打开。 */
function openDocument(path: string) {
  emit("open-document", path);
}
</script>

<template>
  <div class="settings-view">
    <div class="sv-top">
      <div class="sv-tt">设置</div>
      <div class="sv-sub">
        {{ { general: "通用设置", models: "模型管理", agentPresets: "Agent 预设", plugins: "插件管理", runtime: "运行状态", updates: "更新软件", about: "关于 Flock" }[section] ?? "设置" }}
      </div>
    </div>

    <div class="sv-body">
      <GeneralSettings v-if="section === 'general'" @open-document="openDocument" />
      <ModelsSettings v-if="section === 'models'" />

      <!-- plugins / runtime 已实现；agentPresets 见下 -->
      <div v-if="section === 'agentPresets'">
        <AgentPresetsSettings />
      </div>
      <div v-if="section === 'plugins'">
        <PluginsSettings />
      </div>
      <div v-if="section === 'runtime'">
        <RuntimeSettings />
      </div>
      <div v-if="section === 'updates'">
        <UpdatesSection />
      </div>
      <div v-if="section === 'about'">
        <AboutSection />
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-view {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  min-width: 0;
}
.sv-top {
  min-height: 52px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 0 18px;
}
.sv-tt {
  font-size: 15px;
  font-weight: 650;
  color: var(--accent);
}
.sv-sub {
  font-size: 13px;
  color: var(--muted);
}
.sv-body {
  flex: 1;
  overflow: auto;
  position: relative;
}
.sv-placeholder {
  padding: 22px 26px;
}
.sv-placeholder h3 {
  font-size: 17px;
  font-weight: 700;
  margin: 0 0 6px;
}
.sv-placeholder p {
  font-size: 13px;
  color: var(--muted);
}
</style>
