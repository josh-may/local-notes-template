import { EditorSelection } from "@codemirror/state";

// Use the editor's mouse gesture lifecycle, but exclude the line break.
export function textLineSelection(view, event) {
  if (event.button !== 0 || event.detail < 3) return null;
  let start = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  if (start == null) return null;
  let initialSelection = view.state.selection;

  return {
    get(currentEvent, extend, multiple) {
      const position = view.posAtCoords({ x: currentEvent.clientX, y: currentEvent.clientY }, false) ?? start;
      const first = view.state.doc.lineAt(start);
      const current = view.state.doc.lineAt(position);
      const range = current.from < first.from
        ? EditorSelection.range(first.to, current.from)
        : EditorSelection.range(first.from, current.to);
      if (extend) return initialSelection.replaceRange(initialSelection.main.extend(range.from, range.to));
      if (multiple) return initialSelection.addRange(range);
      return EditorSelection.create([range]);
    },
    update(update) {
      if (update.docChanged) {
        start = update.changes.mapPos(start);
        initialSelection = initialSelection.map(update.changes);
      }
    },
  };
}
