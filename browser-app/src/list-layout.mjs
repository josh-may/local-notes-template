import { syntaxTree } from "@codemirror/language";

// Derive layout from parsed list items, never from bullet-looking prose.
// Nested items replace their parent's layout for the lines they own.
export function listLineLayouts(state) {
  const lines = new Map();
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "Table") {
        for (let n = state.doc.lineAt(node.from).number; n <= state.doc.lineAt(node.to).number; n++) {
          lines.delete(state.doc.line(n).from);
        }
        return false;
      }
      if (node.name !== "ListItem") return;
      const marker = node.node.getChild("ListMark");
      if (!marker) return;
      let depth = 0;
      for (let parent = node.node.parent; parent; parent = parent.parent) {
        if (parent.name === "ListItem") depth++;
      }
      const first = state.doc.lineAt(marker.from);
      const markerWidth = marker.to - marker.from + 1;
      const contentColumn = marker.to - first.from + 1;
      for (let n = first.number; n <= state.doc.lineAt(node.to).number; n++) {
        const line = state.doc.line(n);
        if (!line.text.trim()) continue;
        const leading = line.text.match(/^ */)[0].length;
        lines.set(line.from, {
          from: line.from,
          hideTo: n === first.number ? marker.from : line.from + Math.min(leading, contentColumn),
          first: n === first.number,
          depth,
          markerWidth,
        });
      }
    },
  });
  return [...lines.values()].sort((a, b) => a.from - b.from);
}
