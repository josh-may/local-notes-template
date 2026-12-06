import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = (await readFile(new URL('../browser-app/public/app.js', import.meta.url), 'utf8')).split('\nboot().catch')[0];
function harness() {
  const requests = [];
  let value = '';
  let selection = { start: 0, end: 0 };
  const element = { dataset: {}, querySelector: () => ({}) };
  const context = vm.createContext({
    window: { scrollTo() {} }, document: { querySelector: () => element },
    console, setTimeout: () => 1, clearTimeout() {},
    fetch: (path, options) => new Promise(resolve => requests.push({ path, options, reply: data => resolve({ ok: true, headers: { get: () => 'application/json' }, json: async () => data }) })),
    adapter: {
      getValue: () => value, resetValue: (text, start = 0, end = start) => { value = text; selection = { start, end }; },
      getSelection: () => selection, setSelection: start => { selection = { start, end: start }; },
      dom: element, focus() {},
    },
  });
  vm.runInContext(source + '\neditor = adapter; renderRecentNotes = () => {};', context);
  const run = script => vm.runInContext(script, context);
  return { requests, run, value: () => value, edit: text => { value = text; run('markEdited()'); }, select: start => { selection = { start, end: start }; } };
}

test('a refresh started before a paste cannot erase it after its save completes', async () => {
  const h = harness();
  h.run('state.activeNote = "n1"; state.revision = "empty"');
  const refresh = h.run('refreshActiveNoteFromDisk()');
  h.edit('pasted text');
  const save = h.run('requestSave()');
  h.requests[1].reply({ content: 'pasted text', revision: 'saved' });
  await save;
  h.requests[0].reply({ content: '', revision: 'empty' });
  await refresh;
  assert.equal(h.value(), 'pasted text');
  assert.equal(h.run('state.revision'), 'saved');
});

test('out-of-order refresh responses cannot roll back a newer refresh', async () => {
  const h = harness();
  h.run('state.activeNote = "n1"');
  const first = h.run('refreshActiveNoteFromDisk()');
  const second = h.run('refreshActiveNoteFromDisk()');
  h.requests[1].reply({ content: 'new', revision: 'new' });
  await second;
  h.requests[0].reply({ content: 'old', revision: 'old' });
  await first;
  assert.equal(h.value(), 'new');
});

test('refresh still applies external edits and keeps the current selection', async () => {
  const h = harness();
  h.run('state.activeNote = "n1"');
  const refresh = h.run('refreshActiveNoteFromDisk()');
  h.select(2);
  h.requests[0].reply({ content: 'external', revision: 'external' });
  await refresh;
  assert.equal(h.value(), 'external');
  assert.equal(h.run('editor.getSelection().start'), 2);
  assert.equal(h.run('state.revision'), 'external');
});

test('a paste during initial loading survives the empty note response and saves', async () => {
  const h = harness();
  const loading = h.run('loadNote("n1")');
  h.edit('early paste');
  h.requests[0].reply({ content: '', revision: 'empty' });
  await loading;
  assert.equal(h.value(), 'early paste');
  const save = h.run('requestSave()');
  assert.equal(JSON.parse(h.requests[1].options.body).content, 'early paste');
  h.requests[1].reply({ content: 'early paste', revision: 'saved' });
  await save;
});

 test('early input on a nonempty note preserves disk content by blocking autosave', async () => {
  const h = harness();
  const loading = h.run('loadNote("n1")');
  h.edit('early paste');
  h.requests[0].reply({ content: 'existing note', revision: 'existing' });
  await loading;
  await h.run('requestSave()');
  assert.equal(h.value(), 'early paste');
  assert.equal(h.run('state.conflict'), true);
  assert.equal(h.requests.length, 1);
});
