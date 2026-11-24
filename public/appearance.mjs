import {
  uiPreferenceKey,
  defaultUIPreferences,
  normalizeUIPreferences,
  resolveUITheme,
} from "../src/ui-preferences.mjs";
export function mountAppearance() {
  const root = document.documentElement,
    system = window.matchMedia("(prefers-color-scheme: dark)");
  const summary = document.querySelector("#appearance-preview");
  const status = document.querySelector("#appearance-status");
  let preferences = read();
  function read() {
    try {
      return normalizeUIPreferences(
        JSON.parse(localStorage.getItem(uiPreferenceKey) || "{}"),
      );
    } catch {
      return { ...defaultUIPreferences };
    }
  }
  function apply() {
    const theme = resolveUITheme(preferences, system.matches);
    root.dataset.theme = theme;
    root.dataset.accent = preferences.accent;
    root.dataset.textSize = preferences.textSize;
    root.dataset.density = preferences.density;
    root.dataset.motion = preferences.reduceMotion ? "reduced" : "system";
    root.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]').content =
      theme === "dark" ? "#101419" : "#f3f5f8";
    for (const control of document.querySelectorAll("[data-ui-pref]"))
      control.type === "checkbox"
        ? (control.checked = preferences[control.dataset.uiPref])
        : (control.checked =
            preferences[control.dataset.uiPref] === control.value);
    const name = (s) => s[0].toUpperCase() + s.slice(1);
    summary.textContent = `${preferences.theme === "system" ? "System · " : ""}${name(theme)} · ${name(preferences.density)}`;
    document.querySelector("#appearance-preview-caption").textContent =
      `${name(preferences.accent)} · ${preferences.textSize === "standard" ? "Standard" : preferences.textSize === "larger" ? "Larger" : "Largest"} text`;
  }
  function save() {
    apply();
    try {
      localStorage.setItem(uiPreferenceKey, JSON.stringify(preferences));
      status.textContent = "Saved on this device.";
    } catch {
      status.textContent =
        "Applied for this session. This browser could not save the preference.";
    }
  }
  for (const control of document.querySelectorAll("[data-ui-pref]"))
    control.addEventListener("change", () => {
      preferences = normalizeUIPreferences({
        ...preferences,
        [control.dataset.uiPref]:
          control.type === "checkbox" ? control.checked : control.value,
      });
      save();
    });
  document.querySelector("#reset-appearance").addEventListener("click", () => {
    preferences = { ...defaultUIPreferences };
    save();
  });
  system.addEventListener("change", () => {
    if (preferences.theme === "system") apply();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === uiPreferenceKey || event.key === null) {
      preferences = read();
      apply();
      status.textContent = "Preferences updated.";
    }
  });
  apply();
}
