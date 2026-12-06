#!/usr/bin/env node
const fs = require("fs/promises");
const crypto = require("crypto");
const http = require("http");
const path = require("path");
const { URL } = require("url");

const noteDocument = require("./public/note-document.js");

const PORT = Number(process.env.MAIN_NOTES_PORT || 4317);
const HOST = "127.0.0.1";
const MAIN_DIR = process.env.MAIN_NOTES_DIR
  ? path.resolve(process.env.MAIN_NOTES_DIR)
  : path.resolve(__dirname, "..");
const NOTES_DIR = path.join(MAIN_DIR, "notes");
const NOTE_MEDIA_DIR = path.join(NOTES_DIR, "media");
const NOTE_HISTORY_DIR = path.join(MAIN_DIR, ".local-notes-history");
const PUBLIC_DIR = path.join(__dirname, "public");
const DEFAULT_NOTE = "";
const NOTE_HISTORY_LIMIT = 20;
const NOTE_ID_PATTERN = /^(?:n\d+|\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(?:-\d+)?)$/;
const NOTE_FILE_PATTERN = /^(?:n\d+|\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(?:-\d+)?)\.md$/;
const LEGACY_NOTE_MAP_FILE = path.join(NOTES_DIR, ".note-id-map.json");
const noteWriteQueues = new Map();
const noteClientSaveMetadata = new Map();

const MIME = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

