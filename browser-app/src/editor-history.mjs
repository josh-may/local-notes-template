import { historyField } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";

const historyFields = Object.freeze({ history: historyField });

export function serializeEditorHistory(state) {
  return state.toJSON(historyFields);
}

export function restoreEditorHistory(snapshot, expectedDocument, extensions) {
  if (!snapshot || typeof snapshot !== "object") return null;
  if (snapshot.doc !== String(expectedDocument ?? "")) return null;

  try {
    const state = EditorState.fromJSON(snapshot, { extensions }, historyFields);
    return state.doc.toString() === snapshot.doc ? state : null;
  } catch {
    return null;
  }
}
