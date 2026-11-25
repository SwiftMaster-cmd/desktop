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

## Connections and live system reports

The **Connections** tool (`?view=connections`) shows fresh/stale CPU, memory, root-disk storage, battery/power-source status, uptime, and up to 60 recent CPU samples. `agents/linux-reporter.py` sends aggregate measurements about every 20 seconds using the private Site's supported service credential and a separate `TELEMETRY_WRITE_TOKEN`. It never receives a Firebase refresh token. The Worker stores reports in R2 and accepts browser reads only with trusted Site identity; the configured reporter may read its own measurements with its device token. This shared device view is intended for this confirmed owner-private Site. Do not broaden Site sharing without revisiting report visibility.

Runtime secrets: `TELEMETRY_WRITE_TOKEN` and `ICLOUD_ENCRYPTION_KEY` are configured in Sites, never in source. The reporter's private configuration lives in ignored `.sites-runtime/reporter.json` with mode 0600. The user-level `bossmans-desktop-reporter.service` runs from this persistent checkout. Stop/start with `systemctl --user stop/start bossmans-desktop-reporter`; disable it with `systemctl --user disable --now bossmans-desktop-reporter`. Do not delete or relocate the checkout while the service is enabled. Reports continue while the website is closed and the computer/user service is running; this does not wake a suspended computer or enable reporting before user login. Power status is not measured wall-power wattage.

The direct **Apple/iCloud** connection uses an Apple Account email plus an app-specific password submitted privately in the website. The Worker verifies both CalDAV and CardDAV access before saving credentials using AES-GCM encryption. Stored credentials are scoped to trusted Site identity plus a server-verified Firebase UID. Provider errors never log the user out of Firebase, and provider credentials are never returned to the browser or agent tools. The outbound transport follows only approved Apple DAV hosts and enforces request/time/response-size limits. Writes are restricted to a server-owned source reference or destination loaded for the same website/Firebase profile and the current encrypted credential generation.

iCloud loads automatically on entering Connections and refreshes approximately every minute while the tool is visible, with catch-up checks after returning to the browser tab. Refresh pauses while an iCloud editor or desktop-snapshot copy is active; list search, open sections, and stable selections survive refresh. This is polling, not provider push or background sync while the website is closed. Reads remain bounded to a 90-day calendar window, up to 8 calendars, 3 address books, 500 events and 500 contacts.

**New iCloud contact/event** creates directly in a selected Apple destination. **Edit in iCloud** fetches the current source record before opening an editor, and Save/Delete writes directly to Apple. Contact edits preserve secondary emails, phone numbers, names, labels, notes, photos and unknown properties; calendar edits preserve alarms and recurrence definitions. All-day date editors use an inclusive last day, converted to the exclusive iCalendar end date. Recurring-series edits are explicitly labeled and limited to title, description and location; they preserve timing/recurrence. Events with guests are managed in Apple Calendar to avoid invitation/update side effects. Floating or unresolved event times can be preserved with metadata edits. Writes require strong source ETags with If-Match; creates use a stable operation ID and If-None-Match. Completed operations retain an idempotent receipt. Stale or uncertain writes keep the draft and are never replayed automatically; write redirects are refused. Actual source deletion is explicitly confirmed in the UI.

Users may still select records to make independent desktop snapshots; matching copies are skipped. Those snapshots are not linked records and do not automatically write changes back to iCloud. Use the direct iCloud editor to manage Apple sources. Desktop note/shortcut and Firebase planner operations remain separate. Apple Notes and modern Apple Reminders are **not connected** by CalDAV/CardDAV authorization and require a separate iPhone-side integration. Disconnect removes stored website credentials; existing desktop copies remain. Revoke the app-specific password at Apple to revoke it at the provider as well.

## Foundations

**Foundations** (`?view=foundations`) is a standalone private knowledge tool with eight sections: Principles, Realizations, Personal quotes, Internal tensions, Relationship framework, Practices, Evolution and Open questions. It supports reading before editing, search/filtering, pinning, archiving/restoring, optional note/contact/related-foundation links, original dates/periods, source context, tags, application/practice and a separate current interpretation. Every save creates a new revision, including changes made through ChatGPT. History can be loaded into the editor and saved as a new version; old revisions are never overwritten by those actions. Export full archive includes records, revisions, and original imported documents. Import accepts the original Foundations schema (schemaVersion 1, tool.id foundations), adds missing stable IDs, and preserves existing edited entries.

