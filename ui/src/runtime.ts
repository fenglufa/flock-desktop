// Thin bridge to the Tauri (Rust) side: supervisor status + lifecycle commands.
// Exposes a small reactive store the Splash and Flock views consume.

import { reactive, readonly } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type RuntimePhase = "idle" | "starting" | "ready" | "degraded" | "stopping";

export interface RuntimeStatus {
  phase: RuntimePhase;
  dshPort?: number | null;
  dshBaseUrl?: string | null;
  pid?: number | null;
  lastError?: string | null;
  restartCount: number;
  dshVersion?: string | null;
  needsKeySetup: boolean;
}

const status = reactive<RuntimeStatus>({
  phase: "idle",
  dshPort: null,
  dshBaseUrl: null,
  pid: null,
  lastError: null,
  restartCount: 0,
  dshVersion: null,
  needsKeySetup: false,
});

export function useRuntimeStatus() {
  return readonly(status);
}

function applyStatus(s: Partial<RuntimeStatus>) {
  Object.assign(status, s);
}

/** Ask the backend for the current status (usable as a splash race guard). */
export async function fetchStatus(): Promise<void> {
  try {
    const s = await invoke<Partial<RuntimeStatus>>("runtime_status");
    applyStatus(s);
  } catch (e) {
    console.error("runtime_status failed:", e);
  }
}

/** Start the runtime with the given key (persisted locally, never uploaded). */
export async function setApiKey(key: string): Promise<void> {
  await invoke("set_api_key", { key });
}

/** Start the runtime without a key (dsh provides its own onboarding). */
export async function startDsh(): Promise<void> {
  await invoke("start_dsh");
}

/** Retry after Degraded. */
export async function retryStart(): Promise<void> {
  await invoke("retry_start");
}

/** Fully quit the app. */
export async function quitApp(): Promise<void> {
  await invoke("quit_app");
}

/** Open the Flock logs directory in the system file manager. */
export async function openLogDir(): Promise<void> {
  await invoke("open_log_dir");
}

/**
 * Subscribe to the runtime://* events and mirror them into the store. Returns
 * an unsubscribe function.
 */
export async function subscribeRuntimeEvents(): Promise<() => void> {
  const unsubs: Array<() => void> = [];
  unsubs.push(
    await listen("runtime://status", (e: { payload: Partial<RuntimeStatus> }) =>
      applyStatus(e.payload),
    ),
    await listen("runtime://ready", (e: { payload: { url: string; port: number } }) => {
      applyStatus({ phase: "ready", dshBaseUrl: e.payload.url, dshPort: e.payload.port });
    }),
    await listen("runtime://error", (e: { payload: { message: string; phase: string } }) => {
      applyStatus({
        phase: (e.payload.phase?.toLowerCase() as RuntimePhase) || "degraded",
        lastError: e.payload.message,
      });
    }),
  );
  return () => unsubs.forEach((u) => u());
}
