import assert from "node:assert/strict";
import test from "node:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { defaultKeymap, deleteLineBoundaryBackward, deleteLineBoundaryForward, history, redo, undo } from "@codemirror/commands";
import { keymap } from "@codemirror/view";
import { liveMarkdownEditingExtensions } from "../browser-app/src/live-editor-core.mjs";

// Match the application's keymap order. The browser supplies layout; these
// state tests supply explicit visual boundaries for soft-wrapped rows.
function editor(doc, anchor, visualStart, extensions = []) {
  const view = {
    state: EditorState.create({ doc, selection: { anchor }, extensions: [
      liveMarkdownEditingExtensions(), history(), keymap.of(defaultKeymap), extensions,
    ] }),
    moveToLineBoundary(range, forward) {
      const line = this.state.doc.lineAt(range.head);
      return EditorSelection.cursor(forward ? line.to : visualStart ?? line.from);
    },
    dispatch(spec) { this.state = spec.state || this.state.update(spec).state; },
  };
  view.dispatch = view.dispatch.bind(view);
  return view;
}

function macDelete(view, forward = false) {
  const keys = forward ? ["Cmd-Delete", "Mod-Delete"] : ["Cmd-Backspace", "Mod-Backspace"];
  const binding = view.state.facet(keymap).flat().find(binding => keys.includes(binding.mac));
  assert.equal(binding.run, forward ? deleteLineBoundaryForward : deleteLineBoundaryBackward);
  assert.equal(binding.preventDefault, true);
  return binding.run(view);
}

const paragraph = "its fun to work on difficult problems but work evolves as you progress and if you dont have guardrails to keep yourself on track you can easily get lost in the weeds.";

test("Cmd Delete after evolves preserves the suffix and neighboring paragraphs", () => {
  const doc = `above\n${paragraph}\nbelow`;
  const anchor = doc.indexOf("evolves") + "evolves".length;
  const view = editor(doc, anchor);
  macDelete(view);
  assert.equal(view.state.doc.toString(), `above\n${doc.slice(anchor)}`);
  assert.equal(view.state.selection.main.head, 6);
  assert.equal(undo(view), true);
  assert.equal(view.state.doc.toString(), doc);
  assert.equal(view.state.selection.main.head, anchor);
  assert.equal(redo(view), true);
  assert.equal(view.state.doc.toString(), `above\n${doc.slice(anchor)}`);
});

test("Cmd Delete stops at the current visual row in a wrapped paragraph", () => {
  const anchor = paragraph.indexOf("evolves") + "evolves".length;
  const visualStart = paragraph.indexOf("but work");
  const view = editor(paragraph, anchor, visualStart);
  macDelete(view);
  assert.equal(view.state.doc.toString(), paragraph.slice(0, visualStart) + paragraph.slice(anchor));
  assert.equal(view.state.selection.main.head, visualStart);
});

test("Cmd Delete deletes an exact selection without expanding to whole paragraphs", () => {
  const view = editor("above\nfirst second\nbelow", 8);
  view.dispatch({ selection: EditorSelection.range(6, 11) });
  macDelete(view);
  assert.equal(view.state.doc.toString(), "above\n second\nbelow");
});

test("code text to the right and surrounding fences survive backward deletion", () => {
  const view = editor("```js\nfirst second\n```", 11);
  macDelete(view);
  assert.equal(view.state.doc.toString(), "```js\n second\n```");
  assert.equal(view.state.selection.main.head, 6);
});

test("forward Delete removes text to the right, while read-only notes reject deletion", () => {
  const view = editor("above\nfirst second\nbelow", 11);
  macDelete(view, true);
  assert.equal(view.state.doc.toString(), "above\nfirst\nbelow");
  const readOnly = editor("unchanged", 3, undefined, EditorState.readOnly.of(true));
  assert.equal(macDelete(readOnly), false);
  assert.equal(readOnly.state.doc.toString(), "unchanged");
});
