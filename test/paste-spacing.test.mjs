import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { stripPastedBold } from "../browser-app/src/paste-markdown.mjs";

const require = createRequire(import.meta.url);
const { normalizePastedText, pastedHtmlToMarkdown } = require("../browser-app/public/editor-core.js");

test("preserves pasted prose paragraph gaps", () => {
  assert.equal(
    normalizePastedText("First paragraph.\r\n\r\nSecond paragraph.\n\n\nThird paragraph."),
    "First paragraph.\n\nSecond paragraph.\n\n\nThird paragraph."
  );
});

test("keeps spacing required by Markdown blocks", () => {
  const markdown = [
    "Introduction",
    "",
    "---",
    "",
    "Body",
    "",
    "- First item",
    "- Second item",
    "",
    "Conclusion",
  ].join("\n");

  assert.equal(normalizePastedText(markdown), markdown);
});

test("keeps blank lines inside fenced code", () => {
  const markdown = "```js\nfirst();\n\nsecond();\n```\n\nAfter";
  assert.equal(normalizePastedText(markdown), markdown);
});

test("repairs paragraph gaps inside pasted Markdown tables only", () => {
  const spaced = "Before\n\n\n| Name | Paid |\n\n| --- | ---: |\n\n| a\\|b | **$833** |\n\n| next | $59 |\n\nAfter\n\nParagraph";
  const expected = "Before\n\n\n| Name | Paid |\n| --- | ---: |\n| a\\|b | **$833** |\n| next | $59 |\n\nAfter\n\nParagraph";
  assert.equal(normalizePastedText(spaced), expected);
  assert.equal(normalizePastedText(expected), expected);
  const rows = spaced.split("\n").filter(line => line.startsWith("|"));
  assert.equal(pastedHtmlToMarkdown(element("body", ...rows.map(row => element("p", row)))),
    rows.join("\n"));
  assert.equal(normalizePastedText("```md\n" + spaced + "\n```"), "```md\n" + spaced + "\n```");
  assert.equal(normalizePastedText("| prose |\n\n| more prose |"), "| prose |\n\n| more prose |");
});

// Minimal DOM fixtures exercise the converter without a browser dependency.
function element(tag, ...children) {
  return { nodeType: 1, nodeName: tag, childNodes: children.map(child =>
    typeof child === "string" ? { nodeType: 3, nodeValue: child } : child) };
}

test("imports a copied article without requiring links", () => {
  const root = element("body",
    element("h1", "shaping cycles"),
    element("p", "First paragraph."),
    element("p", "Second paragraph."),
    element("h2", "what does a good cycle look like?"),
    element("p", "build: ~1.5 months", element("br"), "cool down: ~0.5 months", element("br"), "repeat"),
    element("ul", element("li", "go camping"), element("li", "write something")));
  assert.equal(pastedHtmlToMarkdown(root),
    "# shaping cycles\n\nFirst paragraph.\n\nSecond paragraph.\n\n## what does a good cycle look like?\n\nbuild: ~1.5 months\ncool down: ~0.5 months\nrepeat\n\n- go camping\n- write something");
});

test("preserves nested list indentation and ordered list starts", () => {
  const list = element("ol", element("li", "parent", element("ul", element("li", "child"))), element("li", "next"));
  list.getAttribute = key => key === "start" ? "3" : null;
  assert.equal(pastedHtmlToMarkdown(element("body", list)), "3. parent\n   - child\n4. next");
});

test("preserves HTML code whitespace and embedded fences", () => {
  const code = "  first();\n\n\n    second();\n```\n";
  assert.equal(pastedHtmlToMarkdown(element("body", element("pre", element("code", code)))),
    "````\n  first();\n\n\n    second();\n```\n````");
});

test("imports emphasis and ignores executable clipboard content", () => {
  const root = element("body", element("p", element("strong", "bold"), " and ", element("em", "italic")), element("script", "bad()"));
  assert.equal(pastedHtmlToMarkdown(root), "bold and *italic*");
});

test("imports HTML tables with headers, formatting, empty cells and escaped pipes", () => {
  const root = element("body", element("p", "Before"), element("table",
    element("thead", element("tr", element("th", "Period"), element("th", "Rate"))),
    element("tbody",
      element("tr", element("td", "before | launch"), element("td", element("strong", "2.63%"))),
      element("tr", element("td", element("p", "after"), element("p", "launch")), element("td", "")))),
    element("p", "After"));
  assert.equal(pastedHtmlToMarkdown(root),
    "Before\n\n| Period | Rate |\n| --- | --- |\n| before \\| launch | 2.63% |\n| after launch |  |\n\nAfter");
});

test("pads uneven HTML table rows and supports tables without explicit section elements", () => {
  assert.equal(pastedHtmlToMarkdown(element("body", element("table",
    element("tr", element("td", "A"), element("td", "B")),
    element("tr", element("td", "value"))))), "| A | B |\n| --- | --- |\n| value |  |");
});

test("turns Slack's copied bullet glyphs into a tidy nested Markdown list", () => {
  const slack = [
    "Feedback:",
    "",
    "",
    "• Chase it down first. Confirm it..",
    "• Back out the clicks we already get. .",
    "◦ Baseline = 176 a month (scaled to 30).",
    "■ Projected = 210 a month.",
    "◦ The case runs about 5..",
    "• Shell: .",
    "◦ Step 2: How many clicks? .",
    "• Baseline clicks.",
    "◦ Step 3: Revenue?.",
  ].join("\n");
  assert.equal(pastedHtmlToMarkdown(element("body", ...slack.split("\n").flatMap(line => [line, element("br")]))), [
    "Feedback:",
    "",
    "- Chase it down first. Confirm it.",
    "- Back out the clicks we already get.",
    "  - Baseline = 176 a month (scaled to 30)",
    "    - Projected = 210 a month",
    "  - The case runs about 5.",
    "- Shell:",
    "  - Step 2: How many clicks?",
    "    - Baseline clicks",
    "  - Step 3: Revenue?",
  ].join("\n"));
});

test("keeps ordinary periods on text bullets without Slack's doubled punctuation", () => {
  assert.equal(normalizePastedText("• One.\n• Two."), "- One.\n- Two.");
});

test("joins flat sibling lists into one tight list using depth attributes", () => {
  const list = (indent, ...items) => Object.assign(element("ul", ...items.map(text => element("li", text))),
    { getAttribute: key => key === "data-indent" ? String(indent) : null });
  const root = element("body", element("p", "Intro"), list(0, "top"), list(1, "child"), list(2, "grandchild"), list(0, "next"));
  assert.equal(pastedHtmlToMarkdown(root), "Intro\n\n- top\n  - child\n    - grandchild\n- next");
});

test("drops empty formatting and keeps spaces outside emphasis markers", () => {
  const root = element("body", element("p", element("b", " "), element("b", "Step 2: "), "How many?"));
  assert.equal(pastedHtmlToMarkdown(root), "Step 2: How many?");
});

test("removes Markdown bold markers while preserving italics and literal code", () => {
  const text = "**one** __two__ ***three*** [**four**](https://example.com) `**code**`";
  assert.equal(stripPastedBold(text), "one two *three* [four](https://example.com) `**code**`");
  assert.equal(stripPastedBold("Before\n\n```md\n**example**\n```"), "Before\n\n```md\n**example**\n```");
  assert.equal(stripPastedBold("| **A** |\n| --- |\n| __B__ |"), "| A |\n| --- |\n| B |");
});
