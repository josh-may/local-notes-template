import { Autolink, parser, Strikethrough, Table } from "@lezer/markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  markdown,
  deleteMarkupBackward,
  insertNewlineContinueMarkupCommand,
} from "@codemirror/lang-markdown";
import { countColumn, findColumn, EditorSelection, EditorState, Prec } from "@codemirror/state";
import { deleteLine, indentMore, indentLess } from "@codemirror/commands";
import { keymap } from "@codemirror/view";

// GFM autolinks require a dotted hostname, excluding our own localhost URLs.
export const localhostAutolink = {
  parseInline: [{
    name: "LocalhostAutolink",
    before: "Autolink",
    parse(cx, next, start) {
      if (next !== 104 && next !== 72) return -1;
      const pos = start - cx.offset;
      if (pos && /\w/.test(cx.text[pos - 1])) return -1;
      const match = /^https?:\/\/localhost(?::\d+)?(?=$|[\s/?#<),!;]|\.(?=\s|$))(?:[/?#][^\s<]*)?/i.exec(cx.text.slice(pos));
      if (!match) return -1;
      let url = match[0];
      if (cx.hasOpenLink) url = /([^\[\]]|\[[^\]]*\])*/.exec(url)[0];
      // Apply the same trailing punctuation rules as ordinary GFM URLs.
      for (;;) {
        if (/[?!.,:*_~]$/.test(url) || (url.endsWith(")")
          && (url.match(/\)/g) || []).length > (url.match(/\(/g) || []).length)) {
          url = url.slice(0, -1);
        } else {
          const entity = /&(?:#\d+|#x[a-f\d]+|\w+);$/.exec(url);
          if (!entity) break;
          url = url.slice(0, entity.index);
        }
      }
      return cx.addElement(cx.elt("URL", start, start + url.length));
    },
  }],
};

export const liveMarkdownExtensions = Object.freeze([Strikethrough, Autolink, localhostAutolink, Table]);

export function recordQuotePrefix(prefixes, doc, mark) {
  const line = doc.lineAt(mark.from);
  const from = prefixes.get(line.from)?.from ?? mark.from;
  const to = /[ \t]/.test(doc.sliceString(mark.to, mark.to + 1)) ? mark.to + 1 : mark.to;
  prefixes.set(line.from, { from, to });
}

export function copyWithoutQuoteMarkers(state, ranges) {
  const { doc } = state;
  const upto = ranges.at(-1).to;
  const tree = ensureSyntaxTree(state, upto) ?? parser.configure(liveMarkdownExtensions).parse(doc.toString());
  let changed = false;
  const content = ranges.map(({ from, to }) => {
    const prefixes = new Map();
    tree.iterate({
      from: doc.lineAt(from).from,
      to,
      enter(node) {
        if (node.name === "QuoteMark") recordQuotePrefix(prefixes, doc, node);
      },
    });

    let offset = from;
    let text = "";
    for (const prefix of prefixes.values()) {
      const start = Math.max(from, prefix.from);
      const end = Math.min(to, prefix.to);
      if (start >= end) continue;
      text += state.sliceDoc(offset, start);
      offset = end;
      changed = true;
    }
    return text + state.sliceDoc(offset, to);
  });
  return changed ? content.join(state.lineBreak) : null;
}

export function autolinkHref(value) {
  const source = String(value ?? "").trim();
  if (/^(https?:|mailto:|vscode:)/i.test(source)) return source;
  if (/^www\./i.test(source)) return `https://${source}`;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(source)) return `mailto:${source}`;
  return "";
}

export function parsedLinkFromNode(node) {
  if (!node || node.name !== "Link") return null;
  const marks = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "LinkMark") marks.push(child);
  }
  if (marks.length < 2) return null;
  return {
    from: node.from,
    to: node.to,
    labelFrom: marks[0].to,
    labelTo: marks[1].from,
  };
}

function pointTouchesRectY(clientY, rect) {
  return Number(clientY) >= Number(rect.top) && Number(clientY) <= Number(rect.bottom);
}

