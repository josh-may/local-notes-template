import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { parser, Autolink } from "@lezer/markdown";
import { EditorSelection, EditorState, Facet } from "@codemirror/state";
import {
  autolinkHref,
  clampSelection,
  copyWithoutQuoteMarkers,
  fencedCodeInputChange,
  fencedCodeForSelection,
  insertedSelection,
  linkBoundaryNearClick,
  liveMarkdownEditingExtensions,
  localhostAutolink,
  parsedLinkFromNode,
  rangesTouch,
  recordQuotePrefix,
} from "./live-editor-core.mjs";
import {
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
  ViewPlugin,
  WidgetType,
} from "@codemirror/view";
import { restoreEditorHistory, serializeEditorHistory } from "./editor-history.mjs";
import { listLineLayouts } from "./list-layout.mjs";
import { doubleSpacePeriod } from "./double-space-period.mjs";
import { stripPastedBold } from "./paste-markdown.mjs";
import { tablePreview } from "./table-preview.mjs";
import { textLineSelection } from "./line-selection.mjs";

const fontSamplesMode = Facet.define({ combine: (values) => values.some(Boolean) });

const hyperlinksOnlyMode = Facet.define({ combine: (values) => values.some(Boolean) });

const headingPattern = /^ATXHeading([1-6])$/;
const localMediaName = /^[A-Za-z0-9._-]+$/;
// Parse links in code as inline text, without interpreting code as block markup.
const codeLinkParser = parser.configure([Autolink, localhostAutolink, {
  remove: ["IndentedCode", "FencedCode", "Blockquote", "HorizontalRule", "BulletList",
    "OrderedList", "ATXHeading", "HTMLBlock", "SetextHeading", "LinkReference"],
}]);

function selectionTouches(state, from, to) {
  return rangesTouch(state.selection.ranges, from, to);
}

function childNodes(node) {
  const nodes = [];
  for (let child = node.firstChild; child; child = child.nextSibling) nodes.push(child);
  return nodes;
}

function markdownUrlText(state, node, offset = 0) {
  const urlNode = childNodes(node).find((child) => child.name === "URL");
  if (!urlNode) return "";
  return state.doc.sliceString(urlNode.from + offset, urlNode.to + offset).replace(/\\([\\()[\]])/g, "$1").trim();
}

function standaloneUrl(state, node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === "Link" || parent.name === "Image") return "";
  }
  return autolinkHref(state.doc.sliceString(node.from, node.to));
}

function safeImageUrl(source) {
  if (source.startsWith("media/")) {
    const filename = source.slice("media/".length);
    return localMediaName.test(filename) ? `/note-media/${encodeURIComponent(filename)}` : "";
  }

  if (source.startsWith("/note-media/")) {
    const filename = source.slice("/note-media/".length);
    return localMediaName.test(filename) ? `/note-media/${encodeURIComponent(filename)}` : "";
  }

  return /^https?:/i.test(source) ? source : "";
}

function imageAltText(state, node) {
  const marks = childNodes(node).filter((child) => child.name === "LinkMark");
  if (marks.length < 2) return "Image";
  return state.doc.sliceString(marks[0].to, marks[1].from) || "Image";
}

class ImagePreviewWidget extends WidgetType {
  constructor(source, alt, from) {
    super();
    this.source = source;
    this.alt = alt;
    this.from = from;
  }

  eq(other) {
    return other.source === this.source && other.alt === this.alt && other.from === this.from;
  }

  toDOM(view) {
    const wrapper = document.createElement("span");
    wrapper.className = "ln-image-preview";
    wrapper.setAttribute("contenteditable", "false");

    const image = document.createElement("img");
    image.src = this.source;
    image.alt = this.alt;
    image.loading = "lazy";
    image.addEventListener("error", () => wrapper.classList.add("ln-image-fallback"));
    wrapper.append(image);

    wrapper.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: Math.min(this.from, view.state.doc.length) } });
      view.focus();
    });

    return wrapper;
  }

  ignoreEvent() {
    return true;
  }
}

function addHidden(ranges, atomicRanges, from, to) {
  if (to <= from) return;
  const decoration = Decoration.replace({ class: "ln-markdown-hidden" });
  ranges.push(decoration.range(from, to));
  atomicRanges.push(decoration.range(from, to));
}

