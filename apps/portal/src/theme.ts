import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";
export const THEMES: Theme[] = ["system", "light", "dark"];
const listeners = new Set<() => void>();
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");

function initial(): Theme {
  try {
    const saved = localStorage.getItem("theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // stockage indisponible : on suit le système
  }
  return "system";
}
let current: Theme = initial();

function apply(): void {
  document.documentElement.dataset.theme =
    current === "system" ? (prefersDark.matches ? "dark" : "light") : current;
}
apply();
prefersDark.addEventListener("change", apply);
// On imprime toujours en clair.
window.addEventListener("beforeprint", () => (document.documentElement.dataset.theme = "light"));
window.addEventListener("afterprint", apply);

export function setTheme(theme: Theme): void {
  current = theme;
  try {
    localStorage.setItem("theme", theme);
  } catch {
    // sans importance : le choix vaut pour cet onglet
  }
  apply();
  listeners.forEach((l) => l());
}

export const useTheme = (): Theme =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
