// Owner's member review (owner, Dec 23: "I see misses and things they can't do, but not enough on how they manage with you").
// Per member, for the owner and the owner's Claude: what they asked their AI, what their AI did with their tools, what failed
// or got refused (misses), what their rules blocked, which approach is running, and their account. Read-only.
// Kalshi details (actions on their account, blocks, strategy, balance) only for members whose agreement shares with the owner.
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { memberHome, strategyState } from "./member-kalshi.mjs";

const lines = (file) => { try { return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
// Replies that mean the member hit a wall (mirrors people-chat's issue test, plus "I don't have a tool").
const WALL = /\b(can(?:no|')t|unable to|not able to|don'?t have (?:a |the )?(?:tool|access|way)|isn'?t (?:possible|available)|no tool|not allowed|only the owner)\b/i;

/** Members with a hunter entry or a guest room, keyed by book (lowercase first name). */
function membersOf(dataDir) {
  let cfg = {}; try { cfg = JSON.parse(readFileSync(join(dataDir, "members", "hunters.json"), "utf8")); } catch {}
  let guests = []; try { const g = JSON.parse(readFileSync(join(dataDir, "guests", "guests.json"), "utf8")); guests = Array.isArray(g) ? g : Object.values(g.guests ?? g); } catch {}
  const out = new Map();
  for (const book of Object.keys(cfg.on ?? {})) if (/^[a-z]{2,20}$/.test(book) && book !== "owner") out.set(book, { book, name: cfg.names?.[book] ?? book[0].toUpperCase() + book.slice(1), room: null, hunterOn: !!cfg.on[book] });
  // Private chats with their own AI live under members/<email folder>/chats (members.json links email to book).
  let spaces = []; try { const j = JSON.parse(readFileSync(join(dataDir, "members.json"), "utf8")); spaces = Array.isArray(j) ? j : Object.entries(j.members ?? j).map(([key, v]) => ({ key, ...v })); } catch {}
  for (const s of spaces) if (s.book && out.has(s.book) && s.key?.includes("@")) out.get(s.book).space = join(dataDir, "members", s.key.toLowerCase().replace(/[^a-z0-9]+/g, "-"), "chats");
  for (const g of guests) { if (g.role === "owner") continue; const book = String(g.name ?? "").toLowerCase(); if (out.has(book)) out.get(book).room = g.id; }
  return [...out.values()];
}

export function memberReview({ dataDir, agreements = null, root, hours = 24, now = Date.now() } = {}) {
  const since = now - hours * 3600_000, inWin = (at) => Date.parse(at) >= since;
  const issues = lines(join(dataDir, "members", "issues.jsonl"));
  return membersOf(dataDir).map((m) => {
    const shared = agreements ? !!agreements.sharesWithOwner?.(m.book) || !!agreements.exempt?.("book:" + m.book) : true;
    const home = memberHome(m.book, root ? { root } : {});
    // Chat: what they asked, which AI answered, and replies that hit a wall.
    const room = m.room ? lines(join(dataDir, "guests", m.room + ".jsonl")).filter((x) => inWin(x.at)) : [];
    const own = [];
    if (m.space) { let files = []; try { files = readdirSync(m.space).filter((f) => f.endsWith(".json") && statSync(join(m.space, f)).mtimeMs >= since); } catch {}
      for (const f of files) { try { for (const x of JSON.parse(readFileSync(join(m.space, f), "utf8")).messages ?? []) if (x.at && inWin(x.at) && x.text) own.push({ at: x.at, from: x.role === "user" ? "guest" : "their AI", text: x.text, where: "own chat" }); } catch {} } }
    const all = [...room.map((x) => ({ ...x, where: "room" })), ...own].sort((a, b) => (a.at < b.at ? -1 : 1));
    const asks = all.filter((x) => x.from === "guest" && x.text);
    const replies = all.filter((x) => ["claude", "grok", "ai", "codex", "their AI"].includes(x.from) && x.kind !== "agent-progress" && x.text);
    // A wall = the sentence where their AI says it can't, paired with what they had asked just before.
    const walls = replies.filter((x) => WALL.test(x.text)).map((x) => { const ask = asks.filter((a) => a.at <= x.at).at(-1);
      const sent = String(x.text).replace(/\s+/g, " ").split(/(?<=[.!?])\s+|\s-\s/).find((t) => WALL.test(t)) ?? x.text;
      return { at: x.at, kind: "can't do", agent: x.from, asked: clip(ask?.text, 160), what: clip(sent.replace(/^\W*(Gabe|Dan|Deeds|\w+),\s*/, ""), 220) }; });
    const failed = issues.filter((x) => x.who === m.name && inWin(x.at)).map((x) => ({ at: x.at, kind: "issue", agent: x.agent, asked: clip(x.asked, 160), what: clip(x.got, 200) }));
    const out = { book: m.book, name: m.name, shared, hunterOn: m.hunterOn,
      chat: { asks: asks.length, replies: replies.length, lastAsk: asks.at(-1) ? { at: asks.at(-1).at, text: clip(asks.at(-1).text, 200) } : null, recentAsks: asks.slice(-8).map((x) => ({ at: x.at, where: x.where, text: clip(x.text, 160) })) },
      misses: [...failed.filter((f) => !walls.some((w) => Math.abs(Date.parse(w.at) - Date.parse(f.at)) < 10_000)), ...walls].sort((a, b) => (a.at < b.at ? -1 : 1)).slice(-15) };
    if (!shared) return { ...out, note: "Their agreement doesn't share Kalshi details with the owner." };
    // What their AI did with their tools (logged since Dec 23), and what their rules changed or blocked.
    const acts = lines(join(home, ".local/state/agent-actions.jsonl")).filter((x) => inWin(x.at));
    const trades = lines(join(home, ".local/state/kalshi-bot/trades.jsonl")).filter((x) => inWin(x.at));
    const ruleChanges = trades.filter((x) => x.type === "rules").map((x) => ({ at: x.at, by: x.by, key: x.key, from: x.from, to: x.to }));
    const blocked = {}; for (const x of trades) if (x.type === "order" && x.blocked?.length) { const k = String(x.blocked[0]).replace(/\$?\d+(\.\d+)?[¢%]?/g, "#").slice(0, 90), b = (blocked[k] ??= { why: k, count: 0, by: new Set(), last: null }); b.count++; b.by.add(x.by); b.last = x.at; }
    const orders = trades.filter((x) => x.type === "order" && !x.dry && !x.blocked?.length);
    const byWho = {}; for (const x of orders) byWho[x.by] = (byWho[x.by] ?? 0) + 1;
    let strategy = null; try { strategy = strategyState(m.book, root ? { root } : {}); delete strategy.help; } catch {}
    return { ...out, strategy, stopped: existsSync(join(home, ".local/state/kalshi-bot/STOP")),
      aiActions: { logged: acts.length, failed: acts.filter((x) => !x.ok).length, tools: Object.entries(acts.reduce((c, x) => ((c[x.tool] = (c[x.tool] ?? 0) + 1), c), {})).sort((a, b) => b[1] - a[1]),
        recent: acts.slice(-10).map((x) => ({ at: x.at, tool: x.tool, ok: x.ok, args: x.args, out: x.out.slice(0, 120) })) },
      misses: [...out.misses, ...acts.filter((x) => !x.ok).map((x) => ({ at: x.at, kind: "tool failed", agent: "their AI", what: `${x.tool}: ${x.out.slice(0, 160)}` }))].sort((a, b) => (a.at < b.at ? -1 : 1)).slice(-15),
      ruleChanges: ruleChanges.slice(-15), orders: { placed: orders.length, by: byWho },
      blocked: Object.values(blocked).map((b) => ({ ...b, by: [...b.by] })).sort((a, b) => b.count - a.count).slice(0, 6) };
  });
}
