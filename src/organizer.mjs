import { AppError } from "./item.mjs";
export const organizerCollections = ["reminders", "events"];
const str = (value, max, label, required = false) => {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (required && !value.trim())
  )
    throw new AppError(
      400,
      `${label} must contain ${required ? "1–" : "0–"}${max} characters.`,
    );
  return value.trim();
};
const link = (value) => {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value))
    throw new AppError(400, "Choose a valid linked record.");
  return value;
};
function timestamp(value, required = false) {
  if (!required && (value === undefined || value === "")) return "";
  if (
    typeof value !== "string" ||
    !/(Z|[+-]\d{2}:\d{2})$/.test(value) ||
    Number.isNaN(Date.parse(value))
  )
    throw new AppError(400, "Use a complete date and time with a timezone.");
  return new Date(value).toISOString();
}
export function normalizeOrganizer(collection, body) {
  if (
    !organizerCollections.includes(collection) ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  )
    throw new AppError(400, "Choose a reminder or calendar event.");
  if (body.archived !== undefined && typeof body.archived !== "boolean")
    throw new AppError(400, "Archived must be true or false.");
  const common = {
    title: str(body.title, 160, "Title", true),
    details: str(body.details ?? "", 10000, "Details"),
    noteId: link(body.noteId),
    contactId: link(body.contactId),
    archived: body.archived ?? false,
  };
  if (collection === "reminders") {
    if (body.completed !== undefined && typeof body.completed !== "boolean")
      throw new AppError(400, "Completed must be true or false.");
    if (
      body.priority !== undefined &&
      !["normal", "high"].includes(body.priority)
    )
      throw new AppError(400, "Choose normal or high priority.");
    return {
      ...common,
      dueAt: timestamp(body.dueAt),
      completed: body.completed ?? false,
      priority: body.priority ?? "normal",
      eventId: link(body.eventId),
    };
  }
  const startAt = timestamp(body.startAt, true),
    endAt = timestamp(body.endAt, true);
  if (endAt <= startAt)
    throw new AppError(400, "The event must end after it starts.");
  const timeZone = str(body.timeZone ?? "UTC", 80, "Timezone", true);
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format();
  } catch {
    throw new AppError(
      400,
      "Use a valid IANA timezone, such as America/Chicago.",
    );
  }
  return {
    ...common,
    startAt,
    endAt,
    timeZone,
    location: str(body.location ?? "", 500, "Location"),
  };
}
export function applyOrganizerUpdate(current, collection, id, patch) {
  if (
    !organizerCollections.includes(collection) ||
    typeof id !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(id)
  )
    throw new AppError(400, "Invalid record.");
  const old = Object.hasOwn(current[collection] ?? {}, id)
    ? current[collection][id]
    : null;
  if (old && patch.version !== old.version)
    throw new AppError(409, "This record changed. Reload before saving.");
  if (!old && patch.version !== undefined)
    throw new AppError(404, "Record not found.");
  const now = new Date().toISOString();
  const record = {
    ...normalizeOrganizer(collection, { ...old, ...patch }),
    id,
    version: (old?.version ?? 0) + 1,
    createdAt: old?.createdAt ?? now,
    updatedAt: now,
  };
  return { ...current, [collection]: { ...current[collection], [id]: record } };
}
export function assertOrganizerLinks(
  record,
  { notes = [], contacts = [], events = [] },
) {
  if (
    record.noteId &&
    !notes.some(
      (n) => n.id === record.noteId && n.kind === "note" && !n.archived,
    )
  )
    throw new AppError(400, "The linked note is unavailable in this account.");
  if (record.contactId && !contacts.some((c) => c.id === record.contactId))
    throw new AppError(
      400,
      "The linked contact is unavailable in this account.",
    );
  if (
    record.eventId &&
    !events.some((e) => e.id === record.eventId && !e.archived)
  )
    throw new AppError(
      400,
      "The linked calendar event is unavailable in this account.",
    );
}

export function eventOccursOnDay(event, day) {
  const start = new Date(`${day}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return new Date(event.startAt) < end && new Date(event.endAt) > start;
}