Foundations data is stored in private R2 objects scoped to the **verified Firebase UID**, shared by the website API and the MCP tools for that account. Nothing in the uploaded personal document is embedded in Git, HTML, or JavaScript assets. Browser API requests require trusted Site identity, a verified Firebase ID token, and same-origin writes. Referenced notes and contacts are checked in that Firebase account. Conditional R2 writes reject simultaneous conflicts, and stable creation request IDs prevent duplicate records on retry. The owner-private Site audience remains unchanged.

The ChatGPT server exposes `list_foundations`, `get_foundation`, `create_foundation`, `update_foundation`, and `get_foundation_history`. These tools operate through the existing verified Firebase account link. They preserve original verification caveats and cannot mark personal interpretations as user-reviewed. A new or materially changed personal interpretation needs review; only the website's explicit confirmation marks it reviewed. Reviewed understanding does not independently authenticate a historical quote or date. Imported original documents and entry payloads remain preserved alongside subsequent interpretations.

A private import endpoint can accept the one approved user attachment using a separate `FOUNDATIONS_IMPORT_TOKEN` and exact `FOUNDATIONS_IMPORT_SHA256` runtime secret. The Site service credential by itself is insufficient. If precisely one linked Firebase UID exists, the upload is imported into that account; otherwise it remains private and pending until claimed explicitly in the Foundations UI. Completed imports are idempotent and do not resurrect archived records or replace edits. This capability does not grant the Linux reporter any Foundations access.

### Integration roadmap and discovery

The Integration tool (`?view=integration`) reconciles the uploaded proposed roadmap with the actual MCP tool registry. `get_capabilities` reports available actions, proposed modules, limits and priorities; `get_schema` returns the exact live input contracts, optionally filtered by tool name. Neither action reads personal records or grants new permissions. Available means implemented, not provider-authorized. Living Context, Shared Inbox, a unified activity cursor and Development Bridge remain explicitly planned. The website exposes the same non-personal registry at read-only `/api/integration` and `/api/integration/schema` behind the existing private Site gate. No background automation is created by importing this roadmap.

### Living Context

`?view=context` provides current/historical context, review queue, change history, optional corrections, user locks, record links, revision inspection, permanent user-initiated deletion and JSON export. The 12 Living Context MCP actions share the same account-scoped Firebase Realtime Database archive at `user-context/{uid}` (records, revisions, changes, operations). This follows the existing Realtime Database architecture rather than introducing Firestore collections/indexes.

Writes use a Firebase root ETag/If-Match transaction: record changes, revisions, monotonic context change entries and request fingerprints commit together. Versions reject stale edits; retries with the same request ID/payload do not duplicate writes. Batch failures roll back the entire batch. Merges retain secondary records as superseded and preserve all original revisions/sources. Assistant tools cannot delete, change user locks, approve their own interpretations or mutate locked records. User content corrections lock by default. User-stated facts require a source reference/excerpt; observations, inferences and hypotheses require review. Confirming an inference preserves its knowledge type. Snapshots label uncertainty and freshness and exclude unconfirmed/disputed records and expired active context by default.

Search is keyword-based. The server currently reads a bounded per-account archive (1,000 records / 8 MB including revisions); client responses and snapshots are paginated/compact. This is not an unbounded scalable query engine or semantic search service. Metadata-only change cursors are context-specific, not a unified Activity Stream. Review dates do not schedule execution. No historical chat ingestion, continuous observation, Shared Inbox integration or background maintenance is implied. Tools are usable when the connected chat or a separately authorized automation invokes them.

No personal context is seeded from development history. Personal records stay in Firebase, not source code or static assets. The existing private Site gate and Firebase identity checks protect web APIs; MCP uses the existing linked Firebase account. Database rules isolate accounts; server-side model checks enforce actor-specific locks/review behavior because the Firebase identity is the same owner account for website and linked connector.

### Living Context intelligence dashboard

Living Context now opens to a source-checked intelligence dashboard, with raw records under **Context records**. Existing records and history remain untouched. Eight sections support current state, opportunities, energy allocation, diminishing returns, cross-module connections, personal evolution, discovery and optional activities. Empty sections are collapsed rather than populated with invented conclusions. Vent/rest/entertain modes suppress inappropriate demands; mode selection can be set explicitly, or supplied by the assistant (Auto defaults to Reflect).

