import { GFM, parser } from "@lezer/markdown";

const pasteParser = parser.configure(GFM);

export function stripPastedBold(text) {
  const markers = [];
  pasteParser.parse(text).iterate({
    enter(node) {
      if (node.name === "EmphasisMark" && node.node.parent?.name === "StrongEmphasis") {
        markers.push({ from: node.from, to: node.to });
      }
    },
  });

  let result = "";
  let offset = 0;
  for (const { from, to } of markers) {
    result += text.slice(offset, from);
    offset = to;
  }
  return result + text.slice(offset);
}
