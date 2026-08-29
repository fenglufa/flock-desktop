<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from "vue";
import SplashView from "./splash/SplashView.vue";
import FlockView from "./flock/FlockView.vue";
import { fetchStatus, subscribeRuntimeEvents, useRuntimeStatus } from "./runtime";

type Stage = "splash" | "flock";

const stage = ref<Stage>("splash");
const runtime = useRuntimeStatus();

let unsub: (() => void) | undefined;
let poller: number | undefined;

// P5：禁用 WebView 原生右键菜单（reload / inspect element 等），
// 选中文字时改为只提供「复制」。
const ctxMenu = ref<{ x: number; y: number } | null>(null);

function onCtxMenu(e: MouseEvent) {
  e.preventDefault(); // 禁用原生菜单（含 Tauri/WKWebView 的 reload、inspect）
  const sel = window.getSelection();
  const text = sel?.toString().trim() ?? "";
  // 仅在选中了文字时显示“复制”菜单
  ctxMenu.value = text ? { x: Math.min(e.clientX, window.innerWidth - 120), y: e.clientY } : null;
}
function copySelected() {
  const text = window.getSelection()?.toString() ?? "";
  if (text) {
    try {
      navigator.clipboard?.writeText(text);
    } catch {
      /* clipboard API 不可用时忽略 */
    }
  }
  ctxMenu.value = null;
}
function closeCtxMenu() {
  ctxMenu.value = null;
}

// Once the DSH runtime is ready, leave the splash and enter the Flock UI.
watch(
  () => runtime.phase,
  (phase) => {
    if (phase === "ready") enterFlock();
  },
);

onMounted(async () => {
  // 全局拦截右键，阻止原生菜单冒出（reload / inspect）。
  document.addEventListener("contextmenu", onCtxMenu, true);
  document.addEventListener("pointerdown", closeCtxMenu);
  document.addEventListener("scroll", closeCtxMenu, true);
  try {
    unsub = await subscribeRuntimeEvents();
  } catch (e) {
    console.error("failed to subscribe runtime events", e);
  }
  await fetchStatus();
  // Polling fallback in case an early "ready" event was missed.
  poller = window.setInterval(() => void fetchStatus(), 800);
});

onBeforeUnmount(() => {
  if (poller) window.clearInterval(poller);
  unsub?.();
  document.removeEventListener("contextmenu", onCtxMenu, true);
  document.removeEventListener("pointerdown", closeCtxMenu);
  document.removeEventListener("scroll", closeCtxMenu, true);
});

function enterFlock() {
  if (poller) window.clearInterval(poller);
  poller = undefined;
  stage.value = "flock";
}

defineExpose({ enterFlock });
</script>

<template>
  <SplashView v-if="stage === 'splash'" />
  <FlockView v-else />
  <!-- 右键“复制”菜单（仅选中文字时显示） -->
  <div
    v-if="ctxMenu"
    class="ctx-copy"
    :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
    @contextmenu.prevent="copySelected"
    @click.stop="copySelected"
  >
    复制
  </div>
</template>

<style scoped>
.ctx-copy { position: fixed; z-index: 9999; min-width: 88px; padding: 8px 12px; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 8px; color: var(--text); font-size: 13px; cursor: pointer; box-shadow: 0 6px 20px rgba(0,0,0,.4); user-select: none; }
.ctx-copy:hover { background: var(--soft); }
</style>