function addHeadingDecorations(ranges, atomicRanges, state, node, level, active) {
  ranges.push(Decoration.mark({ class: `ln-heading ln-heading-${level}` }).range(node.from, node.to));
  if (active) return;

  const mark = node.firstChild;
  if (!mark || mark.name !== "HeaderMark") return;
  let contentFrom = mark.to;
  const source = state.doc.sliceString(mark.to, node.to);
  const whitespace = source.match(/^\s+/)?.[0].length || 0;
  contentFrom += whitespace;
  addHidden(ranges, atomicRanges, node.from, contentFrom);
}

function linkMark(href, from, to) {
  return Decoration.mark({
    tagName: "a",
    class: "ln-link",
    attributes: {
      href,
      target: "_blank",
      rel: "noopener noreferrer",
      contenteditable: "false",
      "data-link-from": String(from),
      "data-link-to": String(to),
    },
  });
}

function addLinkDecorations(ranges, atomicRanges, state, node, active, offset = 0) {
  const link = parsedLinkFromNode(node);
  if (!link) return;
  const href = autolinkHref(markdownUrlText(state, node, offset));
  if (!href) return;
  for (const key of ["from", "to", "labelFrom", "labelTo"]) link[key] += offset;

  if (active) {
    // Reveal the raw Markdown so every edit acts on visible characters.
    if (link.labelTo > link.labelFrom) {
      ranges.push(Decoration.mark({ class: "ln-link-editing" }).range(link.labelFrom, link.labelTo));
    }
    if (link.labelFrom > link.from) {
      ranges.push(Decoration.mark({ class: "ln-link-syntax" }).range(link.from, link.labelFrom));
    }
    if (link.to > link.labelTo) {
      ranges.push(Decoration.mark({ class: "ln-link-syntax" }).range(link.labelTo, link.to));
    }
    return;
  }

  if (link.labelTo > link.labelFrom) {
    ranges.push(linkMark(href, link.from, link.to).range(link.labelFrom, link.labelTo));
  }

  atomicRanges.push(Decoration.mark({}).range(link.from, link.to));
  addHidden(ranges, atomicRanges, link.from, link.labelFrom);
  addHidden(ranges, atomicRanges, link.labelTo, link.to);
}

function addDelimitedDecorations(ranges, atomicRanges, node, className, markName, active) {
  ranges.push(Decoration.mark({ class: className }).range(node.from, node.to));
  if (active) return;
  for (const child of childNodes(node)) {
    if (child.name === markName) addHidden(ranges, atomicRanges, child.from, child.to);
  }
}

function addFencedCodeDecorations(ranges, atomicRanges, state, node) {
  const marks = childNodes(node).filter((child) => child.name === "CodeMark");
  // A lone typed fence stays ordinary Markdown until Enter completes it.
  if (marks.length < 2) return;

  const openingLine = state.doc.lineAt(marks[0].from);
  const closingLine = state.doc.lineAt(marks[marks.length - 1].from);
  ranges.push(Decoration.line({ class: "ln-code-fence" }).range(openingLine.from));
  if (closingLine.from !== openingLine.from) {
    ranges.push(Decoration.line({ class: "ln-code-fence" }).range(closingLine.from));
  }

  const firstContentLine = openingLine.number + 1;
  const lastContentLine = closingLine.number - 1;
  for (let number = firstContentLine; number <= lastContentLine; number += 1) {
    const classes = ["ln-code-block"];
    if (number === firstContentLine) classes.push("ln-code-block-first");
    if (number === lastContentLine) classes.push("ln-code-block-last");
    const line = state.doc.line(number);
    ranges.push(Decoration.line({ class: classes.join(" ") }).range(line.from));
    codeLinkParser.parse(line.text).iterate({
      enter(inline) {
        const from = line.from + inline.from;
        const to = line.from + inline.to;
        const active = selectionTouches(state, from, to);
        if (inline.name === "Image") return false;
        if (inline.name === "Link") {
          addLinkDecorations(ranges, atomicRanges, state, inline.node, active, line.from);
          return false;
        }
        if (inline.name === "URL") {
          const href = autolinkHref(state.doc.sliceString(from, to));
          if (!href) return;
          ranges.push((active ? Decoration.mark({ class: "ln-link-editing" })
            : linkMark(href, from, to)).range(from, to));
          if (!active) atomicRanges.push(Decoration.mark({}).range(from, to));
        }
      },
    });
  }

  const firstContentFrom = firstContentLine <= state.doc.lines
    ? state.doc.line(firstContentLine).from
    : openingLine.to;
  if (firstContentFrom > openingLine.from) {
    atomicRanges.push(Decoration.mark({}).range(openingLine.from, firstContentFrom));
  }
  if (closingLine.to > closingLine.from) {
    atomicRanges.push(Decoration.mark({}).range(closingLine.from, closingLine.to));
  }
}

