import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { history, undo, redo } from "@codemirror/commands";
import { liveMarkdownEditingExtensions } from "../browser-app/src/live-editor-core.mjs";

test("pasting, undoing and redoing preserves Markdown emphasis and code", () => {
  let state = EditorState.create({ extensions: [liveMarkdownEditingExtensions(), history()] });
  const markdown = "**Ready for review.**\n\n- **Flow:** Idea → Upload\n  - __Nested__ and `sku`\n\n```\n**literal**\n```";
  state = state.update({ changes: { from: 0, insert: markdown }, userEvent: "input.paste" }).state;
  assert.equal(state.doc.toString(), markdown);
  const target = { get state() { return state; }, dispatch(transaction) { state = transaction.state; } };
  assert.equal(undo(target), true);
  assert.equal(state.doc.toString(), "");
  assert.equal(redo(target), true);
  assert.equal(state.doc.toString(), markdown);
});
