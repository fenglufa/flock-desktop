// 主题切换（深色/浅色/跟随系统）。持久化到 localStorage。
// 通过 html[data-theme] 驱动 ui/src/styles.css 的变量切换：
//   - dark/light -> 设 data-theme
//   - system     -> 移除 data-theme，由 prefers-color-scheme 决定

export type ThemePref = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

const KEY = "flock-theme";
const root = (): HTMLElement => document.documentElement;

export function getThemePref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === "dark" || v === "light" || v === "system" ? v : "dark";
}

export function setThemePref(pref: ThemePref): void {
  localStorage.setItem(KEY, pref);
  applyTheme(pref);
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
  window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
    if (getThemePref() === "system") applyTheme("system");
  });
}