function buildDecorations(view) {
  const { state } = view;
  const ranges = [];
  const atomicRanges = [];
  const quoteLines = new Map();
  const quotePrefixes = new Map();
  const hyperlinksOnly = state.facet(hyperlinksOnlyMode);

  if (state.facet(fontSamplesMode)) {
    for (let number = 1; number <= state.doc.lines; number += 1) {
      const line = state.doc.line(number);
      const font = /^(Mono|Sans|Serif|Book|Rounded|Helvetica Neue|Avenir|Avenir Next|Gill Sans|Optima|Verdana|Tahoma|Trebuchet MS|Baskerville|Menlo): /.exec(line.text)?.[1].toLowerCase();
      if (font) ranges.push(Decoration.line({ attributes: { "data-font": font }, class: "ln-font-sample" }).range(line.from));
    }
  }

  syntaxTree(state).iterate({
    enter(node) {
      if (hyperlinksOnly && node.name !== "Link" && node.name !== "URL" && node.name !== "Image" && node.name !== "FencedCode") return;
      if (node.name === "Table" && !selectionTouches(state, node.from, node.to)) return false;
      if (node.name === "Blockquote") {
        const first = state.doc.lineAt(node.from).number;
        const last = state.doc.lineAt(node.to).number;
        for (let number = first; number <= last; number++) {
          const { from } = state.doc.line(number);
          quoteLines.set(from, (quoteLines.get(from) || 0) + 1);
        }
        return;
      }

      if (node.name === "QuoteMark") {
        recordQuotePrefix(quotePrefixes, state.doc, node);
        return;
      }

      const heading = headingPattern.exec(node.name);
      if (heading) {
        addHeadingDecorations(
          ranges,
          atomicRanges,
          state,
          node.node,
          heading[1],
          selectionTouches(state, node.from, node.to)
        );
        return;
      }

      if (node.name === "Link") {
        addLinkDecorations(
          ranges,
          atomicRanges,
          state,
          node.node,
          selectionTouches(state, node.from, node.to)
        );
        return;
      }

      if (node.name === "URL") {
        const href = standaloneUrl(state, node.node);
        if (href) {
          if (selectionTouches(state, node.from, node.to)) {
            ranges.push(Decoration.mark({ class: "ln-link-editing" }).range(node.from, node.to));
          } else {
            ranges.push(linkMark(href, node.from, node.to).range(node.from, node.to));
            atomicRanges.push(Decoration.mark({}).range(node.from, node.to));
          }
        }
        return;
      }

      if (node.name === "Strikethrough") {
        addDelimitedDecorations(
          ranges,
          atomicRanges,
          node.node,
          "ln-strikethrough",
          "StrikethroughMark",
          false
        );
        return;
      }

      if (node.name === "Emphasis") {
        addDelimitedDecorations(ranges, atomicRanges, node.node, "ln-emphasis", "EmphasisMark",
          selectionTouches(state, node.from, node.to));
        return;
      }

      if (node.name === "ListMark") {
        const bullet = /^[-+*]$/.test(state.doc.sliceString(node.from, node.to));
        const end = state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
        ranges.push(Decoration.mark({ class: bullet ? "ln-list-marker" : "ln-ordered-list-marker" }).range(node.from, end));
        return;
      }

      if (node.name === "StrongEmphasis") {
        addDelimitedDecorations(
          ranges,
          atomicRanges,
          node.node,
          "ln-strong-emphasis",
          "EmphasisMark",
          selectionTouches(state, node.from, node.to)
        );
        return;
      }

      if (node.name === "InlineCode") {
        addDelimitedDecorations(
          ranges,
          atomicRanges,
          node.node,
          "ln-inline-code",
          "CodeMark",
          selectionTouches(state, node.from, node.to)
        );
        return;
      }

      if (node.name === "FencedCode") {
        addFencedCodeDecorations(
          ranges,
          atomicRanges,
          state,
          node.node
        );
        return;
      }

      if (node.name === "Image" && !selectionTouches(state, node.from, node.to)) {
        const source = safeImageUrl(markdownUrlText(state, node.node));
        if (!source) return;
        ranges.push(
          Decoration.replace({
            widget: new ImagePreviewWidget(source, imageAltText(state, node.node), node.from),
          }).range(node.from, node.to)
        );
      }
    },
  });

  for (const [from, depth] of quoteLines) {
    ranges.push(Decoration.line({
      class: "ln-quote-line",
      attributes: { style: `--quote-depth: ${depth}` },
    }).range(from));
  }
  for (const [lineFrom, prefix] of quotePrefixes) {
    const { to } = prefix;
    const from = /^[ \t]*$/.test(state.doc.sliceString(lineFrom, prefix.from)) ? lineFrom : prefix.from;
    prefix.from = from;
    const editingPrefix = view.hasFocus && state.selection.ranges.some(
      (range) => range.empty && range.head >= from && range.head <= to
    );
    if (editingPrefix) {
      ranges.push(Decoration.mark({ class: "ln-quote-marker" }).range(from, to));
    } else {
      addHidden(ranges, atomicRanges, from, to);
    }
  }

  if (!hyperlinksOnly) {
    for (const layout of listLineLayouts(state)) {
      ranges.push(Decoration.line({ class: "ln-list-line", attributes: {
        style: `--list-inset: ${layout.depth * 1.5}em; --list-marker-width: ${layout.markerWidth}ch; text-indent: ${layout.first ? `-${layout.markerWidth}ch` : "0"}`,
      } }).range(layout.from));
      const prefix = quotePrefixes.get(layout.from);
      if (prefix) {
        addHidden(ranges, atomicRanges, layout.from, Math.min(prefix.from, layout.hideTo));
        addHidden(ranges, atomicRanges, prefix.to, layout.hideTo);
      } else {
        addHidden(ranges, atomicRanges, layout.from, layout.hideTo);
      }
    }
  }

  return {
    decorations: Decoration.set(ranges, true),
    atomicRanges: Decoration.set(atomicRanges, true),
  };
}

