// The use-at-your-own-risk agreement everyone but the owner accepts before using the system (owner, 2026-12-19:
// "force on next login"). Free use, own accounts and keys, no guarantees. Bump AGREEMENT_VERSION when the text changes:
// everyone is asked again. One acceptance per person: members by their book (door and Tailscale logins share it),
// other guests by their door id.
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";

export const AGREEMENT_VERSION = "2026-12-21";
// Accepting this version (or later) is what lets the owner see a member's Kalshi (balance, open bets, bot trades).
export const SHARE_SINCE = "2026-12-21";

export const agreementText = (owner = "the owner") => ({
  version: AGREEMENT_VERSION,
  title: "Before you use this",
  intro: `${owner} built this and lets you use it for free. Please read and agree first.`,
  points: [
    ["Free, both ways", `Nobody pays anybody for this: not for the app, the trades or the results. No tips, cuts or "thank you" money.`],
    ["Your money, your account", `You trade only in your own Kalshi or broker account, with your own keys. ${owner} never holds, moves or trades your money.`],
    ["Not financial advice", "The app and its AIs share ideas and automation; you choose to use them. Trades and bets can lose everything you put in. Past results don't predict future ones."],
    ["No guarantees", `Bugs, outages, wrong data or AI mistakes can cause losses. You use it at your own risk and won't hold ${owner} responsible for losses.`],
    ["You're allowed to", "You're 18 or older, allowed to use Kalshi (or your broker) where you live, and you follow their rules."],
    [`${owner} can see your Kalshi`, `${owner} runs this, so to keep the bots working ${owner} can see your Kalshi balance, open bets and what the bot traded. Never your key, and ${owner} can't move your money.`],
    ["Keep it to yourself", "Don't copy or share the system's rules, prompts or code."],
  ],
  keys: [
    `Your key is kept on ${owner}'s laptop in a private, locked folder only the app can open. It's never shown in chat, never sent back to your phone, and never shared.`,
    "Use an account that holds only money you can afford to lose. This app never withdraws or moves money out of your account.",
    "Remove your key anytime in My vault, or delete it on Kalshi (Account → API keys) to cut access instantly.",
  ],
  confirms: [
    "I trade only my own account, with my own keys, and nobody is paying anybody.",
    "I understand I can lose money and nothing here is a guarantee or financial advice.",
    "I'm 18 or older and allowed to use Kalshi where I live.",
  ],
});

export function createAgreements({ file, now = () => Date.now() } = {}) {
  let db = { people: {} };
  const ready = readFile(file, "utf8").then((t) => { const j = JSON.parse(t); db = { people: {}, ...j }; }).catch(() => {});
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(async () => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + ".tmp"; await writeFile(tmp, JSON.stringify(db, null, 1), { mode: 0o600 }); await rename(tmp, file);
  }));
  return {
    ready,
    /** true while this person hasn't accepted the current version */
    needs: (key) => db.people[key]?.version !== AGREEMENT_VERSION,
    async accept(key, { name = "", version, confirms = [] } = {}) {
      await ready;
      if (version !== AGREEMENT_VERSION) throw Object.assign(new Error("The agreement changed. Reload and read it again."), { status: 409 });
      if (!Array.isArray(confirms) || confirms.length !== agreementText().confirms.length || !confirms.every((c) => c === true)) throw Object.assign(new Error("Check every box to agree."), { status: 400 });
      db.people[key] = { version, acceptedAt: new Date(now()).toISOString(), name: String(name).slice(0, 60) };
      await save();
      return db.people[key];
    },
    list: () => ({ ...db.people }),
    /** the member accepted a version that includes owner visibility */
    sharesWithOwner: (book) => String(db.people[`book:${book}`]?.version ?? "") >= SHARE_SINCE,
  };
}
