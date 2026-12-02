import { eventOccursOnDay } from "../src/organizer.mjs";
import { notificationControl, syncReminderSchedule } from "./notifications.mjs";
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const localTime = (value) => {
  if (!value) return "";
  const d = new Date(value);
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const dateKey = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
export function mountOrganizer({
  api,
  toast,
  getNotes,
  openNote,
  openContact,
  navigate,
}) {
  const root = document.querySelector("#organizer-screen");
  let relatedGeneration = 0;
  let data = { reminders: [], events: [] },
    contacts = [],
    view = "",
    epoch = 0,
    loading = false,
    selectedDay = dateKey(new Date()),
    month = new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    filter = "open";
  let monthOpen = false;
  const toolbar = el("div", "people-toolbar");
  const add = el("button", "button primary", "New reminder");
  const refresh = el("button", "button secondary", "Refresh");
  const exportButton = el(
    "button",
    "button subtle",
    "Export Reminders & Calendar",
  );
  const actionOptions = el("details", "tool-options");
  actionOptions.append(el("summary", "", "Options"));
  const optionBody = el("div", "tool-options-body");
  optionBody.append(refresh, exportButton);
  actionOptions.append(optionBody);
  const sourceChip=el("span","source-chip","Desktop");sourceChip.title="Saved to your desktop. Apple/iCloud sync is not connected.";
  toolbar.append(add,sourceChip,actionOptions);
  const connectionNote = el(
    "p",
    "people-help",
    "Desktop planner. Apple/iCloud sync is not connected.",
  );
  optionBody.append(
    connectionNote,
    notificationControl({ toast }),
  );
  const status = el("p", "people-status");
  status.setAttribute("role", "status");
  const content = el("div");
  root.append(toolbar, status, content);
  const dialog = el("dialog", "organizer-dialog");
  dialog.setAttribute("aria-labelledby", "organizer-dialog-title");
  const form = el("form");
  const heading = el("h2", "", "New reminder");
  heading.id = "organizer-dialog-title";
  const close = el("button", "icon-button", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close planner editor");
  const header = el("div", "dialog-header");
  header.append(heading, close);
  form.append(header);
  const fields = {};
  let editing = null,
    collection = "reminders",
    baseline = "",
    saving = false;
  function input(name, label, type = "text", max) {
    const wrap = el("label", "organizer-field", label);
    const control = el(
      type === "textarea" ? "textarea" : type === "select" ? "select" : "input",
    );
    if (!["textarea", "select"].includes(type)) control.type = type;
    if (max) control.maxLength = max;
    control.name = name;
    control.id = `organizer-${name}`;
    wrap.htmlFor = control.id;
    wrap.append(control);
    form.append(wrap);
    fields[name] = control;
    return control;
  }
  input("title", "Title", "text", 160).required = true;
  input("details", "Details", "textarea", 10000).rows = 4;
  input("dueAt", "Due date & time (optional)", "datetime-local");
  input("startAt", "Starts", "datetime-local");
  input("endAt", "Ends", "datetime-local");
  input("location", "Location", "text", 500);
  const priority = input("priority", "Priority", "select");
  for (const v of ["normal", "high"]) {
    const o = el("option", "", v === "high" ? "High" : "Normal");
    o.value = v;
    priority.append(o);
  }
  input("completed", "Completed", "checkbox");
  input("noteId", "Linked note", "select");
  input("contactId", "Linked contact", "select");
  input("eventId", "Linked calendar event", "select");
  const timezone = el(
    "p",
    "muted",
    `Times shown in ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`,
  );
  form.append(timezone);
  const editorMore = el("details", "editor-more");
  editorMore.append(el("summary", "", "Details & linked records"));
  for (const key of [
    "details",
    "priority",
    "noteId",
    "contactId",
    "eventId",
    "location",
  ])
    editorMore.append(fields[key].parentElement);
  editorMore.append(timezone);
  form.append(editorMore);
  const error = el("p", "form-error");
  error.setAttribute("role", "alert");
  const actions = el("div", "settings-actions");
  const save = el("button", "button primary", "Save");
  save.type = "submit";
  const archive = el("button", "button secondary", "Archive");
  archive.type = "button";
  actions.append(save, archive);
  form.append(error, actions);
  dialog.append(form);
  document.body.append(dialog);
  const displayTime = (value) =>
    value
      ? new Date(value).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "No due date";
  function options(field, rows, label, selected) {
    field.replaceChildren();
    const empty = el("option", "", "None");
    empty.value = "";
    field.append(empty);
    for (const r of rows) {
      const o = el("option", "", label(r));
      o.value = r.id;
      field.append(o);
    }
    if (selected && !rows.some((r) => r.id === selected)) {
      const o = el("option", "", "Linked record unavailable");
      o.value = selected;
      field.append(o);
    }
    field.value = selected ?? "";
  }
  function draft() {
    const r = {
      title: fields.title.value,
      details: fields.details.value,
      noteId: fields.noteId.value,
      contactId: fields.contactId.value,
    };
    if (collection === "reminders")
      return {
        ...r,
        dueAt: fields.dueAt.value
          ? new Date(fields.dueAt.value).toISOString()
          : "",
        completed: fields.completed.checked,
        priority: fields.priority.value,
        eventId: fields.eventId.value,
      };
    return {
      ...r,
      startAt: fields.startAt.value
        ? new Date(fields.startAt.value).toISOString()
        : "",
      endAt: fields.endAt.value
        ? new Date(fields.endAt.value).toISOString()
        : "",
      location: fields.location.value,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
  function discard() {
    try {
      return (
        JSON.stringify(draft()) === baseline ||
        window.confirm("Discard unsaved changes?")
      );
    } catch {
      return window.confirm("Discard unsaved changes?");
    }
  }
  function edit(which, record = null) {
    collection = which;
    editing = record;
    error.textContent = "";
    editorMore.open = false;
    heading.textContent = `${record ? "Edit" : "New"} ${which === "events" ? "calendar event" : "reminder"}`;
    for (const k of ["title", "details", "location"])
      fields[k].value = record?.[k] ?? "";
    fields.dueAt.value = localTime(record?.dueAt);
    fields.startAt.value = record?.startAt
      ? localTime(record.startAt)
      : `${selectedDay}T09:00`;
    fields.endAt.value = record?.endAt
      ? localTime(record.endAt)
      : `${selectedDay}T10:00`;
    fields.completed.checked = record?.completed ?? false;
    fields.priority.value = record?.priority ?? "normal";
    for (const k of ["dueAt", "completed", "priority", "eventId"])
      fields[k].parentElement.hidden = which !== "reminders";
    for (const k of ["startAt", "endAt", "location"]) {
      fields[k].parentElement.hidden = which !== "events";
      fields[k].required = which === "events" && k !== "location";
    }
    options(
      fields.noteId,
      getNotes().filter((n) => n.kind === "note" && !n.archived),
      (n) => n.title,
      record?.noteId,
    );
    options(
      fields.contactId,
      contacts,
      (c) => c.displayName,
      record?.contactId,
    );
    options(
      fields.eventId,
      data.events.filter((e) => !e.archived),
      (e) => e.title,
      record?.eventId,
    );
    archive.hidden = !record;
    archive.textContent = record?.archived ? "Restore" : "Archive";
    baseline = JSON.stringify(draft());
    dialog.showModal();
    fields.title.focus();
  }
  async function mutate(which, record, patch) {
    const generation = epoch;
    const result = await api(`/api/${which}${record ? "/" + record.id : ""}`, {
      method: record ? "PUT" : "POST",
      body: JSON.stringify({
        ...patch,
        ...(record ? { version: record.version } : {}),
      }),
    });
    if (generation !== epoch)
      throw new Error("Your session changed. Reopen the tool.");
    data[which] = data[which].filter((r) => r.id !== result.record.id);
    data[which].push(result.record);
    render();
    return result.record;
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (saving || !form.reportValidity()) return;
    saving = true;
    save.disabled = true;
    archive.disabled = true;
    try {
      await mutate(collection, editing, draft());
      dialog.close();
      toast("Saved.");
    } catch (e) {
      error.textContent = e.message;
    } finally {
      saving = false;
      save.disabled = false;
      archive.disabled = false;
    }
  };
  archive.onclick = async () => {
    if (saving) return;
    saving = true;
    archive.disabled = true;
    try {
      await mutate(collection, editing, { archived: !editing.archived });
      dialog.close();
      toast(editing.archived ? "Restored." : "Archived.");
    } catch (e) {
      error.textContent = e.message;
    } finally {
      saving = false;
      archive.disabled = false;
    }
  };
  close.onclick = () => {
    if (!saving && discard()) dialog.close();
  };
  dialog.addEventListener("cancel", (event) => {
    if (saving || !discard()) event.preventDefault();
  });
  function linkButton(text, action) {
    const b = el("button", "button subtle", text);
    b.type = "button";
    b.onclick = action;
    return b;
  }
  function recordCard(which, r) {
    const card = el("article", "organizer-record");
    const top = el("div", "organizer-record-top");
    if (which === "reminders") {
      const check = el("input");
      check.type = "checkbox";
      check.checked = r.completed;
      check.setAttribute(
        "aria-label",
        `Mark ${r.title} ${r.completed ? "incomplete" : "complete"}`,
      );
      check.onchange = async () => {
        check.disabled = true;
        try {
          await mutate(which, r, { completed: check.checked });
        } catch (e) {
          check.checked = r.completed;
          status.textContent = e.message;
        } finally {
          check.disabled = false;
        }
      };
      top.append(check);
    }
    const title = el("button", "record-title", r.title);
    title.onclick = () => {
      disclosure.open = !disclosure.open;
    };
    top.append(title);
    card.append(top);
    const due =
      which === "events"
        ? `${displayTime(r.startAt)} – ${displayTime(r.endAt)}`
        : displayTime(r.dueAt);
    const info = el(
      "p",
      "muted",
      `${r.archived ? "Archived · " : ""}${r.priority === "high" ? "High priority · " : ""}${due}`,
    );
    if (
      which === "reminders" &&
      !r.completed &&
      r.dueAt &&
      new Date(r.dueAt) < new Date()
    )
      info.classList.add("overdue");
    card.append(info);
    if (r.location) card.append(el("p", "record-location", r.location));
    const disclosure = el("details", "record-disclosure");
    const detailSummary = el("summary", "", "View details");
    disclosure.append(detailSummary);
    if (r.details) disclosure.append(el("p", "record-details", r.details));
    const editButton = el("button", "button secondary", "Edit");
    editButton.type = "button";
    editButton.onclick = () => edit(which, r);
    disclosure.append(editButton);
    const links = el("div", "record-links");
    if (r.noteId) {
      const note = getNotes().find((n) => n.id === r.noteId);
      links.append(
        linkButton(`Note: ${note?.title ?? "unavailable"}`, () =>
          openNote(r.noteId),
        ),
      );
    }
    if (r.contactId) {
      const contact = contacts.find((c) => c.id === r.contactId);
      links.append(
        linkButton(`Contact: ${contact?.displayName ?? "unavailable"}`, () =>
          openContact(r.contactId),
        ),
      );
    }
    if (r.eventId) {
      const event = data.events.find((e) => e.id === r.eventId);
      links.append(
        linkButton(`Event: ${event?.title ?? "unavailable"}`, () => {
          navigate("calendar");
          if (event) edit("events", event);
        }),
      );
    }
    if (which === "events")
      for (const reminder of data.reminders.filter(
        (x) => x.eventId === r.id && !x.archived,
      ))
        links.append(
          linkButton(`Reminder: ${reminder.title}`, () => {
            navigate("reminders");
            edit("reminders", reminder);
          }),
        );
    disclosure.append(links);
    card.append(disclosure);
    return card;
  }
  function render() {
    content.replaceChildren();
    const isCalendar = view === "calendar";
    add.textContent = isCalendar ? "New event" : "New reminder";
    const filterSelect = el("select");
    filterSelect.setAttribute("aria-label", "Record filter");
    for (const [v, label] of isCalendar
      ? [
          ["open", "Active events"],
          ["archived", "Archived"],
        ]
      : [
          ["open", "Open reminders"],
          ["completed", "Completed reminders"],
          ["archived", "Archived"],
        ]) {
      const o = el("option", "", label);
      o.value = v;
      filterSelect.append(o);
    }
    filterSelect.value = filter;
    filterSelect.onchange = () => {
      filter = filterSelect.value;
      render();
    };
    content.append(filterSelect);
    if (isCalendar) {
      const calendarPicker = el("details", "calendar-picker");
      calendarPicker.open = monthOpen;
      calendarPicker.append(
        el(
          "summary",
          "",
          new Date(selectedDay + "T12:00").toLocaleDateString(undefined, {
            weekday: "short",
            month: "short",
            day: "numeric",
          }) + " · Choose date",
        ),
      );
      calendarPicker.addEventListener("toggle", () => {
        if (calendarPicker.isConnected) monthOpen = calendarPicker.open;
      });
      const controls = el("div", "calendar-controls");
      const prev = el("button", "button secondary", "Previous month"),
        next = el("button", "button secondary", "Next month"),
        today = el("button", "button subtle", "Today");
      prev.onclick = () => {
        monthOpen = true;
        month = new Date(month.getFullYear(), month.getMonth() - 1, 1);
        selectedDay = dateKey(month);
        render();
      };
      next.onclick = () => {
        monthOpen = true;
        month = new Date(month.getFullYear(), month.getMonth() + 1, 1);
        selectedDay = dateKey(month);
        render();
      };
      today.onclick = () => {
        month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
        selectedDay = dateKey(new Date());
        render();
      };
      controls.append(
        prev,
        el(
          "h2",
          "",
          month.toLocaleDateString(undefined, {
            month: "long",
            year: "numeric",
          }),
        ),
        next,
        today,
      );
      calendarPicker.append(controls);
      const grid = el("div", "calendar-grid");
      for (const day of ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"])
        grid.append(el("span", "calendar-weekday", day));
      for (let i = 0; i < month.getDay(); i++) grid.append(el("span"));
      const total = new Date(
        month.getFullYear(),
        month.getMonth() + 1,
        0,
      ).getDate();
      for (let day = 1; day <= total; day++) {
        const key = dateKey(
          new Date(month.getFullYear(), month.getMonth(), day),
        );
        const count = data.events.filter(
          (e) => !e.archived && eventOccursOnDay(e, key),
        ).length;
        const b = el(
          "button",
          `calendar-day${selectedDay === key ? " selected" : ""}`,
          String(day),
        );
        b.setAttribute(
          "aria-label",
          `${key}${count ? `, ${count} events` : ""}`,
        );
        b.setAttribute("aria-pressed", String(selectedDay === key));
        if (count) b.append(el("span", "event-dot", "•"));
        b.onclick = () => {
          monthOpen = false;
          selectedDay = key;
          render();
        };
        grid.append(b);
      }
      calendarPicker.append(grid);
      content.append(
        calendarPicker,
        el(
          "h3",
          "",
          new Date(selectedDay + "T12:00").toLocaleDateString(undefined, {
            weekday: "long",
            month: "long",
            day: "numeric",
          }),
        ),
      );
    }
    const which = isCalendar ? "events" : "reminders";
    let rows = data[which].filter((r) =>
      filter === "archived" ? r.archived : !r.archived,
    );
    if (!isCalendar)
      rows = rows.filter(
        (r) =>
          filter === "archived" || r.completed === (filter === "completed"),
      );
    else rows = rows.filter((r) => eventOccursOnDay(r, selectedDay));
    rows.sort((a, b) =>
      String(a.startAt ?? a.dueAt ?? "9999").localeCompare(
        String(b.startAt ?? b.dueAt ?? "9999"),
      ),
    );
    const list = el("div", "organizer-list");
    for (const row of rows) list.append(recordCard(which, row));
    if (!rows.length)
      list.append(
        el(
          "p",
          "muted",
          isCalendar ? "No events on this day." : "No reminders in this view.",
        ),
      );
    content.append(list);
    status.textContent = isCalendar
      ? `${rows.length} ${rows.length === 1 ? "event" : "events"} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`
      : `${data.reminders.filter((r) => !r.archived && !r.completed).length} open · ${data.reminders.filter((r) => !r.archived && !r.completed && r.dueAt && new Date(r.dueAt) < new Date()).length} overdue`;
  }
  async function load() {
    if (loading) return;
    loading = true;
    const generation = epoch;
    refresh.disabled = true;
    status.textContent = "Loading…";
    try {
      const [records, people] = await Promise.all([
        api("/api/organizer"),
        api("/api/contacts"),
      ]);
      if (generation !== epoch) return;
      data = records;
      contacts = people.contacts;
      render();
      // Keep the laptop's notification schedule in step with what's open here.
      syncReminderSchedule(data.reminders ?? []).catch(() => {});
      // Opened from a notification: show that reminder.
      const wanted = new URL(location.href).searchParams.get("reminder");
      if (wanted) { const rec = data.reminders?.find((x) => x.id === wanted); const url = new URL(location.href); url.searchParams.delete("reminder"); history.replaceState(history.state, "", url); if (rec) edit("reminders", rec); }
    } catch (e) {
      if (generation === epoch) status.textContent = e.message;
    } finally {
      if (generation === epoch) {
        loading = false;
        refresh.disabled = false;
      }
    }
  }
  add.onclick = () => edit(view === "calendar" ? "events" : "reminders");
  refresh.onclick = load;
  exportButton.onclick = () => {
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            { format: "desktop-organizer", version: 1, ...data },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
    );
    const a = el("a");
    a.href = url;
    a.download = "reminders-and-calendar.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const timer = setInterval(() => {
    if (
      ["reminders", "calendar"].includes(view) &&
      !document.hidden &&
      !dialog.open
    )
      load();
  }, 15000);
  return {
    create() {
      add.click();
    },
    setView(next) {
      const changed = view !== next;
      view = next;
      root.hidden = !["reminders", "calendar"].includes(view);
      if (!root.hidden && changed) {
        filter = "open";
        load();
      }
    },
    lock() {
      relatedGeneration++;
      epoch++;
      loading = false;
      view = "";
      data = { reminders: [], events: [] };
      contacts = [];
      dialog.close();
      content.replaceChildren();
    },
    async relatedNote(noteId, target, {dialog:sourceDialog = document.querySelector("#editor"), beforeNavigate} = {}) {
      const generation = ++relatedGeneration;
      target.replaceChildren();
      try {
        const result = await api("/api/organizer");
        if (
          generation !== relatedGeneration ||
          !sourceDialog.open
        )
          return;
        for (const which of ["reminders", "events"])
          for (const record of result[which].filter(
            (r) => r.noteId === noteId && !r.archived,
          )) {
            target.append(
              linkButton(
                `${which === "events" ? "Event" : "Reminder"}: ${record.title}`,
                () => {
                  if (beforeNavigate) beforeNavigate();
                  else {
                    if (!discardNoteEditor()) return;
                    sourceDialog.close();
                  }
                  navigate(which === "events" ? "calendar" : "reminders");
                },
              ),
            );
          }
      } catch {}
    },
  };
  function discardNoteEditor() {
    return window.confirm(
      "Open the linked tool? Save any note changes before leaving.",
    );
  }
}
