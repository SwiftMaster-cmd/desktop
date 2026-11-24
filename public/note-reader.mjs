// Reading is separate from editing: opening a note never focuses a text field.
export function mountNoteReader({ getItems, edit, update, toast, related }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $("#note-reader");
  let currentId = null, displayedVersion = null, loading = false, generation = 0;
  const current = () => getItems().find(item => item.id === currentId);
  const date = value => new Date(value).toLocaleString(undefined, {dateStyle:"medium",timeStyle:"short"});
  function close() {
    const returnId = currentId, wasOpen = dialog.open;
    generation++;
    currentId = null;
    displayedVersion = null;
    $("#reader-more").open = false;
    dialog.close();
    if (wasOpen) [...document.querySelectorAll(".item-card-main")].find(button=>button.dataset.itemId === returnId)?.focus({preventScroll:true});
  }
  async function linkedPlans(item) {
    const request = ++generation;
    const target = $("#reader-related");
    target.replaceChildren();
    $("#reader-plans").hidden = true;
    try {
      await related?.(item.id, target);
      if (request === generation && dialog.open)
        $("#reader-plans").hidden = !target.childElementCount;
    } catch { /* A planner failure must not block reading a saved note. */ }
  }
  function refresh() {
    if (!dialog.open || !currentId) return;
    const item = current();
    if (!item) {
      close();
      toast("This note is no longer available.");
      return;
    }
    if (displayedVersion === item.version) return;
    displayedVersion = item.version;
    $("#reader-title").textContent = item.title;
    $("#reader-content").textContent = item.content || "This note is empty. Select Edit to add something.";
    $("#reader-content").classList.toggle("reader-empty", !item.content);
    $("#reader-meta").textContent = `${item.workspace}${item.pinned ? " · Pinned" : ""}`;
    $("#reader-created").textContent = date(item.createdAt);
    $("#reader-updated").textContent = date(item.updatedAt);
    $("#reader-version").textContent = String(item.version);
    $("#reader-state").hidden = !item.archived;
    $("#reader-pin").hidden = item.archived;
    $("#reader-pin").textContent = item.pinned ? "Unpin note" : "Pin note";
    $("#reader-archive").textContent = item.archived ? "Restore note" : "Move to trash";
    $("#reader-archive").classList.toggle("text-danger", !item.archived);
    linkedPlans(item);
  }
  function open(item) {
    currentId = item.id;
    displayedVersion = null;
    $("#reader-error").textContent = "";
    $("#reader-more").open = false;
    $(".reader-details").open = false;
    dialog.showModal();
    dialog.scrollTop = 0;
    refresh();
    // Focus the heading for assistive technology, without opening the keyboard.
    $("#reader-title").focus({preventScroll:true});
  }
  async function action(fn) {
    if (loading || !current()) return;
    loading = true;
    $("#reader-error").textContent = "";
    $("#reader-more").open = false;
    const controls = [...dialog.querySelectorAll("button")];
    controls.forEach(button => button.disabled = true);
    try { await fn(current()); }
    catch (error) { $("#reader-error").textContent = error.message; }
    finally { loading = false; controls.forEach(button => button.disabled = false); }
  }
  $("#reader-close").onclick = () => { if (!loading) close(); };
  dialog.addEventListener("cancel", event => {event.preventDefault(); if (!loading) close();});
  dialog.addEventListener("close", () => { generation++; currentId = null; displayedVersion = null; });
  $("#reader-edit").onclick = () => {
    if (loading) return;
    const item = current();
    if (!item) return;
    close();
    edit(item);
  };
  $("#reader-pin").onclick = () => action(item => update(item, {pinned:!item.pinned}, item.pinned ? "Note unpinned." : "Note pinned."));
  $("#reader-archive").onclick = () => action(item => update(item, {archived:!item.archived}, item.archived ? "Note restored." : "Moved to Trash. You can restore it anytime."));
  $("#reader-copy").onclick = () => action(async item => {
    if (!navigator.clipboard?.writeText) throw new Error("Copy is unavailable in this browser. You can select the note text to copy it.");
    await navigator.clipboard.writeText(`${item.title}\n\n${item.content}`);
    toast("Note copied.");
  });
  $("#reader-download").onclick = () => action(item => {
    const url = URL.createObjectURL(new Blob([`${item.title}\n\n${item.content}`], {type:"text/plain;charset=utf-8"}));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${item.title.replace(/[^\p{L}\p{N}_ -]/gu, "").slice(0,80) || "note"}.txt`;
    anchor.click();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
    toast("Note downloaded.");
  });
  document.addEventListener("click", event => {
    if (!event.target.closest("#reader-more")) $("#reader-more").open = false;
  });
  return {open, close, refresh};
}
