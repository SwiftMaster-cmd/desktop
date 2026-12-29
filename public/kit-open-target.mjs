// Where a kit.open button goes. Same-site /local/ pages open in this window (their Chat button comes back).
// Outside https pages go through the agent browser view too: on the home-screen app, a new tab is a Safari sheet that
// stays white and stuck when the link hands off to another app (owner, Dec 28: Apple TV buttons left a white popup).
export function kitOpenTarget(raw) {
  const u = String(raw ?? "").slice(0, 2000);
  if (/^\/local\/[^/]/.test(u)) return u;
  if (/^https:\/\/[^\s]+$/i.test(u)) return `/local/browser?open=${encodeURIComponent(u)}`;
  return null;
}