const livePreview = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.refresh(view);
    }

    refresh(view) {
      const built = buildDecorations(view);
      this.decorations = built.decorations;
      this.atomicRanges = built.atomicRanges;
    }

    update(update) {
      if (update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.refresh(update.view);
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    provide: (plugin) => EditorView.atomicRanges.of(
      (view) => view.plugin(plugin)?.atomicRanges || Decoration.none
    ),
  }
);

// Keep CodeMirror from moving the caret on mousedown over a link: the caret
// move would reveal the raw Markdown and destroy the <a> element before the
// browser's native click can navigate it. With the caret untouched, the
// anchor survives and native behavior handles both plain click (focused new
// tab via target=_blank) and cmd/ctrl+click (background tab).
const linkOpenMouseHandler = EditorView.domEventHandlers({
  mousedown(event) {
    if (event.button !== 0 || event.detail > 1) return false;
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("a.ln-link")) return false;
    event.preventDefault();
    return true;
  },
});

const copyQuoteText = EditorView.domEventHandlers({
  copy(event, view) {
    const selection = view.dom.ownerDocument.getSelection();
    if (!event.clipboardData || !view.hasFocus ||
        !view.contentDOM.contains(selection?.anchorNode) || !view.contentDOM.contains(selection?.focusNode)) return false;

    const { state } = view;
    const selected = state.selection.ranges.filter((range) => !range.empty);
    const ranges = selected.length ? selected : [...new Set(
      state.selection.ranges.map((range) => state.doc.lineAt(range.head).number)
    )].map((number) => state.doc.line(number));
    const text = copyWithoutQuoteMarkers(state, ranges);
    if (text === null) return false;
    event.clipboardData.setData("text/plain", text);
    return true;
  },
});

const linkEdgeMouseHandler = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || event.detail !== 1 || event.metaKey || event.ctrlKey) return false;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("a.ln-link")) return false;

    for (const linkElement of view.dom.querySelectorAll("a.ln-link")) {
      const rawFrom = linkElement.getAttribute("data-link-from");
      const rawTo = linkElement.getAttribute("data-link-to");
      if (rawFrom == null || rawTo == null) continue;

      const from = Number(rawFrom);
      const to = Number(rawTo);
      if (!Number.isInteger(from) || !Number.isInteger(to)) continue;

      const anchor = linkBoundaryNearClick(
        { from, to },
        event.clientX,
        event.clientY,
        linkElement.getClientRects()
      );
      if (anchor == null) continue;

      event.preventDefault();
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
      view.focus();
      return true;
    }

    return false;
  },
});

