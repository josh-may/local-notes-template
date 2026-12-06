import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { copyWithoutQuoteMarkers, liveMarkdownEditingExtensions } from "../browser-app/src/live-editor-core.mjs";

function copy(doc, from = 0, to = doc.length) {
  const state = EditorState.create({ doc, extensions: liveMarkdownEditingExtensions() });
  return copyWithoutQuoteMarkers(state, [{ from, to }]);
}

test("copy strips nested quote prefixes and preserves paragraph breaks and links", () => {
  assert.equal(copy("Intro\n\n> Hello\n>\n> > [Link](https://example.com)\n\nEnd"),
    "Intro\n\nHello\n\n[Link](https://example.com)\n\nEnd");
});

test("copy handles partial selections using the quote's context in the note", () => {
  const doc = "> First\n> > Second\n\n```\n> Literal\n```";
  assert.equal(copy(doc, doc.indexOf("First") + 2, doc.indexOf("Second") + 3), "rst\nSec");
  assert.equal(copy(doc, doc.indexOf("> Literal"), doc.lastIndexOf("\n")), null);
  assert.equal(copy(">\n> Text", 0, 1), "");
});

test("copy preserves literal greater-than signs and list indentation", () => {
  assert.equal(copy("- > First\n  > 2 > 1\n\n> ```\n> > literal\n> ```"),
    "- First\n  2 > 1\n\n```\n> literal\n```");
});