/** Map clicks beside the visible label to the hidden Markdown link boundary. */
export function linkBoundaryNearClick(link, clientX, clientY, rects, threshold = 8) {
  const boxes = Array.from(rects || []);
  if (!boxes.length) return null;

  const x = Number(clientX);
  const distance = Math.max(0, Number(threshold) || 0);
  const first = boxes[0];
  const last = boxes[boxes.length - 1];

  if (
    pointTouchesRectY(clientY, first)
    && x >= Number(first.left) - distance
    && x < Number(first.left)
  ) {
    return link.from;
  }

  if (
    pointTouchesRectY(clientY, last)
    && x > Number(last.right)
    && x <= Number(last.right) + distance
  ) {
    return link.to;
  }

  return null;
}

function literalNewlineTransaction(state) {
  return state.update(state.changeByRange((range) => ({
    changes: { from: range.from, to: range.to, insert: state.lineBreak },
    range: EditorSelection.cursor(range.from + state.lineBreak.length),
  })), {
    scrollIntoView: true,
    userEvent: "input",
  });
}

export function insertLiteralNewline({ state, dispatch }) {
  dispatch(literalNewlineTransaction(state));
  return true;
}

function fencedCodeNodeAt(state, position) {
  for (const bias of [-1, 1]) {
    let node = syntaxTree(state).resolveInner(position, bias);
    for (; node; node = node.parent) {
      if (node.name === "FencedCode") return node;
    }
  }
  return null;
}

function fencedCodeStructure(state, node) {
  if (!node || node.name !== "FencedCode") return null;
  const marks = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "CodeMark") marks.push(child);
  }
  if (marks.length < 2) return null;

  const openingLine = state.doc.lineAt(marks[0].from);
  const closingLine = state.doc.lineAt(marks[marks.length - 1].from);
  const firstContentLine = openingLine.number + 1;
  const lastContentLine = closingLine.number - 1;
  const hasContentLine = firstContentLine <= lastContentLine;

  return {
    from: node.from,
    to: node.to,
    contentFrom: hasContentLine
      ? state.doc.line(firstContentLine).from
      : closingLine.from,
    contentTo: hasContentLine
      ? state.doc.line(lastContentLine).to
      : closingLine.from,
  };
}

export function fencedCodeForSelection(state, selection) {
  const node = fencedCodeNodeAt(state, selection.from);
  const structure = fencedCodeStructure(state, node);
  if (!structure) return null;
  const endNode = fencedCodeNodeAt(state, selection.to);
  if (!endNode || endNode.from !== node.from || endNode.to !== node.to) return null;
  if (selection.from < structure.contentFrom || selection.to > structure.contentTo) return null;
  return structure;
}

function lineStartsFence(line) {
  const match = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
  if (!match || (match[1][0] === "`" && match[2].includes("`"))) return null;
  return { marker: match[1][0], length: match[1].length };
}

function lineClosesFence(line, fence) {
  const match = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
  return Boolean(
    match
    && match[1][0] === fence.marker
    && match[1].length >= fence.length
  );
}

/** Detect fence context without relying on CodeMirror's bounded background parse. */
function isInsideFencedCodeBeforeLine(state, lineNumber) {
  let openFence = null;
  for (let number = 1; number < lineNumber; number += 1) {
    const text = state.doc.line(number).text;
    if (openFence) {
      if (lineClosesFence(text, openFence)) openFence = null;
    } else {
      openFence = lineStartsFence(text);
    }
  }
  return Boolean(openFence);
}

function fencedCodeBlockChange(state, line, opening, indentation) {
  const replacement = `${opening}${state.lineBreak}${state.lineBreak}${indentation}\`\`\`${state.lineBreak}`;
  return {
    from: line.from,
    to: line.to,
    insert: replacement,
    anchor: line.from + opening.length + state.lineBreak.length,
  };
}