Ten additional MCP actions expose publishing, current-state synthesis, insight updates/retirement, feedback/history, bounded cross-module reads and freshness. They store data in the owner-scoped Firebase RTDB `user-intelligence/{uid}` archive. Publications use conditional ETag writes, stable IDs/request fingerprints, versions, original source references, per-source versions, and atomic revisions. Sources are validated within the linked account. Personal interpretations cannot become confirmed facts through assistant publication; user corrections/disputes lock insights, and dismissed recommendations cannot be reactivated by the assistant. Exact duplicate active/dismissed/resolved titles in a section are rejected (semantic duplicate detection is not implemented).

Freshness checks compare context sequence and source versions, review/expiry dates. Outdated insights are withheld while their revisions remain available. Feedback, snoozing and mode preferences persist across sessions. Cross-module reads support context (including bounded recent revisions), Foundations, notes, contacts/Harvest, calendar and reminders. Standalone projects, Shared Inbox and a unified Activity Stream remain unavailable. Source queries are bounded per module and account-scoped; underlying existing archives may be read in full server-side. Current publication supports 300 insights, 100 active source references and an 8 MB history archive.

This is an assistant-published intelligence layer, not an embedded model or autonomous service. Refresh checks source state and persists a reassessment request; it does not itself generate an analysis. Visibility changes and a one-minute visible-page check update freshness. `lastSuccessfulRefresh` records successful assistant publication. No OpenAI API key, background schedule, notifications, tasks, external browsing or conversation ingestion is provisioned. Time, energy, budget and location must be supplied through relevant authorized context before reasoning from them; the dashboard does not invent these circumstances or financial scores. No private context is seeded into source/static assets.

### Discovery Radar

`?view=radar` is a standalone, sidebar-pinnable exploration tool, sharing the intelligence archive and feedback/history. `get_discovery_radar` reads fresh discovery suggestions; `publish_discovery_radar` publishes up to ten recommendations with a required novelty rationale, domain (subject/activity/skill/experience) and small first step. Actual prior exposure is never assumed. “Already familiar” dismisses the suggestion and is available in assistant feedback. Resource URLs must use HTTPS.

Three general curated starters provide immediate exploration when no assistant discovery batch is active. They are explicitly not personalized conclusions, carry no personal source claims, and are materialized in the account archive only when the user gives feedback. Dismissed starters are not recreated. OrigamiUSA and Zooniverse resource links were checked while implementing; the sound-mapping prompt is a suggested creative exercise. New personalized selections still require an assistant with the published tools; there is no background recommendation model, automatic task creation or claim of continuous novelty discovery.

### User-supplied OpenAI API key

Settings → AI accepts a user-supplied key, model ID (default `gpt-5-mini`) and explicit saved-context sharing preference. There is no shared deployment API key. Credentials are AES-GCM encrypted with a deployment secret and account ID as additional authenticated data, stored under private R2 account paths, never returned to browser/MCP, never included in Firebase, source, logs or exports. Save does not make a paid request. Test makes a small Responses API request. Remove deletes the saved credential; credential changes/removal during generation stop publication.

When configured, Refresh in Living Context/Discovery Radar runs a server-side Responses API call with `store:false`, structured output, fixed OpenAI endpoint, output cap and a 10-request/account/UTC-day reservation limit (tests count too). This is a request-count limit, not a guaranteed dollar budget. Personal dashboard generation requires context sharing enabled. When enabled, only bounded Living Context, Foundations and insight feedback are sent; no contacts, calendars, notes or credentials are included by this feature. With sharing off, Radar produces general recommendations without personal records or feedback. No provider tools/web search are enabled; current venues/prices/availability must not be invented.

Generated output must pass the existing insight schema, ownership, source-version, user-lock and feedback checks before atomic publication. Source changes during inference fail the publication. Stable conceptual IDs support revisions, while per-request run records avoid replaying a completed paid call. The model cannot edit raw records, approve its own interpretations, create tasks or execute arbitrary tools. This is user-triggered generation, not background execution. Configuration and generation APIs require both the private Site gate and verified Firebase identity, reject cross-site writes, and return sanitized errors. Real billing/model access can only be verified after the user enters a key and explicitly tests it.

### Connector-first workflow