const IMAGE_EXTENSIONS = {
  "image/gif": ".gif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

function noteIdFromPathname(pathname) {
  const match = pathname.match(/^\/api\/notes\/([^/]+)$/);
  if (!match) return null;

  const id = decodeURIComponent(match[1]);
  return NOTE_ID_PATTERN.test(id) ? id : null;
}

function assertNoteId(id) {
  if (!NOTE_ID_PATTERN.test(id)) {
    const error = new Error("Invalid note id");
    error.status = 400;
    throw error;
  }
}

function noteFile(id) {
  assertNoteId(id);
  return path.join(NOTES_DIR, `${id}.md`);
}

function noteRevision(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("base64url");
}

function withNoteWriteLock(id, operation) {
  const previous = noteWriteQueues.get(id) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  noteWriteQueues.set(id, current);

  return current.finally(() => {
    if (noteWriteQueues.get(id) === current) noteWriteQueues.delete(id);
  });
}

function parseSaveOrder(payload) {
  const hasClientId = Object.prototype.hasOwnProperty.call(payload, "clientId");
  const hasSequence = Object.prototype.hasOwnProperty.call(payload, "sequence");
  if (!hasClientId && !hasSequence) return { order: null };

  const validClientId =
    typeof payload.clientId === "string" &&
    /^[A-Za-z0-9._:-]{1,128}$/.test(payload.clientId);
  const validSequence = Number.isSafeInteger(payload.sequence) && payload.sequence >= 0;
  if (!hasClientId || !hasSequence || !validClientId || !validSequence) {
    return {
      error: {
        status: 400,
        body: { error: "Expected valid clientId and non-negative integer sequence" },
      },
    };
  }

  return { order: { clientId: payload.clientId, sequence: payload.sequence } };
}

function lastAcceptedClientSave(id, clientId) {
  const lastAccepted = noteClientSaveMetadata.get(id);
  return lastAccepted?.clientId === clientId ? lastAccepted : null;
}

function recordAcceptedClientSave(id, order, revision) {
  if (!order) return;
  // Only the client responsible for the current disk revision may continue a
  // stale-base save. Keeping one record per note also bounds server memory as
  // browser pages generate new client IDs over time.
  noteClientSaveMetadata.set(id, {
    clientId: order.clientId,
    sequence: order.sequence,
    revision,
  });
}

function saveConflict(id, revision, code = "revision_conflict") {
  return {
    status: 409,
    body: {
      error: code === "sequence_conflict" ? "Save sequence conflict" : "Revision conflict",
      code,
      id,
      revision,
      currentRevision: revision,
    },
  };
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readLegacyNoteMap() {
  try {
    const content = await fs.readFile(LEGACY_NOTE_MAP_FILE, "utf8");
    const map = JSON.parse(content);
    return map && typeof map === "object" && !Array.isArray(map) ? map : {};
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function resolveNoteId(id) {
  if (await exists(noteFile(id))) return id;

  const map = await readLegacyNoteMap();
  const mapped = map[id];
  return typeof mapped === "string" && NOTE_ID_PATTERN.test(mapped) ? mapped : id;
}

function timestampNoteId(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      year: "2-digit",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date).map((part) => [part.type, part.value])
  );

  return `${parts.month}-${parts.day}-${parts.year}-${parts.hour}-${parts.minute}`;
}

async function nextNoteId() {
  const base = timestampNoteId();
  let id = base;
  let suffix = 2;

  while (await exists(noteFile(id))) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }

  return id;
}

async function createNote() {
  await fs.mkdir(MAIN_DIR, { recursive: true });
  await fs.mkdir(NOTES_DIR, { recursive: true });

  const id = await nextNoteId();
  await fs.writeFile(noteFile(id), DEFAULT_NOTE, { flag: "wx" });
  return { id, url: `/${id}` };
}

async function listNotes() {
  await fs.mkdir(NOTES_DIR, { recursive: true });
  const entries = await fs.readdir(NOTES_DIR, { withFileTypes: true });
  const notes = [];

  for (const entry of entries) {
    if (!entry.isFile() || !NOTE_FILE_PATTERN.test(entry.name)) continue;

    const id = entry.name.replace(/\.md$/, "");
    const filePath = path.join(NOTES_DIR, entry.name);
    const [content, stat] = await Promise.all([
      fs.readFile(filePath, "utf8").catch(() => ""),
      fs.stat(filePath),
    ]);
    notes.push({
      id,
      title: titleFromContent(id, content),
      updatedAt: stat.mtimeMs,
    });
  }

  notes.sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
  return notes;
}

function titleFromContent(id, content) {
  return noteDocument.title(content);
}

async function readRequestBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) {
      const error = new Error("Request too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonRequest(req) {
  const body = await readRequestBody(req);
  try {
    return JSON.parse(body || "{}");
  } catch {
    const error = new Error("Invalid JSON");
    error.status = 400;
    throw error;
  }
}

async function syncDirectory(dirPath) {
  let handle;
  try {
    handle = await fs.open(dirPath, "r");
    await handle.sync();
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EISDIR"].includes(error.code)) throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function writeDurableFile(filePath, content) {
  const handle = await fs.open(filePath, "wx");
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function retainPriorVersion(id, content, revision) {
  const historyDir = path.join(NOTE_HISTORY_DIR, id);
  await fs.mkdir(historyDir, { recursive: true });

  const filename = `${Date.now()}-${revision}-${crypto.randomBytes(4).toString("hex")}.md`;
  await writeDurableFile(path.join(historyDir, filename), content);

  const entries = await fs.readdir(historyDir, { withFileTypes: true });
  const versions = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map(async (entry) => ({
        name: entry.name,
        mtimeMs: (await fs.stat(path.join(historyDir, entry.name))).mtimeMs,
      }))
  );
  versions.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));

  for (const version of versions.slice(0, Math.max(0, versions.length - NOTE_HISTORY_LIMIT))) {
    await fs.rm(path.join(historyDir, version.name));
  }

  await syncDirectory(historyDir);
}

