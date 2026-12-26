import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

// Shared source discovery, not credentials or an additional permission grant.
// Both owner chat launchers receive this same guide, including resumed chats.
export function sharedServiceInstructions() {
  return [
    'The owner’s Desktop services belong to this laptop, not to a particular assistant. Codex and Claude can use the same existing authorized services within their current tool/sandbox permissions.',
    `Read the shared service catalog at ${JSON.stringify(join(root, 'docs/agent-services.md'))} before reporting that a Desktop data source or API is unavailable. It lists the local APIs, existing commands and provider-specific connection checks.`,
    'For Desktop health/sleep questions, the main source is the owner\u2019s Galaxy Watch (Samsung Health pushed from the phone); the Ultrahuman ring only fills days with no watch data. ring.source and sleep.source say which one ("watch" or "ring"). Read: GET http://127.0.0.1:3000/local/health/api/summary?date=YYYY-MM-DD (or /week for history). Use an allowed local HTTP read; credentials remain inside the service. This is a different source from the hosted Health connector. Check sleep.day, sleep.stale, start/end and ring.syncedAt before calling a record last night’s or current. A previous-day fallback is not today’s measurement.',
    'The catalog also covers the owner’s ESV verse API/reading plan, Alpaca CLI, nutrition, photos, OnePay, saved context, system reports and Local AI. Query only sources relevant to the request. A catalog entry is not proof that its provider is connected or fresh.',
    'Honor each source’s own access checks. Do not bypass a denied source, change sandbox/approval settings, expose credentials, copy another assistant’s OAuth session, or broaden sharing to obtain access. Provider sign-in remains private; never ask for passwords, keys or OAuth callback URLs in chat.',
  ].join('\n\n');
}