ChatGPT is a primary client, not merely a notes companion. `get_context` assembles one compact briefing from current context, upcoming stored commitments, projects, open loops, recent material/history, Foundations and fresh opportunities. It separates interpretations from user-stated context, filters expired/disputed/superseded context, carries source IDs/versions, and explicitly reports partial/unavailable sources. Empty calendar data never establishes free time. `search_desktop` searches supported account records; `get_desktop_record` reads the complete referenced record before an edit.

`manage_desktop` dispatches only existing published tool names using their normal schemas, account authorization and version/lock checks. It cannot execute arbitrary URLs, return keys, change permissions, recurse into itself or reach private/unpublished operations. Direct tools remain available. Read-only site AI status and user-requested API-credit generation are exposed without exposing the key. iCloud status/live reads, versioned create/update and aggregate system reports now reuse the website’s existing handlers with the authenticated caller and linked Firebase identity. Real Apple writes remain distinguishable from Desktop-copy edits; permanent Apple deletion is not exposed here.

MCP initialization describes the briefing-first workflow. The site still does not ingest all conversations, continuously observe activity, assume missing data, or run background reasoning. New tools only help chats where the current published Site plugin tool list is actually available; a running chat with a cached legacy tool list must refresh its connection or start a new connected chat. No personal context is fabricated or seeded during development.

### Past / present / future capture

Life Timeline (`?view=timeline`) browses sourced experiences, current circumstances, conversation summaries, decisions, milestones, reflections, future ideas and intentions. Occurrence/validity/target timestamps are separate from database creation dates; approximate periods belong in `dateLabel`. Legacy records are treated as present circumstances without inventing occurrence dates. Future possibilities are not automatically tasks or commitments; default current snapshots exclude past/future and out-of-validity records. The combined briefing presents past experiences and future intentions separately.

Seven additional actions support `record_experience`, `record_current_context`, `record_future_intention`, `capture_conversation`, `capture_structured_data`, `import_context_records` and `get_life_timeline`. They reuse account-scoped context validation, locks, source evidence, versions, history, link ownership and idempotent atomic writes. Conversation capture stores supplied material only. Structured capture preserves a JSON object in details; prepared JSON imports append 1–20 records rather than restoring full archives. The UI supports optional direct entry, corrections and prepared-JSON paste/file import; ChatGPT can use the capture actions directly without routing the user through forms.

Firebase REST may serialize numbered revision/change maps as arrays with a leading null slot. Context/insight readers now skip empty slots and normalize keyed dictionaries before writing, preventing null-history crashes and loss of newly named entries. Connection checks now exercise Living Context and its cross-module history path, rather than verifying notes alone. Permission/transport failures include a safe HTTP diagnostic; credentials and private record content are never logged.

### Environments and relationship walls

`?view=environments` connects explicit environments (Work, Home, school, a community or another setting) to people, experiences, current context, future intentions and existing saved records. Environment, membership and association entities reuse the context archive and immutable revisions. A person may have separate roles in multiple environments. Referencing someone in an event does not create a membership or imply employment or personal closeness. Current role display excludes archived/superseded/expired memberships; past context remains available through Timeline/history.

Six account-scoped tools expose `list_environments`, `get_environment_wall`, `create_environment`, `add_person_to_environment`, `record_environment_event` and `link_record_to_environment`. All use the normal context source, version, lock, idempotency and owner-link checks. A direct environment link must identify an existing environment in the same account. People must already exist as saved contacts. Associations preserve originals and allow a record to be linked to several environments without copying its contents. Archive an association/membership to unlink it; permanent environment deletion is blocked while references remain.

The wall shows linked people, explicit roles, dated records and past/present/future filters. Capture accepts an environment and optional participant IDs; it does not create calendar events/tasks or infer motives. Existing notes, context records, plans and Foundations can be selected to attach. The UI currently shows the first 100 wall entries; the MCP wall is paginated. The combined conversation briefing includes environment references and related-record links, so the user need not route ChatGPT between modules manually. No existing contacts or records are silently classified as Work or Home.

The context revision rules validate immutable primitive fields recursively. Parent objects/arrays are checked through children rather than comparing object-valued `val()` expressions, which blocked later writes when an existing revision contained related-record objects. Account isolation remains unchanged. The rules regression scenario covers appending a second record after nested history, rejecting history rewrites and denying another account. Live owner-scoped Work-environment and note-association saves were verified after the rule correction.
