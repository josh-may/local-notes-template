import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { autolinkHref, liveMarkdownEditingExtensions } from "../browser-app/src/live-editor-core.mjs";

function linksAfterPaste(text) {
  const initial = EditorState.create({ extensions: liveMarkdownEditingExtensions() });
  const { state } = initial.update({ changes: { from: 0, insert: text }, userEvent: "input.paste" });
  const links = [];
  syntaxTree(state).iterate({ enter(node) {
    if (node.name === "URL") links.push(autolinkHref(state.doc.sliceString(node.from, node.to)));
  } });
  return links;
}

test("pasted local note URLs become links with their complete destination", () => {
  for (const url of [
    "http://localhost:4317/01-01-00-00-00",
    "https://localhost:4317/01-01-00-00-00?view=note#heading",
    "http://localhost/01-01-00-00-00",
    "http://localhost:4317",
    "http://127.0.0.1:4317/01-01-00-00-00",
    "https://example.com/notes",
    "http://localhost.example.com/notes",
  ]) {
    assert.deepEqual(linksAfterPaste(`See ${url} now`), [url]);
  }
});

test("local links respect Markdown boundaries and trailing punctuation", () => {
  const url = "http://localhost:4317/01-01-00-00-00";
  assert.deepEqual(linksAfterPaste(`See (${url}).`), [url]);
  assert.deepEqual(linksAfterPaste(`${url}/a(b).`), [`${url}/a(b)`]);
  assert.deepEqual(linksAfterPaste(`[${url}](https://example.com)`), [url, "https://example.com"]);
  assert.deepEqual(linksAfterPaste(`\`${url}\``), []);
  assert.deepEqual(linksAfterPaste(`prefix${url}`), []);
  assert.deepEqual(linksAfterPaste(`${url}\n\n${url}`), [url, url]);
});
