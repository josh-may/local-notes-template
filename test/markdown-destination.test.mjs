import assert from "node:assert/strict";
import test from "node:test";
import { parser } from "@lezer/markdown";
import core from "../browser-app/public/editor-core.js";

function assertDestination(markdown, expected, type = "Link") {
  const tree = parser.parse(markdown);
  let destination;
  tree.iterate({ enter(node) {
    if (node.name === "URL" && node.node.parent.name === type) {
      destination = markdown.slice(node.from, node.to).replace(/\\([\\()])/g, "$1");
    }
  } });
  assert.equal(destination, expected, markdown);
}

for (const url of [
  "https://example.com/Page_(topic)",
  "https://example.com/a(b",
  "https://example.com/a)b",
  "https://example.com/a\\b",
  "https://example.com/a b",
]) {
  test(`link, image, and HTML paste preserve destination ${url}`, () => {
    const expected = url.replace(/ /g, "%20");
    const link = core.linkSelection("label", 0, 5, url);
    assertDestination(link.value, expected);
    const updated = core.linkSelection(link.value, link.selectionStart, link.selectionEnd, "https://example.com/new");
    assert.equal(updated.value, "[label](https://example.com/new)");
    assertDestination(core.insertImageMarkdown("", 0, 0, url).value, expected, "Image");
    const html = {
      nodeType: 1, nodeName: "a", getAttribute: () => url,
      childNodes: [{ nodeType: 3, nodeValue: "label" }],
    };
    assertDestination(core.pastedHtmlToMarkdown({ childNodes: [html] }), expected);
  });
}
