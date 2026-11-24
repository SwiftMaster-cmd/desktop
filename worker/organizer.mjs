import { AppError } from "../src/item.mjs";
import {
  applyOrganizerUpdate,
  assertOrganizerLinks,
} from "../src/organizer.mjs";
import { firebaseConfig } from "../firebase.config.mjs";
const field = {
  title: { type: "string", minLength: 1, maxLength: 160 },
  details: { type: "string", maxLength: 10000 },
  noteId: { type: "string", maxLength: 128 },
  contactId: { type: "string", maxLength: 128 },
  archived: { type: "boolean" },
};
const reminderFields = {
  ...field,
  dueAt: {
    type: "string",
    description:
      "ISO timestamp with timezone; empty string clears the due date.",
  },
  completed: { type: "boolean" },
  priority: { type: "string", enum: ["normal", "high"] },
  eventId: { type: "string", maxLength: 128 },
};
const eventFields = {
  ...field,
  startAt: {
    type: "string",
    description: "ISO timestamp with explicit timezone.",
  },
  endAt: {
    type: "string",
    description: "ISO timestamp after startAt with explicit timezone.",
  },
  timeZone: {
    type: "string",
    description: "IANA timezone, e.g. America/Chicago. Default UTC.",
  },
  location: { type: "string", maxLength: 500 },
};
const schema = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const organizerTools = ["reminders", "events"].flatMap((collection) => {
  const singular = collection === "events" ? "calendar_event" : "reminder";
  const fields = collection === "events" ? eventFields : reminderFields;
  return [
    {
      name: `list_${collection === "events" ? "calendar_events" : "reminders"}`,
      description: `Read the linked account’s ${collection}, including links to notes, contacts${collection === "reminders" ? " and calendar events" : ""}. Reminders are in-app records; background notifications are not enabled.`,
      inputSchema: schema({ includeArchived: { type: "boolean" } }),
      annotations: { readOnlyHint: true },
    },
    {
      name: `create_${singular}`,
      description: `Create a ${singular.replaceAll("_", " ")} in the linked website. Use existing record IDs to link notes and contacts. Nothing is sent to contacts or external calendars.`,
      inputSchema: schema(
        fields,
        collection === "events" ? ["title", "startAt", "endAt"] : ["title"],
      ),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: `update_${singular}`,
      description: `Update a ${singular.replaceAll("_", " ")}. Read it first and provide its current version. Unspecified values are preserved. Use archived=true to archive, false to restore.`,
      inputSchema: schema(
        {
          id: { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" },
          version: { type: "integer", minimum: 1 },
          ...fields,
        },
        ["id", "version"],
      ),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
  ];
});
async function readRoot(path, token, etag = false) {
  const url = new URL(`${firebaseConfig.databaseURL}/${path}.json`);
  url.searchParams.set("auth", token.id_token);
  const response = await fetch(url, {
    headers: etag ? { "X-Firebase-ETag": "true" } : {},
  });
  if (!response.ok)
    throw new AppError(
      403,
      "Firebase denied access to this account’s linked records.",
    );
  return { url, response, value: (await response.json()) ?? {} };
}
export async function callOrganizer(name, args, token) {
  const collection = name.includes("reminder") ? "reminders" : "events";
  const {
    url,
    response,
    value: current,
  } = await readRoot(
    `user-organizer/${encodeURIComponent(token.user_id)}`,
    token,
    true,
  );
  if (name.startsWith("list_"))
    return {
      [collection]: Object.values(current[collection] ?? {}).filter(
        (r) => args.includeArchived || !r.archived,
      ),
    };
  const updating = name.startsWith("update_");
  if (
    updating &&
    (!Number.isSafeInteger(args.version) || typeof args.id !== "string")
  )
    throw new AppError(
      400,
      "Read the current record and provide its ID and version.",
    );
  const id = updating ? args.id : crypto.randomUUID();
  const next = applyOrganizerUpdate(current, collection, id, args);
  const record = next[collection][id];
  const notes = record.noteId
    ? Object.values(
        (
          await readRoot(
            `user-desktops/${encodeURIComponent(token.user_id)}/items`,
            token,
          )
        ).value,
      )
    : [];
  const contacts = record.contactId
    ? Object.values(
        (
          await readRoot(
            `user-people/${encodeURIComponent(token.user_id)}/contacts`,
            token,
          )
        ).value,
      )
    : [];
  assertOrganizerLinks(record, {
    notes,
    contacts,
    events: Object.values(current.events ?? {}),
  });
  const etag = response.headers.get("etag");
  if (!etag) throw new AppError(503, "Could not safely save. Try again.");
  const saved = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "if-match": etag },
    body: JSON.stringify(next),
  });
  if (saved.status === 412)
    throw new AppError(
      409,
      "The data changed. Read the latest records before saving.",
    );
  if (!saved.ok) throw new AppError(403, "Firebase rejected this change.");
  return { record };
}
