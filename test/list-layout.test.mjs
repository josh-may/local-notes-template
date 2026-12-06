import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { liveMarkdownEditingExtensions } from "../browser-app/src/live-editor-core.mjs";
import { listLineLayouts } from "../browser-app/src/list-layout.mjs";

function layouts(doc) {
  const state = EditorState.create({ doc, extensions: liveMarkdownEditingExtensions() });
  return listLineLayouts(state).map(item => ({ ...item, text: state.doc.lineAt(item.from).text.slice(item.hideTo - item.from) }));
}
test("nested lists and continuation lines retain their own hanging indent", () => {
  const items = layouts("- **Flow:** long text\n  continued\n  - child\n    continued child\n- next");
  assert.deepEqual(items.map(({ depth, first, text }) => [depth, first, text]), [
    [0, true, "- **Flow:** long text"], [0, false, "continued"],
    [1, true, "- child"], [1, false, "continued child"], [0, true, "- next"],
  ]);
});
test("ordered markers reserve space for all digits", () => {
  assert.deepEqual(layouts("99. item\n100. item").map(item => item.markerWidth), [4, 5]);
});
test("bullet-looking code and ordinary prose do not acquire list styling", () => {
  assert.equal(layouts("Prose\n\n```\n- literal\n```").length, 0);
  assert.equal(layouts("- parent\n\n  ```\n  - literal\n  ```").length, 1);
});
