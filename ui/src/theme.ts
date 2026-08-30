// 主题切换（深色/浅色/跟随系统）。持久化到 localStorage。
// 通过 html[data-theme] 驱动 ui/src/styles.css 的变量切换：
//   - dark/light -> 设 data-theme
//   - system     -> 移除 data-theme，由 prefers-color-scheme 决定
// 同时把窗口背景色（透明标题栏透出的底色）同步到对应主题。

import { invoke } from "@tauri-apps/api/core";

export type ThemePref = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

const KEY = "flock-theme";
const root = (): HTMLElement => document.documentElement;

/** 主题对应的窗口背景色（透明标题栏透出）。 */
const WINDOW_BG: Record<ResolvedTheme, string> = {
  dark: "#0f1115",
  light: "#f4f6fb",
};

/** 通知 Rust 壳设置 main 窗口背景色，使透明标题栏与当前主题一致。 */
function syncWindowBackground(resolved: ResolvedTheme): void {
  invoke("set_window_background", { color: WINDOW_BG[resolved] }).catch(() => {
    /* 非 Tauri 环境（浏览器预览）忽略 */
  });
}

export function getThemePref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === "dark" || v === "light" || v === "system" ? v : "dark";
}

export function setThemePref(pref: ThemePref): void {
  localStorage.setItem(KEY, pref);
  applyTheme(pref);
  syncWindowBackground(resolvedTheme());
}

/** 应用到 <html data-theme>。system 移除此属性（走 prefers-color-scheme）。 */
export function applyTheme(pref: ThemePref = getThemePref()): void {
  if (pref === "system") delete root().dataset.theme;
  else root().dataset.theme = pref;
}

/** 解析当前实际主题（用于图标/提示）。 */
export function resolvedTheme(): ResolvedTheme {
  const pref = getThemePref();
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** 启动时应用一次；并监听系统主题变化（system 模式下实时跟随）。 */
export function initTheme(): void {
  applyTheme();
  syncWindowBackground(resolvedTheme());
  window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
    if (getThemePref() === "system") {
      applyTheme("system");
      syncWindowBackground(resolvedTheme());
    }
  });
}

