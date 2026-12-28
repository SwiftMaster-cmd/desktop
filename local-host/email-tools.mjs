// Owner-only personal email adapter (Gmail/IMAP + SMTP).
// Credentials stay strictly in ~/Vault/gmail-imap.env (never exposed to browser, members, guests, or git).
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { codexAccessError } from "./codex-tools.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HELPER = join(here, "email-helper.py");
const DEFAULT_ENV = join(homedir(), "Vault", "gmail-imap.env");

const json = (res, status, value) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "private, no-store" });
  res.end(JSON.stringify(value));
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 100_000) throw Object.assign(new Error("Request too large."), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw Object.assign(new Error("Send valid JSON."), { status: 400 }); }
}

const RULES = [
  { kind: "bill", label: "Bill / Statement", re: /\b(statement|bill\s+due|payment\s+due|autopay|past\s+due|amount\s+due|invoice|minimum\s+payment|policy\s+renewal|progressive|insurance|loan|electric|utility|rent)\b/i },
  { kind: "bank", label: "Bank / Investing", re: /\b(onepay|alpaca|kalshi|webull|merrill|direct\s+deposit|paycheck|pay\s+stub|transfer|withdrawal|deposit|overdraft|instapay|401k|dividend|trade\s+confirm)\b/i },
  { kind: "receipt", label: "Receipt / Order", re: /\b(receipt|order\s+confirm|your\s+order|shipped|out\s+for\s+delivery|delivered|walmart|amazon|doordash|mcdonald|subscription|renewed|charged)\b/i },
  { kind: "security", label: "Security / Account", re: /\b(security\s+alert|new\s+sign-?in|verification\s+code|app\s+password|two-?factor|2-?step|password\s+changed|unusual\s+activity)\b/i },
];

// Paper mail worth a heads-up (owner, Dec 28: a Merrill check came by mail and the scan missed it). USPS Informed Delivery
// digests only show envelopes as images, so the helper asks Gmail (which reads text on those scans) which digests show these senders.
export const WATCHED_MAIL = [
  { term: "Merrill", kind: "bank" }, { term: "Bank of America", kind: "bank" }, { term: "OnePay", kind: "bank" },
  { term: "Choice Financial", kind: "bank" }, { term: "Kalshi", kind: "bank" }, { term: "DraftKings", kind: "bank" },
  { term: "Internal Revenue", kind: "bill" }, { term: "Department of the Treasury", kind: "bank" },
  { term: "Social Security", kind: "bank" }, { term: "Kansas Department of Revenue", kind: "bill" },
];
const isMailDigest = (m) => /informeddelivery\.usps\.com/i.test(String(m?.from ?? ""));

/** Mark USPS digests that show watched senders as actionable, with the senders in the subject. hits = { uid: [term] }. */
export function flagMailDigests(messages, hits = {}, watched = WATCHED_MAIL) {
  return messages.map((m) => {
    const found = isMailDigest(m) ? [...new Set(hits[String(m.uid)] ?? [])] : [];
    if (!found.length) return m;
    const kind = watched.find((w) => found.includes(w.term))?.kind ?? "bank";
    return { ...m, category: kind, categoryLabel: "Paper mail", actionable: true, mailFrom: found,
      subject: `Paper mail arriving from ${found.join(", ")} (USPS scan)`, digestSubject: m.subject };
  });
}

export function classifyEmail(m = {}) {
  const hay = `${m.from ?? ""} ${m.subject ?? ""}`;
  const matched = RULES.find((r) => r.re.test(hay));
  const amounts = [...String(m.subject ?? "").matchAll(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)/g)].map((x) => x[0].replace(/\s+/g, ""));
  return {
    ...m,
    category: matched?.kind ?? "other",
    categoryLabel: matched?.label ?? "General",
    amounts,
    actionable: Boolean(matched),
  };
}

export function runEmailHelper(payload, { pythonBin = "python3", helperPath = HELPER, timeoutMs = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(pythonBin, ["-I", helperPath], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => { proc.kill("SIGKILL"); reject(new Error("Email server timed out.")); }, timeoutMs);
    proc.stdout.on("data", (d) => { out += d; if (out.length > 512_000) proc.kill("SIGKILL"); });
    proc.stderr.on("data", (d) => { err += d; });
    proc.on("error", (e) => { clearTimeout(timer); reject(e); });
    proc.on("close", () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out)); }
      catch { reject(new Error((err || out || "Email helper failed.").trim().slice(0, 240))); }
    });
    proc.stdin.end(JSON.stringify(payload));
  });
}

