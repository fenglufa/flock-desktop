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

// Once the DSH runtime is ready, leave the splash and enter the Flock UI.
watch(
  () => runtime.phase,
  (phase) => {
    if (phase === "ready") enterFlock();
  },
);

onMounted(async () => {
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
</template>
