import { syntaxTree } from "@codemirror/language";
import { ViewPlugin } from "@codemirror/view";

const interval = 500;

// Track an actual keyboard gesture, never infer one from document whitespace
// or a DOM input diff (which can include existing spaces, paste, or IME text).
export class DoubleSpacePeriod {
  pending = null;

  reset() {
    this.pending = null;
  }

  update(update) {
    if (update.docChanged || update.selectionSet || update.focusChanged) this.reset();
  }

  keydown(event, view) {
    const pending = this.pending;
    this.reset();
    if (event.defaultPrevented || event.key !== " " || event.repeat || event.isComposing
        || view.composing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
        || view.state.readOnly) return false;

    const { state } = view;
    const selection = state.selection.main;
    if (state.selection.ranges.length !== 1 || !selection.empty) return false;
    const pos = selection.head;
    for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
      if (["FencedCode", "CodeBlock", "InlineCode"].includes(node.name)) return false;
    }

    const secondSpace = pending && pending.doc === state.doc && pending.pos === pos
      && event.timeStamp >= pending.time && event.timeStamp - pending.time <= interval;
    const afterWord = /[\p{L}\p{N}]$/u.test(state.doc.sliceString(Math.max(0, pos - 2), pos));
    if (!secondSpace && !afterWord) return false;

    // Own both key presses so native punctuation and DOM diff normalization
    // cannot compete with this shortcut.
    view.dispatch({
      changes: { from: secondSpace ? pos - 1 : pos, to: pos, insert: secondSpace ? ". " : " " },
      selection: { anchor: pos + 1 },
      scrollIntoView: true,
      userEvent: "input.type",
    });
    if (!secondSpace) {
      this.pending = { doc: view.state.doc, pos: pos + 1, time: event.timeStamp };
    }
    return true;
  }
}

export const doubleSpacePeriod = ViewPlugin.fromClass(DoubleSpacePeriod, {
  eventHandlers: {
    keydown(event, view) { return this.keydown(event, view); },
    pointerdown() { this.reset(); },
    blur() { this.reset(); },
    compositionstart() { this.reset(); },
    paste() { this.reset(); },
    cut() { this.reset(); },
    drop() { this.reset(); },
  },
});
