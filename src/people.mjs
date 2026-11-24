import definition from "../config/harvest.json" with { type: "json" };
import { AppError } from "./item.mjs";
export const harvest = definition;
const text = (value, max, label, required = false) => {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (required && !value.trim())
  )
    throw new AppError(
      400,
      `${label} ${required ? "is required and " : ""}must be at most ${max} characters.`,
    );
  return value.trim();
};
export function emptyQualities() {
  return Object.fromEntries(
    harvest.qualities.map((q) => [
      q.id,
      { canFind: false, haveFound: false, notes: "", lastObservedAt: null },
    ]),
  );
}
export function normalizePerson(input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new AppError(400, "Choose a contact.");
  const qualities = {};
  if (
    input.qualities &&
    (typeof input.qualities !== "object" ||
      Array.isArray(input.qualities) ||
      Object.keys(input.qualities).some(
        (k) => !harvest.qualities.some((q) => q.id === k),
      ))
  )
    throw new AppError(400, "Unknown Harvest quality.");
  for (const q of harvest.qualities) {
    const v = input.qualities?.[q.id] ?? emptyQualities()[q.id];
    if (
      !v ||
      typeof v.canFind !== "boolean" ||
      typeof v.haveFound !== "boolean"
    )
      throw new AppError(
        400,
        "Harvest checkpoints must be checked or unchecked.",
      );
    if (v.haveFound && !v.canFind)
      throw new AppError(400, "Have found also requires Can find.");
    const lastObservedAt = v.lastObservedAt ?? null;
    if (
      lastObservedAt !== null &&
      (typeof lastObservedAt !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(lastObservedAt) ||
        Number.isNaN(Date.parse(lastObservedAt)))
    )
      throw new AppError(400, "Invalid observation date.");
    qualities[q.id] = {
      canFind: v.canFind,
      haveFound: v.haveFound,
      notes: text(v.notes ?? "", 4000, "Reflection notes"),
      lastObservedAt,
    };
  }
  return {
    displayName: text(input.displayName, 160, "Contact name", true),
    email: text(input.email ?? "", 254, "Email"),
    phone: text(input.phone ?? "", 80, "Phone"),
    qualities,
  };
}
const unescapeVcard = (s) =>
  s.replace(/\\([nN,;\\])/g, (_, c) => (/[nN]/.test(c) ? "\n" : c));
export function parseVcard(source) {
  if (typeof source !== "string" || source.length > 5_000_000)
    throw new AppError(400, "Use a vCard file up to 5 MB.");
  const lines = source
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split(/\n/);
  const contacts = [];
  let card = null;
  for (const line of lines) {
    if (line.trim().toUpperCase() === "BEGIN:VCARD") {
      if (card) throw new AppError(400, "This vCard file is malformed.");
      card = { displayName: "", email: "", phone: "", sourceUid: "" };
      continue;
    }
    if (line.trim().toUpperCase() === "END:VCARD") {
      if (!card) throw new AppError(400, "This vCard file is malformed.");
      if (!card.displayName)
        card.displayName = card.fallbackName || card.email || card.phone;
      if (card.displayName) {
        contacts.push({ ...normalizePerson(card), sourceUid: card.sourceUid });
      }
      card = null;
      continue;
    }
    if (!card) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon);
    const name = field.split(";")[0].split(".").pop().toUpperCase();
    const value = unescapeVcard(line.slice(colon + 1)).trim();
    if (
      /ENCODING=(QUOTED-PRINTABLE|BASE64)/i.test(field) &&
      ["FN", "N", "EMAIL", "TEL"].includes(name)
    )
      throw new AppError(
        400,
        "Export a fresh vCard from Apple Contacts. Legacy encoded contacts are not supported.",
      );
    if (name === "FN") card.displayName = value;
    if (name === "N")
      card.fallbackName = line
        .slice(colon + 1)
        .split(/(?<!\\);/)
        .slice(0, 5)
        .map(unescapeVcard)
        .filter(Boolean)
        .reverse()
        .join(" ");
    if (name === "EMAIL" && !card.email)
      card.email = value.replace(/^mailto:/i, "");
    if (name === "TEL" && !card.phone) card.phone = value.replace(/^tel:/i, "");
    if (name === "UID") card.sourceUid = value;
  }
  if (card) throw new AppError(400, "This vCard file is incomplete.");
  if (!contacts.length)
    throw new AppError(400, "No named contacts were found in this vCard file.");
  if (contacts.length > 500)
    throw new AppError(
      400,
      "Import up to 500 contacts at a time. Export a smaller selection from Apple Contacts.",
    );
  return contacts;
}
export function personIdentity(person) {
  return (
    person.sourceUid ||
    [
      person.displayName.toLowerCase(),
      person.email.toLowerCase(),
      person.phone.replace(/[^\d+]/g, ""),
    ].join("|")
  );
}
export async function contactImportId(person) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(personIdentity(person)),
  );
  return (
    "contact_" +
    Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 40)
  );
}
export function applyPersonUpdate(current, id, body) {
  const old = current.contacts?.[id];
  if (old && old.version !== body.version)
    throw new AppError(
      409,
      "This contact changed in another window. Reload before saving.",
    );
  if (!old && body.version !== undefined)
    throw new AppError(404, "This contact no longer exists.");
  const normalized = normalizePerson(body);
  const now = new Date().toISOString();
  const person = {
    ...normalized,
    id,
    contactId: id,
    createdAt: old?.createdAt ?? now,
    updatedAt: now,
    version: (old?.version ?? 0) + 1,
  };
  return { ...current, contacts: { ...current.contacts, [id]: person } };
}

export function qualityDefinitions(current = {}) {
  return harvest.qualities.map((q) => ({
    ...q,
    version: 0,
    ...current.qualityDefinitions?.[q.id],
    id: q.id,
  }));
}
export function updateQualityDefinition(current, body) {
  const old = qualityDefinitions(current).find((q) => q.id === body.quality);
  if (!old) throw new AppError(400, "Unknown Harvest quality.");
  if (!Number.isSafeInteger(body.version) || body.version !== old.version)
    throw new AppError(
      409,
      "Read the current Harvest form before editing its definition.",
    );
  const next = {
    id: old.id,
    name: text(body.name ?? old.name, 160, "Quality name", true),
    cultivateThrough: text(
      body.cultivateThrough ?? old.cultivateThrough,
      1000,
      "Cultivation description",
      true,
    ),
    reflectionPrompt: text(
      body.reflectionPrompt ?? old.reflectionPrompt,
      1000,
      "Reflection prompt",
      true,
    ),
    version: old.version + 1,
    updatedAt: new Date().toISOString(),
  };
  return {
    ...current,
    qualityDefinitions: { ...current.qualityDefinitions, [old.id]: next },
  };
}