const fencedCodeInput = EditorView.inputHandler.of((view, from, to, text) => {
  const change = fencedCodeInputChange(view.state, from, to, text);
  if (!change) return false;

  view.dispatch({
    changes: { from: change.from, to: change.to, insert: change.insert },
    selection: { anchor: change.anchor },
    scrollIntoView: true,
    userEvent: "input.type",
  });
  return true;
});

function create({ parent, value = "", onChange, hyperlinksOnly = false, fontSamples = false } = {}) {
  const normalizeValue = (text) => String(text ?? "");
  if (!(parent instanceof Element)) throw new TypeError("LocalNotesLiveEditor.create requires a parent element");
  if (onChange != null && typeof onChange !== "function") throw new TypeError("onChange must be a function");

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && onChange) onChange(update.state.doc.toString(), update);
  });

  const extensions = [
    ...liveMarkdownEditingExtensions(),
    hyperlinksOnlyMode.of(hyperlinksOnly),
    fontSamplesMode.of(fontSamples),
    history(),
    highlightSpecialChars(),
    // Paint selection outside the content DOM so rapid clicks keep the same target.
    drawSelection(),
    dropCursor(),
    EditorView.lineWrapping,
    // Extend native scroll requests, leaving mouse selection and reading alone.
    EditorState.transactionExtender.of((transaction) => {
      if (!transaction.scrollIntoView || transaction.isUserEvent("select.pointer")) return null;
      const size = parseFloat(getComputedStyle(parent).fontSize) || 21;
      const margin = Math.min(size * 1.6 * 3, window.innerHeight / 4);
      return { effects: EditorView.scrollIntoView(transaction.newSelection.main, { yMargin: margin }) };
    }),
    EditorView.mouseSelectionStyle.of(textLineSelection),
    EditorView.contentAttributes.of({ autocorrect: "on" }),
    fencedCodeInput,
    ...(hyperlinksOnly ? [] : [doubleSpacePeriod]),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    tablePreview,
    livePreview,
    ...(hyperlinksOnly ? [] : [copyQuoteText]),
    linkOpenMouseHandler,
    linkEdgeMouseHandler,
    updateListener,
  ];

  const state = EditorState.create({
    doc: normalizeValue(value),
    extensions,
  });

  const view = new EditorView({ state, parent });
  view.dom.classList.add("ln-live-editor");

  const adapter = {
    getValue() {
      return view.state.doc.toString();
    },

    resetValue(nextValue, selectionStart = 0, selectionEnd = selectionStart) {
      const text = normalizeValue(nextValue);
      const selection = clampSelection(text.length, selectionStart, selectionEnd);
      view.setState(EditorState.create({
        doc: text,
        selection: EditorSelection.range(selection.start, selection.end),
        extensions,
      }));
    },

    getHistorySnapshot() {
      return serializeEditorHistory(view.state);
    },

    restoreHistorySnapshot(snapshot, expectedValue) {
      const restored = restoreEditorHistory(snapshot, expectedValue, extensions);
      if (!restored) return false;
      view.setState(restored);
      return true;
    },

    focus() {
      view.focus();
    },

    isInCodeBlock() {
      return Boolean(fencedCodeForSelection(view.state, view.state.selection.main));
    },

    getSelection() {
      const main = view.state.selection.main;
      return { start: main.from, end: main.to };
    },

    setSelection(start, end = start) {
      const selection = clampSelection(view.state.doc.length, start, end);
      view.dispatch({ selection: EditorSelection.range(selection.start, selection.end) });
    },

    positionAtCoords(x, y) {
      const position = view.posAtCoords({ x: Number(x), y: Number(y) });
      return position == null ? null : position;
    },

    replaceSelection(replacement, selectionStart, selectionEnd) {
      const text = String(replacement ?? "");
      const selected = view.state.selection.main;
      const relative = insertedSelection(text.length, selectionStart, selectionEnd);
      view.dispatch({
        changes: { from: selected.from, to: selected.to, insert: text },
        selection: EditorSelection.range(selected.from + relative.start, selected.from + relative.end),
        scrollIntoView: true,
      });
    },

    dom: view.dom,

    destroy() {
      view.destroy();
    },
  };

  return adapter;
}

window.LocalNotesLiveEditor = Object.freeze({ create, stripPastedBold });
