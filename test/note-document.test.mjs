import assert from 'node:assert/strict';
import { test } from 'node:test';
import document from '../browser-app/public/note-document.js';

test('loading a title never rewrites existing Markdown or whitespace', () => {
  for (const content of ['', 'plain\n\ntext', '# Heading', '# Heading\nbody', '# Heading\n\nbody', '# Heading\r\n\r\nbody', '## Keep in body\ntext', '\n# Not the first line']) {
    const parts = document.split(content);
    assert.equal(document.join(parts.title, parts.body, parts), content);
  }
});

test('title edits, removal, and new body content serialize correctly', () => {
  const parts = document.split('# Before\n\nBody');
  assert.equal(document.join('After', parts.body, parts), '# After\n\nBody');
  assert.equal(document.join('', parts.body, parts), 'Body');
  const headingOnly = document.split('# Heading');
  assert.equal(document.join(headingOnly.title, 'New text', headingOnly), '# Heading\n\nNew text');
  assert.equal(document.join('New', 'Text'), '# New\n\nText');
});

test('sidebar titles use only level-one headings outside code blocks', () => {
  assert.equal(document.title('body text\n## Subheading'), 'Untitled note');
  assert.equal(document.title(''), 'Untitled note');
  assert.equal(document.title('body\n# My title\ntext'), 'My title');
  assert.equal(document.title('# My title ###'), 'My title');
  assert.equal(document.title('```\n# Code comment\n```\n# Real title'), 'Real title');
  assert.equal(document.title('~~~python\n# Code comment\n~~~'), 'Untitled note');
});