export function createEmailTools(env = {}, { envFile = env.EMAIL_VAULT_FILE ?? DEFAULT_ENV, exec = runEmailHelper } = {}) {
  const owner = env.TAILSCALE_OWNER ?? "";
  let statusCache = { at: 0, data: null };

  const call = (payload) => exec({ envFile, ...payload });

  return async function handleEmail(req, res) {
    const url = new URL(req.url, "http://local");
    if (!url.pathname.startsWith("/local/email")) return false;
    const denied = codexAccessError(req, owner);
    if (denied) return json(res, 403, { ok: false, error: denied }), true;

    try {
      const p = url.pathname;
      if (p === "/local/email/status" && req.method === "GET") {
        const fresh = url.searchParams.get("fresh") === "1";
        if (!fresh && statusCache.data && Date.now() - statusCache.at < 30_000) {
          return json(res, 200, statusCache.data), true;
        }
        const data = await call({ action: "status" });
        if (data.ok) statusCache = { at: Date.now(), data };
        return json(res, data.ok ? 200 : data.configured === false ? 503 : 502, data), true;
      }

      if (p === "/local/email/inbox" && req.method === "GET") {
        const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit")) || 20));
        const unreadOnly = url.searchParams.get("unread") === "1";
        const days = url.searchParams.get("days") ? Math.max(1, Math.min(365, Number(url.searchParams.get("days")) || 14)) : null;
        const data = await call({ action: "inbox", limit, unreadOnly, ...(days ? { days } : {}) });
        if (data.ok && Array.isArray(data.messages)) data.messages = data.messages.map(classifyEmail);
        return json(res, data.ok ? 200 : 502, data), true;
      }

      if (p === "/local/email/search" && req.method === "GET") {
        const query = String(url.searchParams.get("q") ?? "").trim();
        if (!query) return json(res, 400, { ok: false, error: "Provide ?q= search text." }), true;
        const days = Math.max(1, Math.min(365, Number(url.searchParams.get("days")) || 90));
        const limit = Math.max(1, Math.min(40, Number(url.searchParams.get("limit")) || 20));
        const data = await call({ action: "search", query, days, limit });
        if (data.ok && Array.isArray(data.messages)) data.messages = data.messages.map(classifyEmail);
        return json(res, data.ok ? 200 : 502, data), true;
      }

      if (p === "/local/email/message" && req.method === "GET") {
        const uid = String(url.searchParams.get("uid") ?? "").trim();
        if (!/^\d+$/.test(uid)) return json(res, 400, { ok: false, error: "Provide numeric ?uid=." }), true;
        const data = await call({ action: "message", uid });
        if (data.ok && data.message) data.message = classifyEmail(data.message);
        return json(res, data.ok ? 200 : 404, data), true;
      }

      if (p === "/local/email/triage" && req.method === "GET") {
        const days = Math.max(1, Math.min(60, Number(url.searchParams.get("days")) || 14));
        const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit")) || 40));
        const data = await call({ action: "inbox", days, limit });
        if (!data.ok) return json(res, 502, data), true;
        let all = (data.messages ?? []).map(classifyEmail);
        if (all.some(isMailDigest)) {
          const mp = await call({ action: "mailpieces", terms: WATCHED_MAIL.map((w) => w.term), days: Math.min(days + 1, 30) }).catch(() => null);
          if (mp?.ok) all = flagMailDigests(all, mp.hits);
        }
        const items = all.filter((m) => m.actionable);
        const counts = { bill: 0, bank: 0, receipt: 0, security: 0 };
        for (const m of items) if (counts[m.category] !== undefined) counts[m.category]++;
        return json(res, 200, { ok: true, user: data.user, days, scanned: all.length, actionable: items.length, counts, items }), true;
      }

      if (p === "/local/email/send" && req.method === "POST") {
        const { to, subject, body, confirm = false } = await readBody(req);
        const cleanTo = String(to ?? "").trim();
        const cleanSub = String(subject ?? "").trim();
        const cleanBody = String(body ?? "").trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanTo) || !cleanSub || !cleanBody) {
          return json(res, 400, { ok: false, error: "Provide valid to, subject, and body." }), true;
        }
        if (confirm !== true) {
          return json(res, 200, {
            ok: true,
            preview: true,
            sent: false,
            to: cleanTo,
            subject: cleanSub.slice(0, 200),
            bodyPreview: cleanBody.slice(0, 400),
            next: "Re-send with confirm: true to send this email.",
          }), true;
        }
        const data = await call({ action: "send", to: cleanTo, subject: cleanSub, body: cleanBody });
        return json(res, data.ok ? 200 : 502, data), true;
      }

      return json(res, 404, { ok: false, error: "Unknown email route." }), true;
    } catch (e) {
      return json(res, e.status ?? 500, { ok: false, error: e.message }), true;
    }
  };
}
