export const uiPreferenceKey = "desktop.uiPreferences.v1";
export const defaultUIPreferences = Object.freeze({
  theme: "system",
  accent: "forest",
  textSize: "standard",
  density: "comfortable",
  reduceMotion: false,
});
export function normalizeUIPreferences(value) {
  const input =
    value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const pick = (key, values) =>
    values.includes(input[key]) ? input[key] : defaultUIPreferences[key];
  return {
    theme: pick("theme", ["system", "light", "dark"]),
    accent: pick("accent", ["forest", "ocean", "plum"]),
    textSize: pick("textSize", ["standard", "larger", "largest"]),
    density: pick("density", ["comfortable", "compact"]),
    reduceMotion: input.reduceMotion === true,
  };
}
export function resolveUITheme(preferences, systemDark) {
  return preferences.theme === "system"
    ? systemDark
      ? "dark"
      : "light"
    : preferences.theme;
}
