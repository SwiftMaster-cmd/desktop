import {
  harvest,
  emptyQualities,
  parseVcard,
  normalizePerson,
} from "../src/people.mjs";
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
export function mountPeople({ api, toast }) {
  const root = document.querySelector("#people-tool");
  let definitions = harvest.qualities;
  let contacts = [],
    selected = null,
    dirty = false,
    active = false,
    view = "contacts",
    loaded = false,
    loading = false,
    saving = false,
    pending = [],
    epoch = 0;
  let detailOpen = false;
  const header = el("div", "people-toolbar");
  const picker = el("select");
  picker.setAttribute("aria-label", "Choose a contact");
  const add = el("button", "button secondary", "New contact");
  add.type = "button";
  const importButton = el(
    "button",
    "button secondary",
    "Import iPhone / iCloud contacts",
  );
  importButton.type = "button";
  const reload = el("button", "button subtle", "Reload contacts");
  reload.type = "button";
  const exportButton = el(
    "button",
    "button subtle",
    "Export Contacts & Harvest",
  );
  exportButton.type = "button";
  const file = el("input");
  file.type = "file";
  file.accept = ".vcf,.vcard,text/vcard,text/x-vcard";
  file.hidden = true;
  const options = el("details", "tool-options");
  options.append(el("summary", "", "Options"));
  const optionBody = el("div", "tool-options-body");
  optionBody.append(importButton, reload, exportButton);
  options.append(optionBody);
  header.append(picker, add, options, file);
  const help = el(
    "p",
    "people-help",
    "Export selected contacts from Apple Contacts as a vCard (.vcf), then import them here. Imports add a copy; they do not continuously sync with iCloud.",
  );
  const apple = el("a", "", "Apple’s export instructions");
  apple.href =
    "https://support.apple.com/guide/icloud/import-export-and-print-contacts-mmfba748b2/icloud";
  apple.target = "_blank";
  apple.rel = "noopener";
  help.append(" ", apple);
  const status = el("p", "people-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const review = el("section", "contact-review");
  review.hidden = true;
  const form = el("form", "people-form");
  const fields = el("div", "contact-fields");
  const inputs = {};
  for (const [name, label, type, max] of [
    ["displayName", "Contact name", "text", 160],
    ["email", "Email", "email", 254],
    ["phone", "Phone", "tel", 80],
  ]) {
    const wrap = el("label", "", label);
    const input = el("input");
    input.type = type;
    input.maxLength = max;
    input.required = name === "displayName";
    input.name = name;
    wrap.append(input);
    fields.append(wrap);
    inputs[name] = input;
  }
  const intro = el("details", "harvest-intro");
  intro.append(el("summary", "", "About Harvest"));
  intro.append(
    el("h2", "", harvest.tool.name),
    el("p", "", harvest.tool.description),
    el("p", "", harvest.tool.principle),
    el(
      "p",
      "people-help",
      "These are your personal experiences, not ratings of another person. An unchecked box means not yet recorded. Not every person needs to embody every quality.",
    ),
  );
  const qualityGrid = el("div", "harvest-grid");
  const checks = {};
  for (const q of harvest.qualities) {
    const card = el("details", "quality-card");
    const qualitySummary = el("summary", "quality-heading");
    qualitySummary.append(
      el("strong", "quality-name", q.name),
      el("span", "quality-summary", "Not recorded"),
    );
    card.append(qualitySummary);
    card.dataset.qualityId = q.id;
    card.append(
      el("p", "quality-prompt", q.reflectionPrompt),
      el("p", "quality-cultivate", `Cultivate through: ${q.cultivateThrough}`),
    );
    const row = el("div", "quality-checkpoints");
    checks[q.id] = {};
    for (const point of harvest.checkpoints) {
      const label = el("label");
      const checkbox = el("input");
      checkbox.type = "checkbox";
      checkbox.setAttribute("aria-label", `${q.name}: ${point.label}`);
      label.title = point.description;
      label.append(checkbox, el("span", "", point.label));
      row.append(label);
      checks[q.id][point.id] = checkbox;
      checkbox.addEventListener("change", () => {
        if (point.id === "haveFound" && checkbox.checked)
          checks[q.id].canFind.checked = true;
        if (point.id === "canFind" && !checkbox.checked)
          checks[q.id].haveFound.checked = false;
        updateQualitySummary(q.id);
      });
    }
    const detail = el("details");
    const summary = el("summary", "", "Reflection notes");
    const notes = el("textarea");
    notes.rows = 3;
    notes.maxLength = 4000;
    notes.setAttribute("aria-label", `${q.name} reflection notes`);
    notes.addEventListener("input", () => updateQualitySummary(q.id));
    detail.append(summary, notes);
    checks[q.id].notes = notes;
    checks[q.id].detail = detail;
    checks[q.id].card = card;
    card.append(row, detail);
    qualityGrid.append(card);
  }
  const save = el("button", "button primary", "Save contact");
  save.type = "submit";
  const actions = el("div", "people-save");
  actions.append(save);
  const contactDisclosure = el("details", "contact-info-disclosure");
  const contactSummary = el("summary", "", "Contact details");
  contactDisclosure.append(contactSummary, fields);
  form.append(contactDisclosure, intro, qualityGrid, actions);
  const contactList = el("section", "contacts-list");
  const contactSearch = el("input", "contact-search");
  contactSearch.type = "search";
  contactSearch.placeholder = "Find a person";
  contactSearch.setAttribute("aria-label", "Find a contact");
  const contactRows = el("div", "contact-rows");
  contactList.append(contactSearch, contactRows);
  const back = el("button", "button subtle", "Back to contacts");
  back.type = "button";
  optionBody.append(help);
  root.append(header, status, review, contactList, back, form);
  function updateQualitySummary(id) {
    const c = checks[id];
    if (!c) return;
    c.card.querySelector(".quality-summary").textContent = c.haveFound.checked
      ? "Have found"
      : c.canFind.checked
        ? "Can find"
        : c.notes.value
          ? "Reflection notes"
          : "Not recorded";
  }
  function visibility() {
    const contactView = view === "contacts";
    picker.hidden = contactView;
    contactList.hidden = !contactView || detailOpen;
    back.hidden = !contactView || !detailOpen;
    form.hidden = contactView ? !detailOpen : !selected;
    contactDisclosure.open = contactView;
    contactSummary.textContent = selected?.displayName ?? "Contact details";
  }
  function renderContacts() {
    const query = contactSearch.value.trim().toLowerCase();
    const rows = contacts
      .filter((p) =>
        `${p.displayName} ${p.email} ${p.phone}`.toLowerCase().includes(query),
      )
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    contactRows.replaceChildren();
    for (const person of rows) {
      const button = el("button", "contact-row");
      button.type = "button";
      button.append(
        el("strong", "", person.displayName),
        el("span", "", person.email || person.phone || "Open contact"),
      );
      button.onclick = () => {
        if (!confirmDiscard()) return;
        detailOpen = true;
        fill(person);
        document.querySelector("#main-content").scrollTop = 0;
      };
      contactRows.append(button);
    }
    if (!rows.length)
      contactRows.append(
        el(
          "p",
          "muted",
          query
            ? "No matching contacts."
            : "Add a contact or import your address book.",
        ),
      );
  }
  contactSearch.oninput = renderContacts;
  back.onclick = () => {
    if (!confirmDiscard()) return;
    detailOpen = false;
    fill(contacts.find((c) => c.id === selected?.id) ?? null);
  };

  function setBusy(value) {
    saving = value;
    for (const control of [
      picker,
      add,
      importButton,
      reload,
      exportButton,
      save,
    ])
      control.disabled = value;
  }
  function confirmDiscard() {
    return (
      !dirty ||
      window.confirm("Discard your unsaved contact and Harvest changes?")
    );
  }
  function renderPicker() {
    picker.replaceChildren(el("option", "", "Choose a saved contact"));
    picker.firstChild.value = "";
    for (const person of [...contacts].sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    )) {
      const opt = el("option", "", person.displayName);
      opt.value = person.id;
      picker.append(opt);
    }
    picker.value = selected?.id ?? "";
  }
  function fill(person) {
    selected = person ?? null;
    for (const k in inputs) inputs[k].value = person?.[k] ?? "";
    const values = person?.qualities ?? emptyQualities();
    for (const q of harvest.qualities) {
      const v = values[q.id] ?? emptyQualities()[q.id];
      checks[q.id].canFind.checked = v.canFind;
      checks[q.id].haveFound.checked = v.haveFound;
      checks[q.id].notes.value = v.notes ?? "";
      checks[q.id].detail.open = Boolean(v.notes);
    }
    dirty = false;
    renderPicker();
    renderContacts();
    visibility();
    for (const q of harvest.qualities) {
      checks[q.id].card.open = false;
      updateQualitySummary(q.id);
    }
    status.textContent = person
      ? ""
      : view === "harvest" ? "Choose a contact to begin." : contacts.length ? `${contacts.length} ${contacts.length===1?"contact":"contacts"}` : "Add a contact or import a vCard to begin.";
  }
  async function load() {
    if (loading) return;
    const operationEpoch = epoch;
    loading = true;
    setBusy(true);
    status.textContent = "Loading contacts…";
    try {
      const result = await api("/api/contacts");
      if (operationEpoch !== epoch) return;
      contacts = result.contacts;
      definitions = result.qualities ?? harvest.qualities;
      for (const q of definitions) {
        const card = [...qualityGrid.children].find(
          (c) => c.dataset.qualityId === q.id,
        );
        if (!card) continue;
        card.querySelector(".quality-name").textContent = q.name;
        card.querySelector(".quality-prompt").textContent = q.reflectionPrompt;
        card.querySelector(".quality-cultivate").textContent =
          `Cultivate through: ${q.cultivateThrough}`;
      }
      loaded = true;
      fill(contacts.find((p) => p.id === selected?.id) ?? null);
    } catch (error) {
      if (operationEpoch === epoch) status.textContent = error.message;
    } finally {
      if (operationEpoch === epoch) {
        loading = false;
        setBusy(false);
      }
    }
  }
  form.addEventListener("input", () => {
    dirty = true;
    status.textContent = "Unsaved changes.";
  });
  picker.addEventListener("change", () => {
    const id = picker.value;
    if (!confirmDiscard()) {
      picker.value = selected?.id ?? "";
      return;
    }
    detailOpen = true;
    fill(contacts.find((c) => c.id === id) ?? null);
  });
  add.addEventListener("click", () => {
    if (confirmDiscard()) {
      detailOpen = true;
      fill(null);
      inputs.displayName.focus();
    }
  });
  reload.addEventListener("click", () => {
    if (confirmDiscard()) load();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || !form.reportValidity()) return;
    const operationEpoch = epoch;
    setBusy(true);
    status.textContent = "Saving…";
    try {
      const qualities = {};
      for (const q of harvest.qualities) {
        const c = checks[q.id];
        const old = selected?.qualities?.[q.id];
        const changed =
          c.canFind.checked !== (old?.canFind ?? false) ||
          c.haveFound.checked !== (old?.haveFound ?? false) ||
          c.notes.value !== (old?.notes ?? "");
        qualities[q.id] = {
          canFind: c.canFind.checked,
          haveFound: c.haveFound.checked,
          notes: c.notes.value,
          lastObservedAt: changed
            ? new Date().toISOString()
            : (old?.lastObservedAt ?? null),
        };
      }
      const data = normalizePerson({
        displayName: inputs.displayName.value,
        email: inputs.email.value,
        phone: inputs.phone.value,
        qualities,
      });
      const result = await api(
        selected ? `/api/contacts/${selected.id}` : "/api/contacts",
        {
          method: selected ? "PUT" : "POST",
          body: JSON.stringify({
            ...data,
            ...(selected ? { version: selected.version } : {}),
          }),
        },
      );
      if (operationEpoch !== epoch) return;
      contacts = contacts.filter((c) => c.id !== result.contact.id);
      contacts.push(result.contact);
      fill(result.contact);
      status.textContent = "Saved to your Firebase account.";
      toast("Contact and Harvest saved.");
    } catch (error) {
      if (operationEpoch === epoch) status.textContent = error.message;
    } finally {
      if (operationEpoch === epoch) setBusy(false);
    }
  });
  importButton.addEventListener("click", () => file.click());
  file.addEventListener("change", async () => {
    const chosen = file.files[0];
    file.value = "";
    if (!chosen) return;
    if (chosen.size > 5_000_000) {
      status.textContent = "Choose a vCard file up to 5 MB.";
      return;
    }
    try {
      pending = parseVcard(await chosen.text());
      review.replaceChildren(
        el("h2", "", `Review ${pending.length} contacts`),
        el(
          "p",
          "",
          "Select the contacts to save. Existing contacts and Harvest reflections are preserved.",
        ),
      );
      const all = el("button", "button subtle", "Select all");
      all.type = "button";
      const none = el("button", "button subtle", "Select none");
      none.type = "button";
      const list = el("div", "contact-import-list");
      for (const [index, person] of pending.entries()) {
        const label = el("label");
        const checkbox = el("input");
        checkbox.type = "checkbox";
        checkbox.checked = true;
        checkbox.dataset.contactIndex = index;
        label.append(
          checkbox,
          el(
            "span",
            "",
            `${person.displayName}${person.email ? " · " + person.email : person.phone ? " · " + person.phone : ""}`,
          ),
        );
        list.append(label);
      }
      all.onclick = () =>
        list.querySelectorAll("input").forEach((c) => (c.checked = true));
      none.onclick = () =>
        list.querySelectorAll("input").forEach((c) => (c.checked = false));
      const commit = el("button", "button primary", "Import selected contacts");
      commit.type = "button";
      const cancel = el("button", "button subtle", "Cancel");
      cancel.type = "button";
      cancel.onclick = () => {
        review.hidden = true;
        pending = [];
      };
      commit.onclick = async () => {
        if (saving || !confirmDiscard()) return;
        const operationEpoch = epoch;
        const chosen = [...list.querySelectorAll("input:checked")].map(
          (c) => pending[Number(c.dataset.contactIndex)],
        );
        if (!chosen.length) {
          status.textContent = "Select at least one contact.";
          return;
        }
        setBusy(true);
        commit.disabled = true;
        try {
          const result = await api("/api/contacts/import", {
            method: "POST",
            body: JSON.stringify({ contacts: chosen }),
          });
          if (operationEpoch !== epoch) return;
          review.hidden = true;
          pending = [];
          await load();
          status.textContent = `Imported ${result.imported} contacts; skipped ${result.skipped} duplicates.`;
        } catch (error) {
          status.textContent = error.message;
        } finally {
          commit.disabled = false;
          setBusy(false);
        }
      };
      review.append(all, none, list, commit, cancel);
      review.hidden = false;
      review.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      status.textContent = error.message;
    }
  });
  exportButton.onclick = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          { ...harvest, qualities: definitions, people: contacts },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const a = el("a");
    a.href = url;
    a.download = "contacts-and-harvest.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  window.addEventListener("beforeunload", (event) => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  return {
    createContact() {
      add.click();
    },
    async selectContact(id) {
      await load();
      const person = contacts.find((c) => c.id === id);
      if (person) {
        detailOpen = true;
        fill(person);
      }
    },
    setView(next) {
      view = next;
      active = ["contacts", "harvest"].includes(next);
      root.hidden = !active;
      intro.hidden = next !== "harvest";
      qualityGrid.hidden = next !== "harvest";
      save.textContent =
        next === "harvest" ? "Save Harvest & contact" : "Save contact";
      visibility();
      if (active && !loaded && !loading) load();
    },
    lock() {
      epoch++;
      loading = false;
      setBusy(false);
      contacts = [];
      detailOpen = false;
      selected = null;
      loaded = false;
      dirty = false;
      pending = [];
      review.replaceChildren();
      review.hidden = true;
      fill(null);
    },
  };
}

### Appearance preferences

**Settings → Appearance** offers System/Light/Dark theme, Forest/Ocean/Plum accent colors, three text sizes, Comfortable/Compact spacing, and reduced motion. Choices apply immediately across the tool screens, are validated before use, and persist in this browser/device under `desktop.uiPreferences.v1`. System theme follows the device and updates when its color preference changes. The initial page applies saved appearance before styles load to reduce theme flashes. Reset appearance restores these defaults without changing account data or the separate pinch-zoom setting. Device reduced-motion preferences remain respected.
