import { syntaxTree } from "@codemirror/language";
import { Prec, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { autolinkHref, copyWithoutQuoteMarkers } from "./live-editor-core.mjs";
import { stripPastedBold } from "./paste-markdown.mjs";

function children(node) {
  const result = [];
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child);
  return result;
}

function tableRows(node) {
  return children(node).filter(part => part.name === "TableHeader" || part.name === "TableRow");
}

// The parser emits no TableCell for blank cells, so split rows on delimiters.
// Each column gets { from, to, node }, where node is the TableCell or null.
export function tableRowCells(row) {
  const cells = [];
  let start = row.from;
  let node = null;
  for (const part of children(row)) {
    if (part.name === "TableCell") node = part;
    if (part.name !== "TableDelimiter") continue;
    if (part.from !== row.from) cells.push({ from: start, to: part.from, node });
    start = part.to;
    node = null;
  }
  if (node) cells.push({ from: start, to: row.to, node });
  return cells;
}

// Keep the separator when deleting a body row; deleting the header removes the table.
export function tableRowDeletion(doc, node, rowIndex) {
  const rows = tableRows(node);
  const row = rows[rowIndex];
  if (!row) return null;
  const first = doc.lineAt(rowIndex === 0 ? node.from : row.from);
  const last = doc.lineAt(rowIndex === 0 ? node.to : row.to);
  return last.to < doc.length
    ? { from: first.from, to: last.to + 1 }
    : { from: Math.max(0, first.from - 1), to: last.to };
}

