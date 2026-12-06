import assert from "node:assert/strict";
import test from "node:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { DoubleSpacePeriod } from "../browser-app/src/double-space-period.mjs";
import { liveMarkdownEditingExtensions } from "../browser-app/src/live-editor-core.mjs";

function editor(doc, anchor = doc.length) {
  const gesture = new DoubleSpacePeriod();
  const view = {
    state: EditorState.create({ doc, selection: { anchor }, extensions: liveMarkdownEditingExtensions() }),
    dispatch(spec) {
      const transaction = this.state.update(spec);
      this.state = transaction.state;
      gesture.update({ docChanged: transaction.docChanged, selectionSet: Boolean(transaction.selection) });
    },
  };
  return {
    view, gesture,
    space(timeStamp = 100, extras = {}) {
      const handled = gesture.keydown({ key: " ", timeStamp, ...extras }, view);
      if (!handled) view.dispatch(view.state.replaceSelection(" "));
      return view.state.doc.toString();
    },
  };
}

test("two consecutive space presses add a period and place the cursor after it", () => {
  for (const word of ["hello", "café", "123", "你好", "𐐀"]) {
    const e = editor(word);
    assert.equal(e.space(), `${word} `);
    assert.equal(e.space(200), `${word}. `);
    assert.equal(e.view.state.selection.main.head, word.length + 2);
  }
});

test("a single space before or after an existing space stays literal", () => {
  assert.equal(editor("hello world", 5).space(), "hello  world");
  assert.equal(editor("hello ").space(), "hello  ");
});

test("a pause or held space does not create punctuation", () => {
  for (const [time, extras] of [[601, {}], [200, { repeat: true }]]) {
    const e = editor("hello");
    e.space();
    assert.equal(e.space(time, extras), "hello  ");
  }
});

test("navigation, edits, focus changes, and other keys cancel the gesture", () => {
  for (const interrupt of [
    e => { e.view.dispatch({ selection: { anchor: 0 } }); e.view.dispatch({ selection: { anchor: 6 } }); },
    e => e.view.dispatch({ selection: { anchor: 6 } }),
    e => e.view.dispatch({ changes: { from: 0, to: 1, insert: "h" } }),
    e => e.gesture.update({ focusChanged: true }),
    e => e.gesture.keydown({ key: "ArrowDown" }, e.view),
    e => e.gesture.reset(),
  ]) {
    const e = editor("hello");
    e.space();
    interrupt(e);
    assert.equal(e.space(200), "hello  ");
  }
});

test("pasted spaces and composed text are never interpreted as a gesture", () => {
  const e = editor("hello");
  e.view.dispatch(e.view.state.replaceSelection("  "));
  assert.equal(e.view.state.doc.toString(), "hello  ");
  const composed = editor("hello");
  composed.space(100, { isComposing: true });
  assert.equal(composed.space(200), "hello  ");
});

test("punctuation, indentation, selections, and code keep literal spaces", () => {
  for (const [doc, pos] of [["", 0], ["hello.", 6], ["```\nhello\n```", 9], ["`hello`", 6], ["    hello", 9]]) {
    const e = editor(doc, pos);
    e.space();
    assert.equal(e.space(200), doc.slice(0, pos) + "  " + doc.slice(pos));
  }
  const e = editor("hello");
  e.view.dispatch({ selection: EditorSelection.range(0, 5) });
  assert.equal(e.space(), " ");
  assert.equal(e.space(200), "  ");
});

test("the shortcut can start again after completing a sentence", () => {
  const e = editor("hello");
  e.space();
  e.space(200);
  e.view.dispatch(e.view.state.replaceSelection("world"));
  e.space(300);
  assert.equal(e.space(400), "hello. world. ");
});
