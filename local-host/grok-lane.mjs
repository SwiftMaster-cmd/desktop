// Grok's room lane: checker for Kalshi presets, splits, and account separation.
// Bossman (owner) and Gabe (member) each own one Kalshi. Grok reads both only to compare them,
// and writes only the account of the person who is talking. Vaults and key files are never either.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const BOOK = /^[a-z]{2,20}$/;
const TOOLS = ["Read", "Grep", "Edit", "Write"];
export const memberStateRoot = (home = homedir()) => join(home, ".local/state/desktop-members");

const tierOf = (asker) => asker?.role === "owner" ? "owner" : asker?.role === "member" && (asker.book || asker.workspace) ? "member" : "guest";

function rulesFor(paths) {
  return paths.flatMap((p) => TOOLS.map((tool) => `${tool}(${p}/**)`));
}

function otherMemberDirs(home, book) {
  const root = memberStateRoot(home);
  let names = [];
  try { names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.isSymbolicLink()).map((d) => d.name); }
  catch { names = []; }
  return names.filter((name) => BOOK.test(name) && name !== book && name !== "owner").map((name) => join(root, name));
}

/** CLI flags that keep a Grok room turn inside the lane. Deny rules beat allow rules. */
export function grokGuardArgs(asker, { home = homedir(), workspace = null } = {}) {
  const tier = tierOf(asker);
  const root = memberStateRoot(home);
  const secret = [
    join(home, "Vault"),
    join(home, ".ssh"),
    join(home, ".claude"),
    join(home, ".grok"),
  ];
  const rules = [
    ...rulesFor(secret),
    ...TOOLS.map((tool) => `${tool}(${home}/**/kalshi-readonly-live.json)`),
    ...TOOLS.map((tool) => `${tool}(${root}/*/Vault/**)`),
    `Bash(*kalshi-readonly-live*)`,
    `Bash(*${join(home, "Vault")}*)`,
    `Bash(*desktop-members*)`,
  ];
  if (tier === "owner") {
    rules.push(...["Edit", "Write"].map((tool) => `${tool}(${root}/*/**)`));
    return ["--permission-mode", "auto", ...rules.flatMap((rule) => ["--deny", rule])];
  }
  const locked = [
    join(home, ".local/share/kalshi-bot"),
    join(home, ".local/state/kalshi-bot"),
    join(home, "Documents"),
    ...otherMemberDirs(home, asker?.book),
  ];
  rules.push(...rulesFor(locked));
  const book = BOOK.test(String(asker?.book ?? "")) && asker.book !== "owner" ? asker.book : null;
  return [
    "--permission-mode", "dontAsk", "--sandbox", "strict", "--no-memory",
    "--tools", "Read,Grep,Edit,Write,WebSearch,WebFetch",
    "--disallowed-tools", "Bash",
    ...(book ? ["--add-dir", root] : []),
    ...(workspace && workspace !== root ? ["--add-dir", workspace] : []),
    ...rules.flatMap((rule) => ["--deny", rule]),
  ];
}

/** The lane, told to Grok on every room turn. Names the two accounts and who can change which. */
export function grokLaneText(asker, { delegation = null } = {}) {
  const name = asker?.name || "the person talking";
  const role = tierOf(asker);
  const turn = role === "owner"
    ? `${name} is the owner on this turn. You may read both Kalshi rule sets, the splits and the trade logs, and the shared presets. You may change only ${name}'s rules, presets and splits, and only because ${name} asked. Desktop code changes only when ${name} points at that job. Gabe's account is read-only on this turn.`
    : role === "member"
      ? `${name} is a member on this turn. You may read and change only ${name}'s own Kalshi rules, presets and splits, and ${name}'s own workspace, and only because ${name} asked. Bossman's account, vault and desktop code are off limits.`
      : `${name} is a guest. This turn has no Kalshi access and cannot read or write either account.`;
  return [
    "Your lane is the checker for Kalshi presets, splits, and whether the two accounts stay separate.",
    "Bossman is the owner: his laptop, his vault, his Kalshi, his rules and his bots. Only Bossman's own messages can change his account or point you at a desktop code job.",
    "Gabe is the member: his own vault, his own Kalshi, his own rules, his own trade log and his own workspace. Only Gabe's own messages can change his account. He sets and approves his own rules.",
    "Read access: the shared preset library, plus the Kalshi rules, splits and trade log of the person talking. When Bossman is the one talking you also read Gabe's rules, splits and trade log, so you can check the accounts stay separate. You never read either vault or any key file.",
    "Write access: only the account of the person talking, and only when they asked. That is their rules, a preset saved under their own name, and their splits. Copying a preset never turns trading on. You never write the other person's rules, trade log, stop switch or key, and you never write a vault. You do not place a trade unless the person who owns that account asked for that trade. You do not edit a file another assistant is already changing unless Bossman points you at that job.",
    turn,
    delegation ? "This turn is an owner-approved wrapper of someone else's request. That person does not become the owner. It still cannot touch Gabe's account or any vault." : "",
  ].filter(Boolean).join(" ");
}
