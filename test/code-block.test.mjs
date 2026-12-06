import test from "node:test";
import assert from "node:assert/strict";
import { EditorSelection, EditorState } from "@codemirror/state";
import { moveFencedCodeLineBoundary, moveFencedCodeVertically } from "../browser-app/src/live-editor-core.mjs";
import { createFencedCodeBlock, exitFencedCode, indentFencedCode, handleMarkdownEnter, removeEmptyFencedCode, liveMarkdownEditingExtensions } from "../browser-app/src/live-editor-core.mjs";

function editor(doc, anchor = doc.length) {
  const target = { state: EditorState.create({ doc, selection: { anchor }, extensions: liveMarkdownEditingExtensions() }) };
  target.dispatch = spec => { target.state = spec.state || target.state.update(spec).state; };
  return target;
}

test("slash code creates a block and empty blocks can be removed", () => {
  const target = editor("/code");
  assert.equal(createFencedCodeBlock(target), true);
  assert.equal(target.state.doc.toString(), "```\n\n```\n");
  assert.equal(target.state.selection.main.head, 4);
  assert.equal(removeEmptyFencedCode(target), true);
  assert.equal(target.state.doc.toString(), "\n");
});

test("code preserves literal newlines, inserts spaces for Tab, and exits at EOF", () => {
  const target = editor("```python\nx\n```", 11);
  assert.equal(handleMarkdownEnter(target), true);
  assert.equal(indentFencedCode(target), true);
  assert.equal(target.state.doc.toString(), "```python\nx\n  \n```");
  assert.equal(exitFencedCode(target), true);
  assert.equal(target.state.selection.main.head, target.state.doc.length);
  assert.ok(target.state.doc.toString().endsWith("```\n"));
});

test("code commands leave prose and nested fence text alone", () => {
  const target = editor("ordinary text");
  assert.equal(exitFencedCode(target), false);
  assert.equal(indentFencedCode(target), false);
  const nested = editor("```\n/code\n```", 9);
  assert.equal(createFencedCodeBlock(nested), false);
});

test("code line shortcuts select to either boundary and retain the anchor", () => {
  const doc = "before\n```js\n  first word\nsecond word\n```\nafter";
  const target = editor(doc, doc.indexOf("word") + 2);
  const anchor = target.state.selection.main.head;
  const line = target.state.doc.lineAt(anchor);
  assert.equal(moveFencedCodeLineBoundary(target, false, true), true);
  assert.equal(target.state.selection.main.anchor, anchor);
  assert.equal(target.state.selection.main.head, line.from);
  assert.equal(moveFencedCodeLineBoundary(target, true, true), true);
  assert.equal(target.state.selection.main.anchor, anchor);
  assert.equal(target.state.selection.main.head, line.to);
  assert.equal(moveFencedCodeLineBoundary(target, false), true);
  assert.equal(target.state.selection.main.empty, true);
  assert.equal(target.state.selection.main.head, line.from);
  assert.equal(target.state.doc.toString(), doc);
});

test("code line shortcuts use the selection head across lines, including empty lines", () => {
  const doc = "```\nfirst\n\nlast\n```";
  const target = editor(doc, 6);
  target.dispatch({ selection: EditorSelection.range(6, doc.indexOf("last") + 2) });
  assert.equal(moveFencedCodeLineBoundary(target, true, true), true);
  assert.equal(target.state.selection.main.anchor, 6);
  assert.equal(target.state.selection.main.head, doc.indexOf("last") + 4);
  target.dispatch({ selection: { anchor: doc.indexOf("\n\n") + 1 } });
  assert.equal(moveFencedCodeLineBoundary(target, false, true), true);
  assert.equal(target.state.selection.main.empty, true);
});

test("code line shortcuts defer to normal navigation in prose and on fences", () => {
  for (const anchor of [2, 8, 24]) {
    const target = editor("prose\n```js\nfirst word\n```", anchor);
    assert.equal(moveFencedCodeLineBoundary(target, false, true), false);
    assert.equal(target.state.selection.main.head, anchor);
  }
});

test("arrows move one code line at a time and restore the column after short lines", () => {
  const doc = "above\n```js\nabcdef\nx\n\nuvwxyz\n```\nbelow";
  const target = editor(doc, doc.indexOf("uvwxyz") + 4);
  for (const expected of [doc.indexOf("\n\n") + 1, doc.indexOf("\nx\n") + 2, doc.indexOf("abcdef") + 4]) {
    assert.equal(moveFencedCodeVertically(target, false), true);
    assert.equal(target.state.selection.main.head, expected);
  }
  for (let i = 0; i < 3; i++) assert.equal(moveFencedCodeVertically(target, true), true);
  assert.equal(target.state.selection.main.head, doc.indexOf("uvwxyz") + 4);
  assert.equal(target.state.doc.toString(), doc);
});

test("Shift arrows extend code selection in either direction without moving its anchor", () => {
  const doc = "```\nfirst\nsecond\nthird\n```";
  const anchor = doc.indexOf("second") + 2;
  const target = editor(doc, anchor);
  moveFencedCodeVertically(target, false, true);
  assert.equal(target.state.selection.main.anchor, anchor);
  assert.equal(target.state.selection.main.head, doc.indexOf("first") + 2);
  moveFencedCodeVertically(target, true, true);
  moveFencedCodeVertically(target, true, true);
  assert.equal(target.state.selection.main.anchor, anchor);
  assert.equal(target.state.selection.main.head, doc.indexOf("third") + 2);
});

test("code arrows defer to normal navigation outside the block and at its edges", () => {
  const doc = "above\n```\nfirst\nlast\n```\nbelow";
  for (const [anchor, forward] of [[1, true], [doc.indexOf("first"), false], [doc.indexOf("last"), true]]) {
    const target = editor(doc, anchor);
    assert.equal(moveFencedCodeVertically(target, forward), false);
    assert.equal(target.state.selection.main.head, anchor);
  }
});
