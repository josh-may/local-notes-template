import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import document from '../browser-app/public/note-document.js';

const script = await readFile(new URL('../browser-app/public/preview-drafts.js', import.meta.url), 'utf8');

test('preview draft import preserves content and only imports once', async () => {
  const draft = {id:'draft-1',title:'My draft',body:'Text\n\n[link](https://example.com)'};
  const storage = new Map([['local-notes:design-studies:v1', JSON.stringify([draft])]]);
  const disk = new Map(); let creates = 0;
  const window = {LocalNotesDocument:document};
  vm.runInNewContext(script, {window, localStorage:{getItem:key=>storage.get(key),setItem:(key,val)=>storage.set(key,val)}});
  const api = async (path, options) => {
    if (path === '/api/notes/new') { creates++; disk.set('n1',{content:'',revision:'empty'}); return {id:'n1'}; }
    const note = disk.get('n1');
    if (options) { Object.assign(note,options); return note; }
    return note;
  };
  await window.LocalNotesPreviewDrafts.importDrafts(api, (_method, data)=>data);
  assert.equal(disk.get('n1').content, '# My draft\n\nText\n\n[link](https://example.com)');
  await window.LocalNotesPreviewDrafts.importDrafts(api, (_method, data)=>data);
  assert.equal(creates,1);
  assert.equal(JSON.parse(storage.get('local-notes:design-studies:v1'))[0].body, draft.body);
});

test('interrupted import resumes without replacing an edited disk note', async () => {
  const storage = new Map([
    ['local-notes:design-studies:v1', JSON.stringify([{id:'d',title:'Draft',body:'Original'}])],
    ['local-notes:imported-draft:d', JSON.stringify({id:'n1'})],
  ]);
  const window = {LocalNotesDocument:document};
  vm.runInNewContext(script, {window,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
  await window.LocalNotesPreviewDrafts.importDrafts(async (_path, options)=>{
    assert.equal(options, undefined); return {content:'Changed on disk',revision:'new'};
  },()=>{throw Error('Unexpected overwrite');});
  assert.equal(JSON.parse(storage.get('local-notes:imported-draft:d')).complete,true);
});
