(() => {
  const seed = [
    { id: 'welcome', title: 'A little room to think', body: 'A notebook doesn’t need to do everything.\nIt just needs to be here when you have a thought.\n\nThis is a place for the half-formed idea, the quick reminder,\nand the sentence you don’t want to lose.\n\nA few things for today\n\n– Make space for an uninterrupted hour.\n– Take a walk without headphones.\n– Write something before opening another tab.\n\nKeep it simple. Let the good ideas find you.', date: '2026-09-09T09:41:00' },
    { id: 'ideas', title: 'Things worth making', body: 'A tiny tool that solves one problem well.\n\nA place to collect interesting sentences.\nA list of walks around the neighborhood.\nA better morning routine.', date: '2026-09-08T16:20:00' },
    { id: 'week', title: 'This week', body: 'Monday — plan the week\nTuesday — work on the small things\nWednesday — leave some room\n\nLess, but a little better.', date: '2026-09-07T08:30:00' },
    { id: 'reading', title: 'Reading list', body: 'Books to come back to\n\nThe Creative Act\nA Philosophy of Walking\nThe Practice of Everyday Life', date: '2026-09-06T11:15:00' }
  ];

  async function importDrafts(api, jsonOptions) {
    let drafts;
    try { drafts = JSON.parse(localStorage.getItem('local-notes:design-studies:v1')); } catch { return; }
    if (!Array.isArray(drafts)) return;
    for (const draft of drafts) {
      if (!draft || typeof draft.id !== 'string' || typeof draft.title !== 'string' || typeof draft.body !== 'string') continue;
      const sample = seed.find(note => note.id === draft.id);
      if (sample && sample.title === draft.title && sample.body === draft.body) continue;
      if (!draft.title && !draft.body) continue;
      const checkpointKey = `local-notes:imported-draft:${draft.id}`;
      let checkpoint;
      try { checkpoint = JSON.parse(localStorage.getItem(checkpointKey)); } catch {}
      if (checkpoint?.complete) continue;
      if (!checkpoint?.id) {
        const created = await api('/api/notes/new', { method: 'POST' });
        checkpoint = { id: created.id };
        localStorage.setItem(checkpointKey, JSON.stringify(checkpoint));
      }
      const disk = await api(`/api/notes/${checkpoint.id}`);
      const content = window.LocalNotesDocument.join(draft.title, draft.body);
      // An existing nonempty imported note may have been edited after an interrupted import.
      if (!disk.content) await api(`/api/notes/${checkpoint.id}`, jsonOptions('PUT', { content, revision: disk.revision }));
      localStorage.setItem(checkpointKey, JSON.stringify({ id: checkpoint.id, complete: true }));
    }
  }
  window.LocalNotesPreviewDrafts = Object.freeze({ importDrafts });
})();
