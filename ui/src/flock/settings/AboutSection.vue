<script setup lang="ts">
import { ref, onMounted } from "vue";
import { getVersion } from "@tauri-apps/api/app";
import logo from "../../assets/logo.png";

const version = ref("…");
const appName = "Flock";
// 备案信息占位；上线前替换为真实备案号。
const icp = ref("ICP备案号：待填写");
// 用于占位提示：协议/隐私/反馈接入真实链接后替换。
const notice = ref("");

onMounted(async () => {
  try {
    version.value = await getVersion();
  } catch {
    version.value = "0.1.0";
  }
});

const aboutItems = [
  { key: "agreement", label: "用户协议", desc: "使用 Flock 前请阅读服务条款" },
  { key: "privacy", label: "隐私政策", desc: "了解本地数据与隐私保护" },
  { key: "feedback", label: "意见反馈", desc: "告诉我们你的想法或问题" },
];

function onItemTap(item: { key: string; label: string }) {
  // TODO: 接入真实 URL（用户协议/隐私政策页、意见反馈渠道）后在此打开。
  notice.value = `「${item.label}」链接尚未接入，敬请期待。`;
  setTimeout(() => {
    notice.value = "";
  }, 3000);
}
</script>

<template>
  <div class="about-settings">
    <div class="about-hero">
      <img :src="logo" alt="Flock" class="about-logo" />
      <div class="about-name">{{ appName }}</div>
      <div class="about-ver">版本 v{{ version }}</div>
      <div class="about-icp">{{ icp }}</div>
    </div>

    <div v-if="notice" class="about-notice">{{ notice }}</div>

    <section class="about-list">
      <button v-for="item in aboutItems" :key="item.key" type="button" class="about-item" @click="onItemTap(item)">
        <span class="about-item-label">{{ item.label }}</span>
        <span class="about-item-desc">{{ item.desc }}</span>
        <span class="about-arrow">›</span>
      </button>
    </section>

    <div class="about-foot">Flock · 本地优先的人机协作工作台</div>
  </div>
</template>

<style scoped>
.about-settings {
  padding: 30px 26px;
  overflow: auto;
  height: 100%;
  display: flex;
  flex-direction: column;
}
.about-hero {
  text-align: center;
  margin-bottom: 26px;
}
.about-logo {
  width: 72px;
  height: 72px;
  object-fit: contain;
  margin-bottom: 12px;
}
.about-name {
  font-size: 20px;
  font-weight: 700;
  margin-bottom: 4px;
}
.about-ver {
  font-size: 12.5px;
  color: var(--muted);
}
.about-icp {
  font-size: 11.5px;
  color: var(--dim);
  margin-top: 4px;
}
.about-notice {
  margin: 0 0 12px;
  background: var(--soft);
  color: var(--text);
  border: 1px solid var(--ctrl-border);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 12.5px;
}
.about-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
}
.about-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  text-align: left;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: var(--bg-list);
  color: var(--text);
  font: inherit;
  font-size: 13.5px;
  padding: 14px 16px;
  cursor: pointer;
}
.about-item:last-child {
  border-bottom: none;
}
.about-item:hover {
  background: var(--ctrl-bg-hover);
}
.about-item-label {
  font-weight: 600;
}
.about-item-desc {
  font-size: 12px;
  color: var(--muted);
  margin-left: auto;
  margin-right: 4px;
}
.about-arrow {
  color: var(--dim);
}
.about-foot {
  margin-top: auto;
  padding-top: 24px;
  text-align: center;
  font-size: 11.5px;
  color: var(--dim);
}
</style>
