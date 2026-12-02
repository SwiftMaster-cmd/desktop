// Research ledger for a Together room: every file read, search, connector call and page each AI
// looked at, kept next to PLAN.md. The next turn (and the hand-off) gets the list so nobody redoes
// work — files are re-checked only if they changed since they were read.
import { readFile, writeFile, stat, rename } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

const MAX = 400;
const tidy = (p) => String(p ?? "").replace(homedir(), "~");
const NAMES = { codex: "Codex", claude: "Claude" };

// One tool call → one ledger entry (or null for things not worth remembering, like plan edits).
export function recordOf(by, tool, input = {}) {
  const at = new Date().toISOString();
  if (/^(Edit|Write|TodoWrite)$/.test(tool)) return null;
  if (tool === "Read" && /\/(PLAN|RESEARCH)\.md$/.test(input.file_path ?? "")) return null; // the room's own files aren't research
  if (tool === "Read" && input.file_path) return { by, kind: "file", target: input.file_path, at };
  if (tool === "Grep") return { by, kind: "search", target: `“${input.pattern ?? ""}”${input.path ? " in " + tidy(input.path) : ""}`, at };
  if (tool === "Glob") return { by, kind: "search", target: `files ${input.pattern ?? ""}${input.path ? " in " + tidy(input.path) : ""}`, at };
  if (tool === "WebSearch") return { by, kind: "web", target: `search: ${input.query ?? ""}`, at };
  if (tool === "WebFetch") return { by, kind: "web", target: input.url ?? "", at };
  if (tool === "Bash" || tool === "command") { const c = String(input.command ?? "").replace(/^\/bin\/(ba)?sh -lc '?|'$/g, ""); return /PLAN\.md|RESEARCH\.md/.test(c) ? null : { by, kind: "command", target: c.slice(0, 160), at }; }
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (m || tool === "mcp") {
    const [server, name] = m ? [m[1].replace(/^claude_ai_/, ""), m[2]] : [input.server, input.tool];
    const args = Object.entries(input.arguments ?? (m ? input : {})).filter(([, v]) => typeof v !== "object").slice(0, 3).map(([k, v]) => `${k}=${String(v).slice(0, 30)}`).join(", ");
    return { by, kind: "connector", target: `${server}: ${name}${args ? ` (${args})` : ""}`, at };
  }
  return null;
}

async function load(dir) { try { const v = JSON.parse(await readFile(join(dir, "research.json"), "utf8")); return Array.isArray(v) ? v : []; } catch { return []; } }
const mtimeOf = async (p) => { try { return (await stat(p)).mtimeMs; } catch { return null; } };

export async function appendLedger(dir, records) {
  const fresh = records.filter(Boolean);
  if (!fresh.length) return;
  const rows = await load(dir);
  for (const r of fresh) {
    const key = r.kind + "|" + r.target, old = rows.findIndex((x) => x.kind + "|" + x.target === key);
    const entry = { ...r, count: (old >= 0 ? rows[old].count : 0) + 1, by: old >= 0 && rows[old].by !== r.by ? "both" : r.by };
    if (r.kind === "file") entry.mtime = await mtimeOf(r.target);
    if (old >= 0) rows.splice(old, 1);
    rows.push(entry);
  }
  const kept = rows.slice(-MAX);
  await writeFile(join(dir, "research.json.tmp"), JSON.stringify(kept, null, 1), { mode: 0o600 });
  await rename(join(dir, "research.json.tmp"), join(dir, "research.json"));
  await writeFile(join(dir, "RESEARCH.md"), await markdown(kept), { mode: 0o600 });
}

const SECTIONS = [["file", "Files read"], ["search", "Searches"], ["connector", "Connectors checked"], ["web", "Web"], ["command", "Commands"]];
async function lines(rows, limit) {
  const out = [];
  for (const [kind, title] of SECTIONS) {
    const group = rows.filter((r) => r.kind === kind).slice(-limit);
    if (!group.length) continue;
    out.push(`### ${title}`);
    for (const r of group) {
      const changed = kind === "file" && r.mtime && (await mtimeOf(r.target)) > r.mtime + 1000;
      out.push(`- ${kind === "file" ? tidy(r.target) : r.target} · ${NAMES[r.by] ?? "both"}${r.count > 1 ? ` ×${r.count}` : ""}${changed ? " · CHANGED since read" : ""}`);
    }
  }
  return out;
}
async function markdown(rows) {
  return `# Research log\n\n_Written automatically from every lookup Codex and Claude made in this room. Re-check a file only if it is marked CHANGED._\n\n${(await lines(rows, MAX)).join("\n")}\n`;
}

// Compact list for the next prompt; newest last, capped so it never crowds out the conversation.
export async function ledgerSummary(dir, limit = 40) {
  const rows = await load(dir);
  if (!rows.length) return "";
  return `Already checked in this room (by either AI). Reuse it; don't repeat these lookups unless a file is marked CHANGED or you need detail that isn't in PLAN.md. Full log: ${join(dir, "RESEARCH.md")}\n${(await lines(rows, limit)).join("\n")}`;
}
