// Retain the selected chat so a lazy-loaded notification module cannot miss it.
let current = null;
const listeners = new Set();
export function publishNotificationContext(value) {
  current = value ? { chat: value.chat, sessionId: value.sessionId } : null;
  for (const fn of listeners) fn(current);
}
export function watchNotificationContext(fn) {
  listeners.add(fn); fn(current);
  return () => listeners.delete(fn);
}
