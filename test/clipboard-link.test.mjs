import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import core from "../browser-app/public/editor-core.js";

const source = await readFile(new URL("../browser-app/public/app.js", import.meta.url), "utf8");
const handlers = source.slice(source.indexOf("async function handlePaste("), source.indexOf("function handleDragOver("))
  + source.slice(source.indexOf("function handleKeyDown("), source.indexOf("function initNotesSidebar("));

function fixture({ value = "```js\n  label\n```", selected = "label", clipboard = "https://example.com", inCode = true, readText } = {}) {
  let selection = { start: value.indexOf(selected), end: value.indexOf(selected) + selected.length };
  let prevented = false;
  const context = {
    core, console,
    state: { activeNote: "test" },
    navigator: { clipboard: { readText: readText || (async () => clipboard) } },
    editor: {
      dom: { contains: () => true },
      getValue: () => value,
      getSelection: () => selection,
      isInCodeBlock: () => inCode,
      replaceSelection: text => { value = value.slice(0, selection.start) + text + value.slice(selection.end); },
      focus() {},
    },
    applyEditorResult: result => {
      value = result.value;
      selection = { start: result.selectionStart, end: result.selectionEnd };
    },
    setStatus() {},
  };
  vm.createContext(context);
  vm.runInContext(handlers, context);
  return {
    context,
    value: () => value,
    select: next => { selection = next; },
    prevented: () => prevented,
    event: {
      target: { closest: () => null },
      clipboardData: { getData: type => type === "text/plain" ? clipboard : "", items: [] },
      preventDefault: () => { prevented = true; },
    },
  };
}

test("pasting a URL links selected code text and can update its destination", async () => {
  const target = fixture();
  await target.context.handlePaste(target.event);
  assert.equal(target.value(), "```js\n  [label](https://example.com)\n```");
  assert.equal(target.prevented(), true);
  target.event.clipboardData.getData = () => "https://example.com/new";
  await target.context.handlePaste(target.event);
  assert.equal(target.value(), "```js\n  [label](https://example.com/new)\n```");
});

test("code pastes retain literal whitespace and URLs without a selection", async () => {
  const target = fixture({ clipboard: "  first\n\n    second" });
  await target.context.handlePaste(target.event);
  assert.equal(target.value(), "```js\n    first\n\n    second\n```");
  const url = fixture({ selected: "" });
  await url.context.handlePaste(url.event);
  assert.equal(url.value(), "https://example.com```js\n  label\n```");
});

test("Cmd+P links selected text in code and prose", async () => {
  for (const inCode of [true, false]) {
    const target = fixture({ inCode, value: inCode ? "```\nlabel\n```" : "label" });
    target.context.handleKeyDown({ ...target.event, key: "p", metaKey: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(target.value(), inCode ? "```\n[label](https://example.com)\n```" : "[label](https://example.com)");
    assert.equal(target.prevented(), true);
  }
});

test("clipboard shortcut ignores invalid URLs and stale selections", async () => {
  const invalid = fixture({ clipboard: "plain text" });
  await invalid.context.linkSelectionFromClipboard();
  assert.equal(invalid.value(), "```js\n  label\n```");
  let resolveClipboard;
  const stale = fixture({ readText: () => new Promise(resolve => { resolveClipboard = resolve; }) });
  const pending = stale.context.linkSelectionFromClipboard();
  stale.select({ start: 0, end: 0 });
  resolveClipboard("https://example.com");
  await pending;
  assert.equal(stale.value(), "```js\n  label\n```");
});
