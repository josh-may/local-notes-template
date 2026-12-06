import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);

test("saving and reopening a note preserves pasted Markdown formatting", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-notes-formatting-"));
  const previous = process.env.MAIN_NOTES_DIR;
  process.env.MAIN_NOTES_DIR = directory;
  const { createServer, noteRevision } = require("../browser-app/server.js");
  const server = createServer();
  try {
    await mkdir(path.join(directory, "notes"));
    await writeFile(path.join(directory, "notes/n1.md"), "");
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/notes/n1`;
    const content = "# Heading\n\nFirst **bold** paragraph.\n\nSecond *italic* paragraph.\n\n- Item\n  - Nested\n\n```\n  code\n\n  more\n```";
    const expected = content;
    const saved = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, revision: noteRevision("") }) });
    assert.equal(saved.status, 200);
    assert.equal(await readFile(path.join(directory, "notes/n1.md"), "utf8"), expected);
    const reopened = await (await fetch(url)).json();
    assert.equal(reopened.content, expected);
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    if (previous === undefined) delete process.env.MAIN_NOTES_DIR;
    else process.env.MAIN_NOTES_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
