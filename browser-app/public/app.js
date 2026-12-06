const core = window.LocalNotesEditorCore;
const liveEditor = window.LocalNotesLiveEditor;

let editor;
const noteDocument = window.LocalNotesDocument;
function currentContent() { return editor.getValue(); }
function setDocument(content, start = 0, end = start) {
  editor.resetValue(content, start, end);
  updateWordCount();
}

function createClientId() {
  try {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {}
  return `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

const state = {
  activeNote: null,
  clientId: createClientId(),
  saveSequence: 0,
  editGeneration: 0,
  refreshSequence: 0,
  revision: null,
  lastSavedContent: "",
  dirty: false,
  conflict: false,
  saveTimer: null,
  saveRequested: false,
  saveInFlight: false,
  drainPromise: null,
  recentNotes: [],
};

const els = {
  notesApp: document.querySelector("#notesApp"),
  wordCount: document.querySelector("#wordCount"),
  editorHost: document.querySelector("#body"),
  noteCount: document.querySelector("#noteCount"),
  saveStatus: document.querySelector("#saveStatus"),
  recentNotesList: document.querySelector("#noteList"),
  recentNotesSidebar: document.querySelector("#notesSidebar"),
  sidebarEdge: document.querySelector("#sidebarEdge"),
};

// A zero-width space prevents the browser from showing the URL as an empty-title fallback.
const BOOKMARK_TITLE = "\u200B";
const NOTE_ID_PATTERN = "(?:n\\d+|\\d{2}-\\d{2}-\\d{2}-\\d{2}-\\d{2}(?:-\\d+)?)";
const EDITOR_HISTORY_STORAGE_PREFIX = "local-notes:editor-history:v2:";
const MAX_EDITOR_HISTORY_CHARS = 2_000_000;

class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

function editorHistoryStorageKey(noteId) {
  return `${EDITOR_HISTORY_STORAGE_PREFIX}${noteId}`;
}

function readStoredEditorHistory(noteId) {
  try {
    const serialized = sessionStorage.getItem(editorHistoryStorageKey(noteId));
    return serialized ? JSON.parse(serialized) : null;
  } catch {
    return null;
  }
}

function clearStoredEditorHistory(noteId) {
  try {
    sessionStorage.removeItem(editorHistoryStorageKey(noteId));
  } catch {}
}

function persistEditorHistory() {
  if (!state.activeNote || !editor?.getHistorySnapshot) return;

  try {
    const serialized = JSON.stringify({
      version: 1,
      revision: state.revision,
      lastSavedContent: state.lastSavedContent,
      content: currentContent(),
      editorState: editor.getHistorySnapshot(),
    });
    if (serialized.length > MAX_EDITOR_HISTORY_CHARS) {
      clearStoredEditorHistory(state.activeNote);
      return;
    }
    sessionStorage.setItem(editorHistoryStorageKey(state.activeNote), serialized);
  } catch {
    clearStoredEditorHistory(state.activeNote);
  }
}

function setStatus(text, kind = "") {
  document.title = BOOKMARK_TITLE;
  const visible = kind === "error";
  els.saveStatus.hidden = !visible;
  els.saveStatus.textContent = visible ? text : "";
  els.saveStatus.dataset.kind = kind;
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message = typeof data === "string" ? data : data.error;
    throw new ApiError(message || response.statusText, response.status, data);
  }

  return data;
}

function jsonOptions(method, payload, extra = {}) {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    ...extra,
  };
}

function nextSaveSequence() {
  state.saveSequence += 1;
  return state.saveSequence;
}

function noteUrl(id) { return `/${id}`; }

function noteFromLocation() {
  const match = window.location.pathname.match(new RegExp(`^/(?:n/)?(${NOTE_ID_PATTERN})$`));
  return match ? match[1] : null;
}

async function loadNote(id) {
  setStatus("Loading…");
  const data = await api(`/api/notes/${id}`);
  // Custom paste handlers can insert text even while the content DOM is disabled.
  // Keep input received during boot instead of replacing it with the load response.
  const earlyContent = !state.activeNote ? currentContent() : "";
  state.activeNote = data.id || id;
  state.revision = data.revision;
  state.lastSavedContent = data.content;
  state.dirty = false;
  state.conflict = false;
  const stored = readStoredEditorHistory(state.activeNote);
  const canRestore = !earlyContent && stored && typeof stored.content === 'string' &&
    (stored.content === data.content || (stored.lastSavedContent === data.content && stored.revision === data.revision));
  const restored = canRestore && editor.restoreHistorySnapshot(stored.editorState, stored.content);
  if (!restored) {
    // Retain complete pending edits when switching between full-note and body-only history.
    setDocument(earlyContent || (canRestore ? stored.content : data.content));
    if (stored) clearStoredEditorHistory(state.activeNote);
  }
  // If an existing note also has content, preserve both versions for review.
  if (earlyContent && data.content && earlyContent !== data.content) state.conflict = true;
  editor.dom.querySelector('.cm-content').contentEditable = 'true';
  markEdited();
  if (!state.dirty) setStatus("Saved");
  renderRecentNotes();
  editor.setSelection(0);
  els.editorHost.scrollTop = 0;
  editor.focus();
  window.scrollTo(0, 0);
}

async function refreshRecentNotes() {
  const data = await api("/api/notes");
  state.recentNotes = [...(data.notes || [])].sort(
    (a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id)
  );
  renderRecentNotes();
}

let renderedNotesSignature = "";

function renderRecentNotes() {
  els.noteCount.textContent = String(state.recentNotes.length).padStart(2, '0');
  const signature = JSON.stringify([state.activeNote, state.recentNotes]);
  if (signature === renderedNotesSignature) return;
  renderedNotesSignature = signature;
  const scrollTop = els.recentNotesList.scrollTop;
  const nodes = state.recentNotes.map(note => {
    const link = document.createElement('a');
    link.className = 'note'; link.href = noteUrl(note.id);
    if (note.id === state.activeNote) link.setAttribute('aria-current', 'page');
    const title = document.createElement('strong');
    title.textContent = note.title && note.title !== note.id ? note.title : 'Untitled note';
    const date = document.createElement('small'); date.textContent = noteDateTitle(note);
    link.append(title, date);
    link.addEventListener('click', async event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      await requestSave();
      if (!state.dirty && !state.conflict) window.location.href = link.href;
    });
    return link;
  });
  if (!nodes.length) {
    const empty = document.createElement('p'); empty.className = 'empty';
    empty.textContent = 'No notes yet'; nodes.push(empty);
  }
  els.recentNotesList.replaceChildren(...nodes);
  els.recentNotesList.scrollTop = scrollTop;
}

function noteDateTitle(note) {
  const match = note.id.match(/^(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})/);
  if (!match) return note.title || note.id;
  const [, month, day, year, hour, minute] = match;
  const date = new Date(2000 + Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function updateWordCount() {
  const text = editor.getValue().trim();
  const count = text ? text.split(/\s+/).length : 0;
  els.wordCount.textContent = `${count} ${count === 1 ? 'word' : 'words'}`;
}

function markEdited() {
  state.editGeneration += 1;
  if (!state.activeNote) return;
  updateWordCount();
  state.dirty = currentContent() !== state.lastSavedContent;
  persistEditorHistory();
  const note = state.recentNotes.find(note => note.id === state.activeNote);
  if (note) { note.title = noteDocument.title(currentContent()); renderRecentNotes(); }
  if (!state.dirty) {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    setStatus("Saved");
    return;
  }

  setStatus(state.conflict ? "Conflict — changes kept here" : "Unsaved", state.conflict ? "error" : "");
  if (!state.conflict) saveCurrentSoon();
}

function saveCurrentSoon() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => requestSave(), 350);
}

function requestSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  if (!state.activeNote || state.conflict) return state.drainPromise || Promise.resolve();
  state.saveRequested = true;
  if (!state.drainPromise) {
    state.drainPromise = drainSaves().finally(() => {
      state.drainPromise = null;
    });
  }
  return state.drainPromise;
}

async function drainSaves() {
  while (state.saveRequested && state.activeNote && !state.conflict) {
    state.saveRequested = false;
    const noteId = state.activeNote;
    const content = currentContent();
    const revision = state.revision;

    if (content === state.lastSavedContent) {
      state.dirty = false;
      setStatus("Saved");
      continue;
    }

    state.saveInFlight = true;
    setStatus("Saving…");

    try {
      const sequence = nextSaveSequence();
      const data = await api(
        `/api/notes/${noteId}`,
        jsonOptions("PUT", { content, revision, clientId: state.clientId, sequence })
      );
      if (state.activeNote !== noteId) continue;
      state.revision = data.revision;
      const savedContent = typeof data.content === "string" ? data.content : content;
      state.lastSavedContent = savedContent;
      if (currentContent() === content && savedContent !== content) {
        const selected = editor.getSelection();
        setDocument(savedContent, selected.start, selected.end);
      }
      state.dirty = currentContent() !== savedContent;
      persistEditorHistory();
      if (state.dirty) {
        state.saveRequested = true;
        setStatus("Unsaved");
      } else {
        setStatus("Saved");
      }
    } catch (error) {
      console.error(error);
      state.dirty = true;
      if (error.status === 409) {
        state.conflict = true;
        setStatus("Conflict — changes kept here", "error");
      } else {
        setStatus("Save failed — changes kept here", "error");
      }
    } finally {
      state.saveInFlight = false;
    }
  }
}

async function refreshActiveNoteFromDisk(changedNoteId = "") {
  if (!state.activeNote || state.dirty || state.saveInFlight) return;
  if (changedNoteId && changedNoteId !== state.activeNote) return;

  const noteId = state.activeNote;
  const editGeneration = state.editGeneration;
  const saveSequence = state.saveSequence;
  const refreshSequence = ++state.refreshSequence;
  const data = await api(`/api/notes/${noteId}`);
  // Dirty/in-flight flags can return to false while this read is pending.
  // Reject snapshots predating any edit, save, or newer refresh request.
  if (state.activeNote !== noteId || state.dirty || state.saveInFlight ||
      state.editGeneration !== editGeneration || state.saveSequence !== saveSequence ||
      state.refreshSequence !== refreshSequence) return;

  state.revision = data.revision;
  if (data.content === state.lastSavedContent) return;
  state.lastSavedContent = data.content;
  const { start, end } = editor.getSelection();
  setDocument(data.content, start, end);
  persistEditorHistory();
  setStatus("Updated from disk");
}

async function createNote() {
  state.dirty = currentContent() !== state.lastSavedContent;
  if (state.dirty && !state.conflict) await requestSave();
  state.dirty = currentContent() !== state.lastSavedContent;
  if (state.dirty) return;
  setStatus("Creating…");
  const data = await api("/api/notes/new", { method: "POST" });
  window.location.href = noteUrl(data.id);
}

function applyEditorResult(result) {
  const current = editor.getValue();
  let changeStart = 0;
  while (changeStart < current.length && current[changeStart] === result.value[changeStart]) {
    changeStart += 1;
  }

  let oldEnd = current.length;
  let newEnd = result.value.length;
  while (
    oldEnd > changeStart
    && newEnd > changeStart
    && current[oldEnd - 1] === result.value[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  editor.setSelection(changeStart, oldEnd);
  editor.replaceSelection(
    result.value.slice(changeStart, newEnd),
    result.selectionStart - changeStart,
    result.selectionEnd - changeStart
  );
  editor.focus();
}

async function uploadNoteImage(file) {
  return api(`/api/notes/${state.activeNote}/images`, {
    method: "POST",
    headers: { "Content-Type": file.type },
    body: file,
  });
}

async function handlePaste(event) {
  if (event.target.closest("[data-table-cell]")) return;
  const clipboard = event.clipboardData;
  if (!clipboard) return;

  const plain = clipboard.getData("text/plain");
  const { start, end } = editor.getSelection();
  const linkPaste = plain && start !== end && core.isUrl(plain);

  if (editor.isInCodeBlock() && !linkPaste) {
    event.preventDefault();
    editor.replaceSelection(plain);
    editor.focus();
    return;
  }

  const image = core.imageFileFromTransfer(clipboard);
  if (image && state.activeNote) {
    event.preventDefault();
    setStatus("Uploading image…");
    try {
      const noteId = state.activeNote;
      const uploaded = await uploadNoteImage(image);
      if (state.activeNote !== noteId) return;
      const { start, end } = editor.getSelection();
      applyEditorResult(core.insertImageMarkdown(
        editor.getValue(),
        start,
        end,
        uploaded.markdownPath,
        "Screenshot"
      ));
    } catch (error) {
      console.error(error);
      setStatus("Image paste failed", "error");
    }
    return;
  }

  if (linkPaste) {
    event.preventDefault();
    applyEditorResult(core.linkSelection(
      editor.getValue(),
      start,
      end,
      plain
    ));
    return;
  }

  const html = clipboard.getData("text/html");
  if (html) {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const markdown = core.pastedHtmlToMarkdown(parsed.body);
    if (markdown.trim()) {
      event.preventDefault();
      editor.replaceSelection(liveEditor.stripPastedBold(markdown));
      editor.focus();
      return;
    }
  }

  if (plain) {
    event.preventDefault();
    editor.replaceSelection(liveEditor.stripPastedBold(core.normalizePastedText(plain)));
    editor.focus();
  }
}

function handleDragOver(event) {
  if (!state.activeNote || !core.imageFileFromTransfer(event.dataTransfer)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
}

async function handleDrop(event) {
  const image = core.imageFileFromTransfer(event.dataTransfer);
  if (!image || !state.activeNote) return;

  event.preventDefault();
  const noteId = state.activeNote;
  const dropPosition = editor.positionAtCoords(event.clientX, event.clientY);
  setStatus("Uploading image…");

  try {
    const uploaded = await uploadNoteImage(image);
    if (state.activeNote !== noteId) return;

    const position = Math.max(0, Math.min(
      editor.getValue().length,
      dropPosition ?? editor.getSelection().start
    ));
    applyEditorResult(core.insertImageMarkdown(
      editor.getValue(),
      position,
      position,
      uploaded.markdownPath,
      image.name?.replace(/\.[^.]+$/, "") || "Image"
    ));
  } catch (error) {
    console.error(error);
    setStatus("Image drop failed", "error");
  }
}

function handleKeyDown(event) {
  const key = event.key.toLowerCase();
  const command = event.metaKey || event.ctrlKey;

  if (command && key === 's') { event.preventDefault(); requestSave(); return; }
  if (command && !event.shiftKey && !event.altKey && key === "p" && editor.dom.contains(event.target)) {
    const { start, end } = editor.getSelection();
    if (start === end) return;
    event.preventDefault();
    linkSelectionFromClipboard().catch(error => {
      console.error(error);
      setStatus("Could not read clipboard. Paste the link onto selected text.", "error");
    });
    return;
  }
  if (command && event.shiftKey && key === "x" && editor.dom.contains(event.target)) {
    event.preventDefault();
    const { start, end } = editor.getSelection();
    applyEditorResult(core.toggleStrikethrough(
      editor.getValue(),
      start,
      end
    ));
  }
}

async function linkSelectionFromClipboard() {
  const value = editor.getValue();
  const { start, end } = editor.getSelection();
  const noteId = state.activeNote;
  const url = await navigator.clipboard.readText();
  const selection = editor.getSelection();
  if (state.activeNote !== noteId || editor.getValue() !== value
    || selection.start !== start || selection.end !== end || !core.isUrl(url)) return;
  applyEditorResult(core.linkSelection(value, start, end, url));
}

function initNotesSidebar() {
  const edge = document.querySelector('#sidebarEdge');
  const sidebar = document.querySelector('#notesSidebar');
  let openTimer;
  let lastScroll = -Infinity;
  const cancelOpen = () => { clearTimeout(openTimer); openTimer = null; };
  const setOpen = (open) => {
    cancelOpen();
    els.notesApp.classList.toggle('sidebar-open', open);
    if (open) refreshRecentNotes().catch(console.error);
    sidebar.inert = !open;
    edge.setAttribute('aria-expanded', String(open));
  };
  const scheduleOpen = (event) => {
    if (event.pointerType === 'touch' || Date.now() - lastScroll < 400) return;
    cancelOpen();
    openTimer = setTimeout(() => setOpen(true), 260);
  };
  edge.addEventListener('pointerenter', scheduleOpen);
  edge.addEventListener('pointerleave', cancelOpen);
  edge.addEventListener('click', () => {
    setOpen(true);
    sidebar.querySelector('button').focus();
  });
  sidebar.addEventListener('pointerleave', () => {
    if (!sidebar.contains(document.activeElement)) setOpen(false);
  });
  sidebar.addEventListener('focusout', (event) => {
    if (!sidebar.contains(event.relatedTarget)) setOpen(false);
  });
  document.addEventListener('pointerdown', (event) => {
    if (!sidebar.contains(event.target) && !edge.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !sidebar.inert) {
      if (sidebar.contains(document.activeElement)) edge.focus();
      setOpen(false);
    }
  });
  const suppressOpen = () => { lastScroll = Date.now(); cancelOpen(); };
  document.addEventListener('wheel', suppressOpen, { capture: true, passive: true });
  document.addEventListener('scroll', suppressOpen, { capture: true, passive: true });
  setOpen(false);
}

function startLiveRefresh() {
  const liveRefresh = core.createVisibilityAwarePoller({
    isHidden: () => document.hidden,
    poll: () => {
      refreshRecentNotes().catch(console.error);
      refreshActiveNoteFromDisk().catch(console.error);
    },
  });

  document.addEventListener("visibilitychange", liveRefresh.sync);
  window.addEventListener("pagehide", liveRefresh.stop);
  window.addEventListener("pageshow", liveRefresh.sync);
  liveRefresh.start();
}

function flushOnPageHide() {
  clearTimeout(state.saveTimer);
  persistEditorHistory();
  const content = currentContent();
  if (!state.activeNote || content === state.lastSavedContent) return;
  fetch(`/api/notes/${state.activeNote}`, jsonOptions("POST", {
    content,
    revision: state.revision,
    clientId: state.clientId,
    sequence: nextSaveSequence(),
  }, { keepalive: true })).catch(() => {});
}

async function boot() {
  document.title = BOOKMARK_TITLE;
  if (!liveEditor?.create) throw new Error("Live Markdown editor failed to load");
  editor = liveEditor.create({
    parent: els.editorHost,
    value: "",
    hyperlinksOnly: false,
    onChange: markEdited,
  });
  const editorInput = editor.dom.querySelector('[contenteditable="true"]') || editor.dom;
  editorInput.setAttribute("aria-label", "Note content");
  editorInput.contentEditable = "false";
  editorInput.setAttribute("spellcheck", "false");
  editorInput.setAttribute("autocorrect", "on");
  editorInput.setAttribute("autocapitalize", "off");
  // The paper extends below CodeMirror's text area. Make that space writable too.
  els.editorHost.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || !state.activeNote || editorInput.contentEditable !== "true") return;
    const empty = currentContent().length === 0;
    const paper = event.target === els.editorHost || event.target === editor.dom;
    if (!empty && !paper) return;
    event.preventDefault();
    editor.setSelection(0);
    editor.focus();
  }, { capture: true });
  initNotesSidebar();
  const newNoteButton = document.querySelector("#newNote");
  newNoteButton.addEventListener("click", async () => {
    newNoteButton.disabled = true;
    try {
      await createNote();
    } catch (error) {
      console.error(error);
      setStatus("Could not create a note", "error");
    } finally {
      newNoteButton.disabled = false;
    }
  });
  const toggle = document.querySelector('#themeToggle');
  const updateTheme = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    toggle.setAttribute('aria-pressed', String(dark));
    toggle.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  };
  toggle.addEventListener('click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(window.noteThemeStorageKey, theme); } catch {}
    updateTheme();
  });
  updateTheme();
  editor.dom.addEventListener("paste", handlePaste, { capture: true });
  editor.dom.addEventListener("dragover", handleDragOver, { capture: true });
  editor.dom.addEventListener("drop", handleDrop, { capture: true });
  document.addEventListener("keydown", handleKeyDown, { capture: true });
  window.addEventListener("pagehide", flushOnPageHide);

  let importError = false;
  try {
    const migrate = () => window.LocalNotesPreviewDrafts.importDrafts(api, jsonOptions);
    if (navigator.locks) await navigator.locks.request('local-notes-preview-import', migrate);
    else await migrate();
  } catch (error) { console.error(error); importError = true; }
  await refreshRecentNotes();
  const note = noteFromLocation() || state.recentNotes[0]?.id;
  if (note) {
    if (!noteFromLocation()) window.history.replaceState(null, "", noteUrl(note));
    await loadNote(note);
  } else {
    await createNote();
  }
  if (importError) setStatus("Preview drafts could not be imported — originals remain in this browser. Reload to retry.", "error");
  startLiveRefresh();
}

boot().catch((error) => {
  console.error(error);
  setStatus("Could not load notes", "error");
});
