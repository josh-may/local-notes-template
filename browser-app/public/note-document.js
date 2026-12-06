(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LocalNotesDocument = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function split(content) {
    const text = String(content ?? '');
    const match = /^(# [^\r\n]*)(\r?\n(?:\r?\n)?)?/.exec(text);
    if (!match) return { title: '', body: text, prefix: '' };
    return { title: match[1].slice(2), body: text.slice(match[0].length), prefix: match[0] };
  }
  function title(content) {
    let fence = null;
    for (const line of String(content ?? '').split(/\r?\n/)) {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
        continue;
      }
      if (marker) { fence = marker[1]; continue; }
      const heading = /^ {0,3}#[ \t]+(.+?)\s*$/.exec(line);
      const value = heading?.[1].replace(/[ \t]+#+[ \t]*$/, '').trim();
      if (value) return value;
    }
    return 'Untitled note';
  }
  function join(title, body, original = null) {
    if (original && title === original.title) {
      const separator = original.prefix && !original.prefix.endsWith('\n') && body ? '\n\n' : '';
      return original.prefix + separator + body;
    }
    return title ? `# ${title.replace(/[\r\n]+/g, ' ')}\n\n${body}` : body;
  }
  return Object.freeze({ split, join, title });
});