// Build DOM from parsed Markdown, never from clipboard HTML.
function inline(parent, node, doc) {
  if (node.name === "InlineCode") {
    const marks = children(node).filter(child => child.name === "CodeMark");
    parent.textContent = doc.sliceString(marks[0]?.to ?? node.from, marks.at(-1)?.from ?? node.to).replace(/\\\|/g, "|");
    return;
  }
  const tags = { StrongEmphasis: "strong", Emphasis: "em", Strikethrough: "s", InlineCode: "code", Link: "a" };
  let position = node.from;
  for (const child of children(node)) {
    parent.append(document.createTextNode(doc.sliceString(position, child.from).replace(/\\([|\\*`_])/g, "$1")));
    if (tags[child.name]) {
      const element = document.createElement(tags[child.name]);
      if (child.name === "Link") {
        const url = children(child).find(part => part.name === "URL");
        const href = url && autolinkHref(doc.sliceString(url.from, url.to));
        if (href) {
          element.href = href;
          element.target = "_blank";
          element.rel = "noopener noreferrer";
        }
      }
      inline(element, child, doc);
      parent.append(element);
    } else if (!["EmphasisMark", "StrikethroughMark", "CodeMark", "LinkMark"].includes(child.name) &&
      !(node.name === "Link" && ["URL", "LinkTitle"].includes(child.name))) {
      parent.append(document.createTextNode(doc.sliceString(child.from, child.to).replace(/\\\|/g, "|")));
    }
    position = child.to;
  }
  parent.append(document.createTextNode(doc.sliceString(position, node.to).replace(/\\([|\\*`_])/g, "$1")));
}

class TableWidget extends WidgetType {
  constructor(node, doc, selected, selectedRows = []) {
    super();
    this.node = node;
    this.doc = doc;
    this.selected = selected;
    this.selectedRows = selectedRows;
  }

  eq(other) {
    return this.selectedRows.join() === other.selectedRows.join() && this.selected === other.selected && this.node.from === other.node.from &&
      this.doc.sliceString(this.node.from, this.node.to) === other.doc.sliceString(other.node.from, other.node.to);
  }

  updateDOM(wrapper) {
    const previous = wrapper.tableWidget;
    const unchanged = previous.doc.sliceString(previous.node.from, previous.node.to) === this.doc.sliceString(this.node.from, this.node.to);
    if (!unchanged && !wrapper.contains(document.activeElement)) return false;
    wrapper.classList.toggle("ln-table-selected", this.selected);
    wrapper.querySelectorAll("tr").forEach((row, index) => row.classList.toggle("ln-row-selected", this.selectedRows.includes(index)));
    wrapper.tableWidget = this;
    return true;
  }

  toDOM(view) {
    const wrapper = document.createElement("div");
    wrapper.className = "ln-table-preview";
    wrapper.classList.toggle("ln-table-selected", this.selected);
    wrapper.contentEditable = "false";
    wrapper.tableWidget = this;
    const selectTable = () => {
      document.activeElement?.blur();
      const { node } = wrapper.tableWidget;
      view.dispatch({ selection: { anchor: node.from, head: node.to } });
      view.focus();
    };
    wrapper.addEventListener("copy", event => {
      // Selected cell text copies normally. With no text selection, copy the block.
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed &&
          event.target.contains(selection.anchorNode) && event.target.contains(selection.focusNode)) {
        event.stopPropagation();
        return;
      }
      const { node, doc } = wrapper.tableWidget;
      const text = copyWithoutQuoteMarkers(view.state, [node]) ?? doc.sliceString(node.from, node.to);
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      event.stopPropagation();
    });
    wrapper.addEventListener("mousedown", event => {
      if (event.target === wrapper && event.button === 0) {
        event.preventDefault();
        selectTable();
      }
    });
    let dragStart = null;
    let dragEnd = null;
    const markDrag = () => {
      const first = Number(dragStart.parentElement.dataset.rowIndex);
      const last = Number(dragEnd.parentElement.dataset.rowIndex);
      wrapper.querySelectorAll("tr").forEach((row, index) => {
        row.classList.toggle("ln-row-selected", index >= Math.min(first, last) && index <= Math.max(first, last));
      });
    };
    wrapper.addEventListener("pointerdown", event => {
      dragEnd = null;
      dragStart = event.button === 0 ? event.target.closest("[data-table-cell]") : null;
    });
    wrapper.addEventListener("pointermove", event => {
      const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-table-cell]");
      if (event.buttons === 1 && dragStart && cell && wrapper.contains(cell) && cell !== dragStart) {
        dragEnd = cell;
        markDrag();
        event.preventDefault();
        window.getSelection()?.removeAllRanges();
      }
    });
    // Listen outside the widget too: releasing just beyond a row still selects it.
    wrapper.ownerDocument.addEventListener("pointerup", () => {
      if (!wrapper.isConnected || !dragStart || !dragEnd) { dragStart = dragEnd = null; return; }
      const first = Number(dragStart.parentElement.dataset.rowIndex);
      const last = Number(dragEnd.parentElement.dataset.rowIndex);
      dragStart = dragEnd = null;
      document.activeElement?.blur();
      const { node, doc } = wrapper.tableWidget;
      // A header is structural Markdown; keep header drags as whole-table selection.
      if (Math.min(first, last) === 0) { selectTable(); return; }
      const start = tableRowDeletion(doc, node, Math.min(first, last));
      const end = tableRowDeletion(doc, node, Math.max(first, last));
      view.dispatch({ selection: { anchor: start.from, head: end.to } });
      window.getSelection()?.removeAllRanges();
      view.focus();
    }, { signal: (wrapper.dragController = new AbortController()).signal });
    const table = document.createElement("table");
    const head = document.createElement("thead");
    const body = document.createElement("tbody");
    table.append(head, body);
    const rows = tableRows(this.node);
    const width = tableRowCells(rows[0]).length;
    for (const [rowIndex, row] of rows.entries()) {
      const tr = document.createElement("tr");
      tr.dataset.rowIndex = String(rowIndex);
      tr.classList.toggle("ln-row-selected", this.selectedRows.includes(rowIndex));
      const removeRow = () => {
        if (view.state.readOnly) return;
        // Blur before changing row indices so the old cell can finish rendering.
        document.activeElement?.blur();
        const { node } = wrapper.tableWidget;
        const changes = tableRowDeletion(view.state.doc, node, rowIndex);
        if (!changes) return;
        view.focus();
        view.dispatch({ changes, selection: { anchor: changes.from }, userEvent: "delete" });
      };
      const cells = tableRowCells(row);
      for (let index = 0; index < width; index++) {
        const cell = cells[index];
        const td = document.createElement(row.name === "TableHeader" ? "th" : "td");
        if (cell?.node) inline(td, cell.node, this.doc);
        td.contentEditable = "true";
        td.dataset.tableCell = "true";
        td.tabIndex = 0;
        td.setAttribute("aria-label", `Row ${rowIndex + 1}, column ${index + 1}`);
        const current = () => {
          const widget = wrapper.tableWidget;
          const currentRow = tableRows(widget.node)[rowIndex];
          return { widget, row: currentRow, cell: tableRowCells(currentRow)[index] };
        };
        td.addEventListener("focus", () => {
          const { widget, cell, row } = current();
          view.dispatch({ selection: { anchor: cell?.node?.from ?? cell?.from ?? row.to } });
          td.textContent = cell?.node ? widget.doc.sliceString(cell.node.from, cell.node.to).replace(/\\\|/g, "|") : "";
        });
        td.addEventListener("input", () => {
          const { widget, row, cell } = current();
          const text = td.textContent.replace(/[\r\n]+/g, " ").replace(/(?<!\\)\|/g, "\\|");
          let from = cell?.node?.from ?? cell?.from;
          let to = cell?.node?.to ?? cell?.to;
          let insert = cell?.node ? text : ` ${text} `;
          if (!cell) {
            const existing = tableRowCells(row).length;
            from = to = row.to;
            const trailingPipe = widget.doc.sliceString(row.from, row.to).trimEnd().endsWith("|");
            insert = `${trailingPipe ? "" : " |"}${" |".repeat(index - existing)} ${text} |`;
          }
          view.dispatch({ changes: { from, to, insert }, userEvent: "input.type" });
        });
        td.addEventListener("blur", () => {
          const { widget, cell } = current();
          td.replaceChildren();
          if (cell?.node) inline(td, cell.node, widget.doc);
        });
        td.addEventListener("paste", event => {
          event.preventDefault();
          event.stopPropagation();
          const text = event.clipboardData.getData("text/plain").replace(/[\r\n]+/g, " ");
          document.execCommand("insertText", false, stripPastedBold(text));
        });
        td.addEventListener("keydown", event => {
          event.stopPropagation();
          if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "k") {
            event.preventDefault();
            removeRow();
          } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
            event.preventDefault();
            const selected = window.getSelection();
          if (td.textContent && selected?.toString() === td.textContent && td.contains(selected.anchorNode) && td.contains(selected.focusNode)) {
            selectTable();
            return;
          }
          const range = document.createRange();
            range.selectNodeContents(td);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
            event.preventDefault();
            td.blur();
            view.focus();
            (event.shiftKey ? redo : undo)(view);
          } else if (event.key === "Escape") {
            event.preventDefault();
            selectTable();
          } else if (event.key === "Enter") {
            event.preventDefault();
            td.blur();
            const { node } = wrapper.tableWidget;
            view.dispatch({ selection: { anchor: node.to } });
            view.focus();
          } else if (event.key === "Tab") {
            event.preventDefault();
            const cells = [...table.querySelectorAll("[data-table-cell]")];
            const next = cells[cells.indexOf(td) + (event.shiftKey ? -1 : 1)];
            if (next) next.focus();
            else { td.blur(); view.focus(); }
          }
        });
        tr.append(td);
      }
      (row.name === "TableHeader" ? head : body).append(tr);
    }
    wrapper.append(table);
    return wrapper;
  }

  destroy(wrapper) { wrapper.dragController?.abort(); }

  ignoreEvent() { return true; }
}

