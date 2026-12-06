import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { textLineSelection } from "../browser-app/src/line-selection.mjs";

function fixture(doc) {
  return { state: EditorState.create({ doc }), posAtCoords: ({ x }) => x };
}
const click = (position, detail = 3) => ({ button: 0, detail, clientX: position, clientY: 0 });

test("triple-click selects line text without its newline or the next blank line", () => {
  const view = fixture("first line\n\nlast line");
  const event = click(3);
  const selection = textLineSelection(view, event).get(event, false, false).main;
  assert.equal(view.state.sliceDoc(selection.from, selection.to), "first line");
  const blank = click(11);
  assert.ok(textLineSelection(view, blank).get(blank, false, false).main.empty);
  const last = click(15);
  const lastRange = textLineSelection(view, last).get(last, false, false).main;
  assert.equal(view.state.sliceDoc(lastRange.from, lastRange.to), "last line");
});

test("triple-click drag selects whole lines without a trailing newline in either direction", () => {
  const view = fixture("one\ntwo\nthree\n");
  for (const [start, end] of [[1, 5], [5, 1]]) {
    const range = textLineSelection(view, click(start)).get(click(end), false, false).main;
    assert.equal(view.state.sliceDoc(range.from, range.to), "one\ntwo");
  }
});

test("ordinary clicks retain default selection behavior", () => {
  const view = fixture("some text");
  assert.equal(textLineSelection(view, click(2, 1)), null);
  assert.equal(textLineSelection(view, click(2, 2)), null);
});
