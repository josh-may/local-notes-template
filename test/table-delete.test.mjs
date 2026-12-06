import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { liveMarkdownEditingExtensions } from '../browser-app/src/live-editor-core.mjs';
import { tableRowDeletion } from '../browser-app/src/table-preview.mjs';

const table = '| A | B |\n| --- | --- |\n| one | two |\n| three | four |';
for (const suffix of ['', '\n\nAfter']) {
  test(`delete table rows preserves surrounding content (${suffix ? 'middle' : 'end'})`, () => {
    const doc = `Before\n\n${table}${suffix}`;
    const state = EditorState.create({doc, extensions: [liveMarkdownEditingExtensions()]});
    let node;
    syntaxTree(state).iterate({enter(n) { if (n.name === 'Table') node = n.node; }});
    for (const index of [1, 2]) {
      const result = state.update({changes: tableRowDeletion(state.doc, node, index)}).state.doc.toString();
      assert.ok(result.includes('| --- | --- |'));
      assert.ok(result.startsWith('Before\n\n'));
      assert.ok(!result.includes(index === 1 ? '| one | two |' : '| three | four |'));
      assert.ok(result.includes(index === 1 ? '| three | four |' : '| one | two |'));
      if (suffix) assert.ok(result.endsWith('\nAfter'));
    }
    const result = state.update({changes: tableRowDeletion(state.doc, node, 0)}).state.doc.toString();
    assert.ok(!result.includes('|'));
    assert.ok(result.includes('Before'));
    if (suffix) assert.ok(result.includes('After'));
  });
}

import { deleteSelectedTableRows } from '../browser-app/src/table-preview.mjs';
import { history, undo } from '@codemirror/commands';

for (const [first, last] of [[1, 1], [2, 2], [1, 2]]) {
  test(`selected rows ${first}-${last} delete without requesting a scroll and support undo`, () => {
    const doc = `Before\n\n${table}\n\nAfter`;
    let state = EditorState.create({ doc, extensions: [liveMarkdownEditingExtensions(), history()] });
    let node;
    syntaxTree(state).iterate({ enter(n) { if (n.name === 'Table') node = n.node; } });
    const start = tableRowDeletion(state.doc, node, first);
    const end = tableRowDeletion(state.doc, node, last);
    state = state.update({ selection: { anchor: start.from, head: end.to } }).state;
    let focusOptions;
    let focusedRow;
    const rows = Array.from({ length: 3 - (last - first + 1) }, (_, index) => ({
      querySelector() { return { focus(options) { focusOptions = options; focusedRow = index; } }; },
    }));
    const view = {
      state,
      dom: { querySelectorAll() { return [{ tableWidget: { node }, querySelectorAll() { return rows; } }]; } },
      dispatch(spec) {
        if (spec.userEvent === "delete") assert.equal(spec.scrollIntoView, false);
        this.state = spec.state || this.state.update(spec).state;
      },
    };
    view.dispatch = view.dispatch.bind(view);
    assert.equal(deleteSelectedTableRows(view), true);
    assert.deepEqual(focusOptions, { preventScroll: true });
    assert.equal(focusedRow, Math.min(first, rows.length - 1));
    assert.equal(view.state.doc.toString(), doc.slice(0, start.from) + doc.slice(end.to));
    assert.equal(undo(view), true);
    assert.equal(view.state.doc.toString(), doc);
  });
}

import { tableRowCells } from '../browser-app/src/table-preview.mjs';

test('blank table cells keep their columns', () => {
  const doc = '|   | Free | Company |\n| - | - | - |\n| Deals | 7% |   |\n| Median | 60 | 120 |  \nRevenue | 3% | 97%';
  const state = EditorState.create({ doc, extensions: [liveMarkdownEditingExtensions()] });
  const rows = [];
  syntaxTree(state).iterate({ enter(n) { if (n.name === 'TableHeader' || n.name === 'TableRow') rows.push(n.node); } });
  const text = row => tableRowCells(row).map(cell => cell.node ? doc.slice(cell.node.from, cell.node.to) : '');
  assert.deepEqual(rows.map(text), [
    ['', 'Free', 'Company'],
    ['Deals', '7%', ''],
    ['Median', '60', '120'],
    ['Revenue', '3%', '97%'],
  ]);
});