/** Complete a fence as soon as its third backtick (or a fallback space) is typed. */
export function fencedCodeInputChange(state, from, to, insertedText) {
  if (from !== to || (insertedText !== "`" && insertedText !== " ")) return null;

  const line = state.doc.lineAt(from);
  if (from !== line.to) return null;

  const opening = insertedText === "`" ? `${line.text}\`` : line.text;
  const fence = opening.match(/^([ \t]{0,3})```([\w.+-]*)$/);
  if (!fence || isInsideFencedCodeBeforeLine(state, line.number)) return null;

  return fencedCodeBlockChange(state, line, opening, fence[1]);
}

/** Turn a fence trigger into a complete Markdown block and enter its first line. */
export function createFencedCodeBlock({ state, dispatch }) {
  if (state.selection.ranges.length !== 1) return false;
  const selection = state.selection.main;
  if (!selection.empty) return false;

  const line = state.doc.lineAt(selection.head);
  if (selection.head !== line.to) return false;
  const fence = line.text === "/code" ? [line.text, ""] : line.text.match(/^([ \t]{0,3})```([\w.+-]*)$/);
  if (!fence) return false;
  if (isInsideFencedCodeBeforeLine(state, line.number)) return false;

  const change = fencedCodeBlockChange(state, line, line.text === "/code" ? "```" : line.text, fence[1]);
  dispatch({
    changes: { from: change.from, to: change.to, insert: change.insert },
    selection: { anchor: change.anchor },
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
}

/** Backspace/Delete on a pristine block returns to a normal blank line. */
export function removeEmptyFencedCode({ state, dispatch }) {
  if (state.selection.ranges.length !== 1) return false;
  const selection = state.selection.main;
  if (!selection.empty) return false;

  const structure = fencedCodeForSelection(state, selection);
  if (!structure || state.doc.sliceString(structure.contentFrom, structure.contentTo)) return false;

  let to = structure.to;
  const following = state.doc.sliceString(to, to + state.lineBreak.length * 2);
  if (following === state.lineBreak.repeat(2)) to += state.lineBreak.length;
  dispatch({
    changes: { from: structure.from, to, insert: "" },
    selection: { anchor: structure.from },
    scrollIntoView: true,
    userEvent: "delete",
  });
  return true;
}

export function exitFencedCode({ state, dispatch }) {
  const block = fencedCodeForSelection(state, state.selection.main);
  if (!block) return false;
  const atEnd = block.to === state.doc.length;
  dispatch({
    ...(atEnd ? { changes: { from: block.to, insert: state.lineBreak } } : {}),
    selection: { anchor: block.to + state.lineBreak.length },
    scrollIntoView: true,
  });
  return true;
}

export function indentFencedCode({ state, dispatch }) {
  if (!fencedCodeForSelection(state, state.selection.main)) return false;
  dispatch(state.replaceSelection("  "));
  return true;
}

// Empty bullets exit immediately, including the second item in a list.
const continueMarkdown = insertNewlineContinueMarkupCommand({ nonTightLists: false });

export function handleMarkdownEnter(target) {
  return createFencedCodeBlock(target)
    || continueMarkdown(target)
    || insertLiteralNewline(target);
}

/** Keep Tab scoped to lists so ordinary prose retains normal focus navigation. */
export function indentMarkdownList(target, outdent = false) {
  const { state } = target;
  const tree = syntaxTree(state);
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from);
    const last = state.doc.lineAt(range.to);
    for (let number = first.number; number <= last.number; number++) {
      const line = state.doc.line(number);
      if (number > first.number && line.from === range.to) break;
      let node = tree.resolveInner(line.to, -1);
      while (node && node.name !== "ListItem") {
        if (node.name === "FencedCode" || node.name === "CodeBlock") return false;
        node = node.parent;
      }
      if (!node) return false;
    }
  }
  return (outdent ? indentLess : indentMore)(target);
}