// CodeMirror sees the rendered table as one block. Its normal delete command
// scrolls the hidden Markdown caret to that block's bottom. Handle row selections
// without scrolling, then focus the surviving row at the deletion position.
export function deleteSelectedTableRows(view) {
  if (view.state.readOnly) return false;
  const selection = view.state.selection.main;
  if (selection.empty) return false;
  let match;
  syntaxTree(view.state).iterate({ enter(node) {
    if (node.name !== "Table") return;
    const rows = tableRows(node.node);
    const selected = rows.map((row, index) => ({ row, index }))
      .filter(({ row, index }) => index > 0 && selection.from <= row.from && selection.to >= row.to);
    if (!selected.length || selection.from <= node.from) return false;
    const first = selected[0].index;
    const last = selected.at(-1).index;
    const start = tableRowDeletion(view.state.doc, node.node, first);
    const end = tableRowDeletion(view.state.doc, node.node, last);
    if (selection.from === start.from && selection.to === end.to) {
      match = { from: start.from, to: end.to, tableFrom: node.from, row: first };
    }
    return false;
  } });
  if (!match) return false;
  view.dispatch({ changes: { from: match.from, to: match.to },
    selection: { anchor: match.from }, userEvent: "delete", scrollIntoView: false });
  for (const wrapper of view.dom.querySelectorAll(".ln-table-preview")) {
    if (wrapper.tableWidget.node.from !== match.tableFrom) continue;
    const rows = wrapper.querySelectorAll("tr");
    const row = rows[Math.min(match.row, rows.length - 1)];
    row?.querySelector("[data-table-cell]")?.focus({ preventScroll: true });
    break;
  }
  return true;
}

function decorations(state) {
  const ranges = [];
  syntaxTree(state).iterate({ enter(node) {
    if (node.name !== "Table") return;
    const selected = state.selection.ranges.some(range => !range.empty && range.from <= node.from && range.to >= node.to);
    ranges.push(Decoration.replace({ block: true, widget: new TableWidget(node.node, state.doc, selected,
      tableRows(node.node)
        .flatMap((row, index) => state.selection.ranges.some(range => !range.empty && range.from <= row.from && range.to >= row.to) ? [index] : [])) }).range(node.from, node.to));
    return false;
  } });
  return Decoration.set(ranges, true);
}

// Block replacements must come from state, not a viewport-dependent plugin.
export const tablePreview = StateField.define({
  create: decorations,
  update: (_value, transaction) => decorations(transaction.state),
  provide: field => [EditorView.decorations.from(field), Prec.high(keymap.of([
    { key: "Backspace", run: deleteSelectedTableRows },
    { key: "Delete", run: deleteSelectedTableRows },
  ]))],
});