async function atomicReplaceNote(id, content) {
  const target = noteFile(id);
  const temp = path.join(
    NOTES_DIR,
    `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  );

  try {
    await writeDurableFile(temp, content);
    await fs.rename(temp, target);
    await syncDirectory(NOTES_DIR);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

async function saveNoteWithRevision(id, payload) {
  if (!payload || typeof payload.content !== "string") {
    return { status: 400, body: { error: "Expected content string" } };
  }

  const parsedOrder = parseSaveOrder(payload);
  if (parsedOrder.error) return parsedOrder.error;
  const order = parsedOrder.order;
  const content = payload.content;

  return withNoteWriteLock(id, async () => {
    let currentContent;
    try {
      currentContent = await fs.readFile(noteFile(id), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") {
        return { status: 404, body: { error: "Note not found" } };
      }
      throw error;
    }

    const currentRevision = noteRevision(currentContent);
    const lastAccepted = order ? lastAcceptedClientSave(id, order.clientId) : null;
    if (lastAccepted && order.sequence <= lastAccepted.sequence) {
      return saveConflict(id, currentRevision, "sequence_conflict");
    }

    const revisionMatches =
      typeof payload.revision === "string" && payload.revision === currentRevision;
    const continuesOwnSave =
      Boolean(order && lastAccepted) &&
      order.sequence > lastAccepted.sequence &&
      currentRevision === lastAccepted.revision;
    if (!revisionMatches && !continuesOwnSave) {
      return saveConflict(id, currentRevision);
    }

    if (content === currentContent) {
      recordAcceptedClientSave(id, order, currentRevision);
      return {
        status: 200,
        body: { ok: true, id, content, revision: currentRevision },
      };
    }

    await retainPriorVersion(id, currentContent, currentRevision);

    // Catch ordinary external edits that land while the history snapshot is written.
    const latestContent = await fs.readFile(noteFile(id), "utf8");
    const latestRevision = noteRevision(latestContent);
    if (latestRevision !== currentRevision) {
      return saveConflict(id, latestRevision);
    }

    await atomicReplaceNote(id, content);
    const savedRevision = noteRevision(content);
    recordAcceptedClientSave(id, order, savedRevision);
    return {
      status: 200,
      body: { ok: true, id, content, revision: savedRevision },
    };
  });
}

async function readRequestBuffer(req, maxSize = 20_000_000) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxSize) {
      const error = new Error("Image is too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

async function saveNoteImage(req, noteId) {
  const contentType = (req.headers["content-type"] || "").split(";", 1)[0].toLowerCase();
  const extension = IMAGE_EXTENSIONS[contentType];
  if (!extension) {
    const error = new Error("Unsupported image type");
    error.status = 415;
    throw error;
  }

  const image = await readRequestBuffer(req);
  if (!image.length) {
    const error = new Error("Image is empty");
    error.status = 400;
    throw error;
  }

  await fs.mkdir(NOTE_MEDIA_DIR, { recursive: true });
  const filename = `${noteId}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}${extension}`;
  await fs.writeFile(path.join(NOTE_MEDIA_DIR, filename), image, { flag: "wx" });
  return {
    markdownPath: `media/${filename}`,
    url: `/note-media/${filename}`,
  };
}

async function sendJson(res, value, status = 200) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": MIME[".json"],
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function sendText(res, text, status = 200) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  res.end(text);
}

async function sendStatic(res, filePath) {
  const ext = path.extname(filePath);
  const body = await fs.readFile(filePath);
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function route(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    return sendJson(res, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/ready") {
    await fs.mkdir(NOTES_DIR, { recursive: true });
    await fs.access(NOTES_DIR);
    return sendJson(res, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(204, { "Cache-Control": "no-store" });
    return res.end();
  }

  if (req.method === "GET" && url.pathname === "/api/notes") {
    return sendJson(res, { notes: await listNotes() });
  }

  if (req.method === "POST" && url.pathname === "/api/notes/new") {
    return sendJson(res, await createNote(), 201);
  }

  const imageUpload = url.pathname.match(/^\/api\/notes\/([^/]+)\/images$/);
  if (req.method === "POST" && imageUpload) {
    const requestedNoteId = decodeURIComponent(imageUpload[1]);
    assertNoteId(requestedNoteId);
    const resolvedNoteId = await resolveNoteId(requestedNoteId);
    if (!(await exists(noteFile(resolvedNoteId)))) {
      return sendJson(res, { error: "Note not found" }, 404);
    }
    return sendJson(res, await saveNoteImage(req, resolvedNoteId), 201);
  }

  const noteId = noteIdFromPathname(url.pathname);
  if (noteId && req.method === "GET") {
    const resolvedNoteId = await resolveNoteId(noteId);
    const content = await fs.readFile(noteFile(resolvedNoteId), "utf8");
    return sendJson(res, {
      id: resolvedNoteId,
      content,
      revision: noteRevision(content),
    });
  }

  if (noteId && (req.method === "PUT" || req.method === "POST")) {
    const resolvedNoteId = await resolveNoteId(noteId);
    const result = await saveNoteWithRevision(resolvedNoteId, await readJsonRequest(req));
    return sendJson(res, result.body, result.status);
  }

  if (noteId && req.method === "DELETE") {
    const resolvedNoteId = await resolveNoteId(noteId);
    await fs.rm(noteFile(resolvedNoteId), { force: true });
    return sendJson(res, { ok: true });
  }

  if (url.pathname.startsWith("/api/")) {
    return sendJson(res, { error: "Not found" }, 404);
  }

  if (req.method === "GET" && url.pathname.startsWith("/assets/")) {
    const relative = url.pathname.replace(/^\/assets\//, "");
    const filePath = path.join(PUBLIC_DIR, relative);
    if (!filePath.startsWith(PUBLIC_DIR)) return sendText(res, "Not found", 404);
    return sendStatic(res, filePath);
  }

  if (req.method === "GET" && url.pathname.startsWith("/note-media/")) {
    const filename = decodeURIComponent(url.pathname.replace(/^\/note-media\//, ""));
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return sendText(res, "Not found", 404);
    const filePath = path.join(NOTE_MEDIA_DIR, filename);
    if (!(await exists(filePath))) return sendText(res, "Not found", 404);
    return sendStatic(res, filePath);
  }

  if (req.method === "GET" && /^\/[1-3](?:\/|$)/.test(url.pathname)) {
    const notePath = url.pathname.replace(/^\/[1-3]/, "") || "/";
    res.writeHead(302, { Location: notePath + url.search });
    return res.end();
  }

  if (req.method === "GET" && /^\/[4-8](?:\/|$)/.test(url.pathname)) {
    return sendText(res, "This design preview has been removed. Open / for the main app.", 404);
  }

  const legacyNote = url.pathname.match(/^\/n\/([^/]+)$/);
  if (req.method === "GET" && legacyNote) {
    const id = decodeURIComponent(legacyNote[1]);
    if (!NOTE_ID_PATTERN.test(id)) return sendText(res, "Not found", 404);

    res.writeHead(308, { Location: `/${await resolveNoteId(id)}` });
    return res.end();
  }

  const directLegacyNote = url.pathname.match(/^\/([^/]+)$/);
  if (req.method === "GET" && directLegacyNote) {
    const id = decodeURIComponent(directLegacyNote[1]);
    if (NOTE_ID_PATTERN.test(id)) {
      const resolvedNoteId = await resolveNoteId(id);
      if (resolvedNoteId !== id) {
        res.writeHead(308, { Location: `/${resolvedNoteId}` });
        return res.end();
      }
    }
  }

  if (req.method === "GET") {
    return sendStatic(res, path.join(PUBLIC_DIR, "index.html"));
  }

  return sendText(res, "Not found", 404);
}

function createServer() {
  return http.createServer((req, res) => {
    route(req, res).catch((error) => {
      const status = error.status || 500;
      const message = status === 500 ? "Internal server error" : error.message;
      console.error(error);
      sendJson(res, { error: message }, status).catch(() => {});
    });
  });
}

if (require.main === module) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`Local Notes running at http://${HOST}:${PORT}`);
  });
}

module.exports = {
  createServer,
  noteRevision,
};
