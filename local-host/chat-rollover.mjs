// Size-based chat rollover: once a conversation's transcript passes the limit, the next message starts a fresh
// conversation instead of resuming, carrying a short handoff (recent turns + where the old transcript lives).
// Big transcripts are what make opening and drawing a chat slow; a fresh one stays small.
import { open, stat } from "node:fs/promises";

export const ROLL_BYTES = 20 * 1024 * 1024;
const TAIL_BYTES = 4 * 1024 * 1024, TURNS = 8, TURN_CHARS = 700;

export const rollLimit = (env = {}) => {
  const mb = Number(env.CHAT_ROLL_MB);
  return Number.isFinite(mb) && mb > 0 ? mb * 1024 * 1024 : ROLL_BYTES;
};

export async function shouldRoll(file, limit = ROLL_BYTES) {
  if (!file) return false;
  try { return (await stat(file)).size >= limit; } catch { return false; }
}

const isHidden = (t) => /^\s*This session is being continued from a previous conversation/.test(t) || /^\s*<(system-reminder|command-|local-command|bash-|task-notification)/.test(t) || /^\s*\[Request interrupted by user[^\]]*\]\s*$/.test(t);

// The last few user/assistant text turns from the end of a transcript (reads only the tail, never the whole file).
export async function recentTurns(file, { tailBytes = TAIL_BYTES, turns = TURNS } = {}) {
  const st = await stat(file);
  const start = Math.max(0, st.size - tailBytes);
  const fh = await open(file, "r");
  let text;
  try { const buf = Buffer.allocUnsafe(st.size - start); const { bytesRead } = await fh.read(buf, 0, buf.length, start); text = buf.subarray(0, bytesRead).toString("utf8"); }
  finally { await fh.close(); }
  const lines = text.split("\n"); if (start > 0) lines.shift(); // first line may be cut in half
  const out = [];
  for (const line of lines) {
    if (!line) continue;
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (ev.isSidechain || ev.isMeta || ev.isCompactSummary || (ev.type !== "user" && ev.type !== "assistant")) continue;
    const c = ev.message?.content;
    const parts = (typeof c === "string" ? [c] : Array.isArray(c) ? c.filter((b) => b.type === "text").map((b) => b.text) : []).map((t) => stripHandoff(String(t ?? ""))).filter((t) => t.trim() && !isHidden(t));
    if (!parts.length) continue;
    const t = parts.join("\n").trim();
    const last = out.at(-1);
    if (ev.type === "assistant" && last?.role === "assistant" && last.id === ev.message?.id) last.text += "\n" + t;
    else out.push({ role: ev.type, text: t, id: ev.message?.id });
  }
  return out.slice(-turns).map(({ role, text }) => ({ role, text: text.length > TURN_CHARS ? text.slice(0, TURN_CHARS) + "…" : text }));
}

export function handoffPrompt({ fromId, title, file, turns }, prompt) {
  const recent = turns.map((t) => `${t.role === "user" ? "Owner" : "You"}: ${t.text.replace(/\n{3,}/g, "\n\n")}`).join("\n\n");
  return `<chat-handoff from="${fromId}">
This chat continues an earlier conversation${title ? ` ("${String(title).replace(/"/g, "'")}")` : ""} that grew too large, so it was rolled over automatically. Pick up where it left off without mentioning the rollover unless asked. Memory and saved context carry over as usual.
Full earlier transcript (read or grep it only if you need older detail): ${file}

Most recent exchange:
${recent || "(none found)"}
</chat-handoff>

${prompt}`;
}

// Chat bubbles, titles and briefs show only what the owner typed.
export const stripHandoff = (text) => String(text ?? "").replace(/^\s*<chat-handoff\b[^>]*>[\s\S]*?<\/chat-handoff>\s*/, "");