export function moveFencedCodeLineBoundary(view, forward, extend = false) {
  const { state } = view;
  if (!state.selection.ranges.every(range =>
    fencedCodeForSelection(state, EditorSelection.cursor(range.head)))) return false;

  const ranges = state.selection.ranges.map(range => {
    const line = state.doc.lineAt(range.head);
    const head = forward ? line.to : line.from;
    return extend
      ? EditorSelection.range(range.anchor, head)
      : EditorSelection.cursor(head);
  });
  view.dispatch({
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

export function moveFencedCodeVertically(view, forward, extend = false) {
  const { state } = view;
  const width = view.defaultCharacterWidth || 1;
  const ranges = [];
  for (const range of state.selection.ranges) {
    const block = fencedCodeForSelection(state, EditorSelection.cursor(range.head));
    if (!block) return false;
    if (!extend && !range.empty) {
      ranges.push(EditorSelection.cursor(forward ? range.to : range.from));
      continue;
    }
    const line = state.doc.lineAt(range.head);
    const number = line.number + (forward ? 1 : -1);
    // Let normal navigation handle leaving the first or last code line.
    if (number < state.doc.lineAt(block.contentFrom).number ||
        number > state.doc.lineAt(block.contentTo).number) return false;
    const next = state.doc.line(number);
    const goal = range.goalColumn ?? countColumn(line.text.slice(0, range.head - line.from), state.tabSize) * width;
    const head = next.from + findColumn(next.text, goal / width, state.tabSize);
    ranges.push(extend
      ? EditorSelection.range(range.anchor, head, goal)
      : EditorSelection.cursor(head, 0, undefined, goal));
  }
  view.dispatch({
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

/**
 * Install Markdown parsing without its competing high-priority keymap, then
 * install one ordered editing layer for lists, prose, and fenced code.
 */
export function liveMarkdownEditingExtensions() {
  return [
    markdown({ extensions: liveMarkdownExtensions, addKeymap: false }),
    Prec.high(keymap.of([
      { key: "Mod-Shift-k", run: deleteLine, preventDefault: true },
      // Move through actual code lines without hit-testing hidden fence geometry.
      { key: "ArrowUp", run: view => moveFencedCodeVertically(view, false), shift: view => moveFencedCodeVertically(view, false, true) },
      { key: "ArrowDown", run: view => moveFencedCodeVertically(view, true), shift: view => moveFencedCodeVertically(view, true, true) },
      // Keep Cmd-Backspace/Delete in the default keymap: they delete from
      // the caret to a visible line boundary, including soft-wrapped lines.
      // Code blocks have padded lines and hidden fences. Use text boundaries
      // instead of the default command's visual coordinate lookup.
      { mac: "Cmd-ArrowLeft", run: view => moveFencedCodeLineBoundary(view, false), shift: view => moveFencedCodeLineBoundary(view, false, true) },
      { mac: "Cmd-ArrowRight", run: view => moveFencedCodeLineBoundary(view, true), shift: view => moveFencedCodeLineBoundary(view, true, true) },
      { key: "Enter", run: handleMarkdownEnter, shift: insertLiteralNewline },
      { key: "Mod-Enter", run: exitFencedCode },
      { key: "Tab", run: target => indentFencedCode(target) || indentMarkdownList(target),
        shift: target => indentMarkdownList(target, true) },
      { key: "Backspace", run: target => removeEmptyFencedCode(target) || deleteMarkupBackward(target) },
      { key: "Delete", run: removeEmptyFencedCode },
    ])),
  ];
}

function finiteInteger(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function clamp(value, length) {
  return Math.max(0, Math.min(length, finiteInteger(value)));
}

export function clampSelection(length, start, end = start) {
  const from = clamp(start, length);
  const to = clamp(end, length);
  return from <= to ? { start: from, end: to } : { start: to, end: from };
}

export function rangesTouch(ranges, from, to) {
  return ranges.some((range) => {
    // Empty selections deliberately include both boundaries. A caret immediately
    // before or after hidden syntax must be able to reveal and enter it.
    if (range.empty) return range.head >= from && range.head <= to;
    return range.from <= to && range.to >= from;
  });
}

export function insertedSelection(textLength, selectionStart, selectionEnd) {
  if (selectionStart == null) return { start: textLength, end: textLength };
  return clampSelection(textLength, selectionStart, selectionEnd ?? selectionStart);
}
