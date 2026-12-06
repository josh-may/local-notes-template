import test from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { history, undo, redo } from "@codemirror/commands";
import { deleteMarkupBackward } from "@codemirror/lang-markdown";
import { handleMarkdownEnter, indentMarkdownList, insertLiteralNewline, liveMarkdownEditingExtensions } from "../browser-app/src/live-editor-core.mjs";

function editor(doc, anchor = doc.length, head = anchor) {
  const target = { state: EditorState.create({ doc, selection: { anchor, head },
    extensions: [...liveMarkdownEditingExtensions(), history()] }) };
  target.dispatch = spec => { target.state = spec.state || target.state.update(spec).state; };
  return target;
}
const value = target => target.state.doc.toString();

test("Enter continues every bullet, including after prose and blank lines", () => {
  for (const marker of ["-", "*", "+"]) {
    const target = editor(`Heading\n\n${marker} first`);
    for (const word of ["second", "third", "fourth"]) {
      handleMarkdownEnter(target);
      assert.ok(value(target).endsWith(`\n${marker} `));
      target.dispatch(target.state.replaceSelection(word));
    }
    assert.equal(value(target), `Heading\n\n${marker} first\n${marker} second\n${marker} third\n${marker} fourth`);
  }
});

test("Enter on any empty bullet exits without adding blank list items", () => {
  for (const doc of ["- ", "- first\n- ", "- first\n- second\n- "]) {
    const target = editor(doc);
    handleMarkdownEnter(target);
    assert.equal(value(target), doc.slice(0, -2));
  }
});

test("Enter splits an item at the caret and continues nested and ordered lists", () => {
  for (const [doc, anchor, expected] of [
    ["- first second", 8, "- first\n- second"],
    ["- parent\n  - child", 18, "- parent\n  - child\n  - "],
    ["1. first\n2. second", 18, "1. first\n2. second\n3. "],
    ["- parent\n  - child\n  - ", 23, "- parent\n  - child\n- "],
  ]) {
    const target = editor(doc, Math.min(anchor, doc.length));
    handleMarkdownEnter(target);
    assert.equal(value(target), expected);
  }
});

test("Tab and Shift-Tab indent and outdent list items and selected lines", () => {
  const target = editor("- parent\n- child\n- sibling", 9, 26);
  assert.equal(indentMarkdownList(target), true);
  assert.equal(value(target), "- parent\n  - child\n  - sibling");
  assert.equal(indentMarkdownList(target, true), true);
  assert.equal(value(target), "- parent\n- child\n- sibling");
  for (const doc of ["plain prose", "```\n- code\n```", "    - code"]) {
    const code = editor(doc, doc.indexOf("code") >= 0 ? doc.indexOf("code") + 4 : doc.length);
    assert.equal(indentMarkdownList(code), false);
    assert.equal(value(code), doc);
  }
});

test("Shift-Enter stays literal; code and prose keep ordinary Enter", () => {
  const target = editor("- first");
  insertLiteralNewline(target);
  assert.equal(value(target), "- first\n");
  for (const [doc, anchor, expected] of [
    ["plain prose", 11, "plain prose\n"],
    ["```\n- code\n```", 10, "```\n- code\n\n```"],
  ]) {
    const target = editor(doc, anchor);
    handleMarkdownEnter(target);
    assert.equal(value(target), expected);
  }
});

test("Backspace removes list markup and list continuation supports undo/redo", () => {
  const empty = editor("- first\n- ");
  assert.equal(deleteMarkupBackward(empty), true);
  assert.equal(value(empty), "- first\n  ");
  assert.equal(deleteMarkupBackward(empty), true);
  assert.equal(value(empty), "- first\n");
  const target = editor("- first\n- second");
  handleMarkdownEnter(target);
  assert.equal(value(target), "- first\n- second\n- ");
  assert.equal(undo(target), true);
  assert.equal(value(target), "- first\n- second");
  assert.equal(redo(target), true);
  assert.equal(value(target), "- first\n- second\n- ");
});
