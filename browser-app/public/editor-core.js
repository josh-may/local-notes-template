(function (root, factory) {
  const core = factory();
  if (typeof module === "object" && module.exports) module.exports = core;
  if (root) root.LocalNotesEditorCore = core;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function clampSelection(value, selectionStart, selectionEnd) {
    const start = Math.max(0, Math.min(value.length, Number(selectionStart) || 0));
    const end = Math.max(start, Math.min(value.length, Number(selectionEnd) || 0));
    return { start, end };
  }

  function replaceSelection(value, selectionStart, selectionEnd, replacement, selectStart, selectEnd) {
    const { start, end } = clampSelection(value, selectionStart, selectionEnd);
    return {
      value: value.slice(0, start) + replacement + value.slice(end),
      selectionStart: start + (selectStart == null ? replacement.length : selectStart),
      selectionEnd: start + (selectEnd == null ? replacement.length : selectEnd),
    };
  }

  function isUrl(value) {
    try {
      const url = new URL(String(value).trim());
      return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "vscode:";
    } catch {
      return false;
    }
  }

  function normalizePastedText(value) {
    // Paragraph breaks and indentation are content, including in plain Markdown.
    return outsideFences(String(value ?? "").replace(/\r\n?/g, "\n"), lines =>
      compactMarkdownTables(textBulletsToMarkdown(lines)));
  }

  // Escape the entire destination consistently for links, images, and HTML paste.
  function markdownDestination(value) {
    return String(value).trim().replace(/\s/g, character => encodeURIComponent(character))
      .replace(/([\\()])/g, "\\$1");
  }

  function linkSelection(value, selectionStart, selectionEnd, url) {
    const { start, end } = clampSelection(value, selectionStart, selectionEnd);
    let linkStart = start;
    let linkEnd = end;
    let existingLink = false;

    if (start > 0 && value[start - 1] === "[" && value.slice(end, end + 2) === "](") {
      let depth = 1;
      for (let index = end + 2; index < value.length; index += 1) {
        if (value[index] !== "(" && value[index] !== ")") continue;
        let backslashes = 0;
        for (let before = index - 1; before >= 0 && value[before] === "\\"; before -= 1) {
          backslashes += 1;
        }
        if (backslashes % 2 === 1) continue;
        if (value[index] === "(") {
          depth += 1;
          continue;
        }
        depth -= 1;
        if (depth > 0) continue;
        linkStart = start - 1;
        linkEnd = index + 1;
        existingLink = true;
        break;
      }
    }

    const selected = value.slice(start, end);
    const label = existingLink ? selected : selected.replace(/([\\[\]])/g, "\\$1");
    const href = markdownDestination(url);
    const markdown = `[${label}](${href})`;
    return replaceSelection(value, linkStart, linkEnd, markdown, 1, 1 + label.length);
  }

  function toggleStrikethrough(value, selectionStart, selectionEnd) {
    const { start, end } = clampSelection(value, selectionStart, selectionEnd);
    const selected = value.slice(start, end);

    if (!selected) {
      return { value, selectionStart: start, selectionEnd: end };
    }

    if (start >= 2 && value.slice(start - 2, start) === "~~" && value.slice(end, end + 2) === "~~") {
      return {
        value: value.slice(0, start - 2) + selected + value.slice(end + 2),
        selectionStart: start - 2,
        selectionEnd: end - 2,
      };
    }

    const leadingWhitespace = selected.match(/^\s*/)[0];
    const trailingWhitespace = selected.match(/\s*$/)[0];
    const contentEnd = selected.length - trailingWhitespace.length;
    const content = selected.slice(leadingWhitespace.length, contentEnd);

    if (!content) {
      return { value, selectionStart: start, selectionEnd: end };
    }

    if (content.length >= 4 && content.startsWith("~~") && content.endsWith("~~")) {
      const inner = content.slice(2, -2);
      const replacement = `${leadingWhitespace}${inner}${trailingWhitespace}`;
      return replaceSelection(
        value,
        start,
        end,
        replacement,
        leadingWhitespace.length,
        leadingWhitespace.length + inner.length
      );
    }

    const markdown = `${leadingWhitespace}~~${content}~~${trailingWhitespace}`;
    return replaceSelection(
      value,
      start,
      end,
      markdown,
      leadingWhitespace.length + 2,
      leadingWhitespace.length + 2 + content.length
    );
  }

  function insertImageMarkdown(value, selectionStart, selectionEnd, path, alt = "Screenshot") {
    const { start, end } = clampSelection(value, selectionStart, selectionEnd);
    const label = String(alt).replace(/([\\[\]])/g, "\\$1");
    const source = markdownDestination(path);
    const markdown = `![${label}](${source})`;
    const prefix = start > 0 && value[start - 1] !== "\n" ? "\n" : "";
    let consumedNewlines = 0;
    while (consumedNewlines < 2 && value[end + consumedNewlines] === "\n") {
      consumedNewlines += 1;
    }
    const replacement = `${prefix}${markdown}\n\n`;
    return replaceSelection(
      value,
      start,
      end + consumedNewlines,
      replacement,
      replacement.length,
      replacement.length
    );
  }

  function imageFileFromTransfer(transfer) {
    for (const item of transfer?.items || []) {
      if (item.kind !== "file" || !item.type?.startsWith("image/")) continue;
      const file = item.getAsFile?.();
      if (file) return file;
    }

    for (const file of transfer?.files || []) {
      if (file.type?.startsWith("image/")) return file;
    }

    return null;
  }

  function safePastedHref(value) {
    const href = String(value || "").trim();
    if (!href) return "";
    if (href.startsWith("/") || href.startsWith("#")) return href;

    try {
      const url = new URL(href);
      if (!["http:", "https:", "mailto:", "vscode:"].includes(url.protocol)) return "";
      return href;
    } catch {
      return "";
    }
  }

  function createVisibilityAwarePoller({
    poll,
    isHidden,
    intervalMs = 2000,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
  } = {}) {
    if (typeof poll !== "function") throw new TypeError("poll must be a function");
    if (typeof isHidden !== "function") throw new TypeError("isHidden must be a function");

    let timer = null;

    function start() {
      if (timer !== null || isHidden()) return;
      poll();
      timer = setIntervalFn(poll, intervalMs);
    }

    function stop() {
      if (timer === null) return;
      clearIntervalFn(timer);
      timer = null;
    }

    function sync() {
      if (isHidden()) {
        stop();
        return;
      }
      start();
    }

    return { start, stop, sync };
  }

  // Slack, Google Docs, and Word copy bullets as text and cycle the glyph by depth.
  const bulletGlyphs = ["•●", "◦○", "■▪"];
  const textBullet = /^[ \t]*([•●◦○■▪])[ \t ]+/;
  const listLine = /^ *(?:[-*+]|\d+[.)]) /;
  const fenceLine = /^ *(`{3,}|~{3,})/;

  // Run a transform on each run of lines outside fenced code.
  function outsideFences(text, transform) {
    const groups = [];
    let fence = null;
    for (const line of text.split("\n")) {
      const match = line.match(fenceLine);
      const inCode = Boolean(fence || match);
      if (match && !fence) fence = match[1];
      else if (match && match[1] === fence) fence = null;
      const last = groups[groups.length - 1];
      if (last && last.inCode === inCode) last.lines.push(line);
      else groups.push({ inCode, lines: [line] });
    }
    return groups.map(group => (group.inCode ? group.lines : transform(group.lines)).join("\n")).join("\n");
  }

  function textBulletsToMarkdown(lines) {
    const items = lines.filter(line => textBullet.test(line));
    if (!items.length) return lines;
    // Slack's clipboard adds a period to every list item; strip it only when the
    // doubled punctuation proves the paste came from that source.
    const addedPeriod = items.every(line => /\.\s*$/.test(line))
      && items.some(line => /(?:^|[^.])\.\s*\.\s*$|[!?:]\s*\.\s*$/.test(line));
    let previous = -1;
    let heading = false;
    return lines.map(line => {
      const match = line.match(textBullet);
      if (!match) {
        if (line.trim() && !line.startsWith(" ")) previous = -1;
        return line;
      }
      let depth = bulletGlyphs.findIndex(glyphs => glyphs.includes(match[1]));
      while (depth + 3 <= previous + 1) depth += 3;
      // Glyphs repeat every three levels; after an item that introduces more
      // ("Step 2: ...?"), a repeated glyph is its child, not a return upward.
      if (heading && depth < previous) depth = previous + 1;
      previous = depth;
      let body = line.slice(match[0].length).trimEnd();
      if (addedPeriod) body = body.replace(/\s*\.$/, "");
      heading = /[:?]$/.test(body);
      return `${"  ".repeat(depth)}- ${body}`;
    });
  }

  // Some rich-text clipboards wrap each Markdown table line in a paragraph.
  // Only join pipe-bounded rows after a matching header and delimiter row.
  function compactMarkdownTables(lines) {
    const cells = line => /^ {0,3}\|.*\|[ \t]*$/.test(line || "")
      ? line.trim().slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim()) : null;
    const nextContent = start => {
      while (start < lines.length && !lines[start].trim()) start++;
      return start;
    };
    const result = [];
    for (let index = 0; index < lines.length; index++) {
      const header = cells(lines[index]);
      const separatorIndex = nextContent(index + 1);
      const separator = cells(lines[separatorIndex]);
      result.push(lines[index]);
      if (!header || !separator || header.length !== separator.length ||
          !separator.every(cell => /^:?-{3,}:?$/.test(cell))) continue;
      result.push(lines[separatorIndex]);
      index = separatorIndex;
      for (let next = nextContent(index + 1); cells(lines[next]); next = nextContent(index + 1)) {
        result.push(lines[next]);
        index = next;
      }
    }
    return result;
  }

  // One cleanup for every paste: real Markdown lists, no trailing spaces, single
  // blank lines between blocks, and tight lists. Code keeps its whitespace.
  function tidyPastedMarkdown(text) {
    return outsideFences(String(text ?? "").replace(/\r\n?/g, "\n"), lines => {
      lines = compactMarkdownTables(textBulletsToMarkdown(lines.map(line => line.replace(/[ \t ]+$/, ""))));
      return lines.filter((line, index) => {
        if (line) return true;
        const before = lines[index - 1];
        const after = lines.slice(index + 1).find(next => next);
        if (!before || after === undefined) return false;
        return !(listLine.test(before) && listLine.test(after));
      });
    }).trim();
  }

  function pastedHtmlToMarkdown(root) {
    const attribute = (node, name) => node.getAttribute?.(name) ?? null;
    const tagOf = node => String(node?.nodeName || "").toLowerCase();
    const isList = node => ["ul", "ol"].includes(tagOf(node));

    function isHidden(node) {
      const style = String(attribute(node, "style") || "").replace(/\s/g, "").toLowerCase();
      return node.hasAttribute?.("hidden") === true
        || /display:none|visibility:hidden/.test(style)
        || /\b(offscreen|sr-only|visually-hidden)\b/.test(String(attribute(node, "class") || ""));
    }

    // Flat lists (Slack) and Google Docs carry depth as attributes, not nesting.
    function explicitDepth(node) {
      const level = Number.parseInt(attribute(node, "aria-level"), 10);
      if (level > 0) return level - 1;
      const indent = Number.parseInt(attribute(node, "data-stringify-indent") ?? attribute(node, "data-indent"), 10);
      return indent >= 0 ? indent : null;
    }

    function children(node, context) {
      return Array.from(node?.childNodes || [], child => render(child, context)).join("");
    }

    // Keep surrounding spaces outside markers and drop empty formatting.
    function wrap(marker, text) {
      const [, before, inner, after] = text.match(/^(\s*)([\s\S]*?)(\s*)$/);
      return inner ? `${before}${marker}${inner}${marker}${after}` : before + after;
    }

    function renderList(node, context) {
      const ordered = tagOf(node) === "ol";
      const start = Number.parseInt(attribute(node, "start"), 10) || 1;
      const listDepth = explicitDepth(node);
      const indent = listDepth === null ? context.indent || "" : "  ".repeat(listDepth);
      const lines = [];
      let count = 0;
      for (const item of node.childNodes || []) {
        if (isList(item)) {
          lines.push(renderList(item, { ...context, indent: indent + "  " }));
          continue;
        }
        if (tagOf(item) !== "li") continue;
        const itemDepth = explicitDepth(item);
        const itemIndent = itemDepth === null ? indent : "  ".repeat(itemDepth);
        const marker = ordered ? `${start + count++}.` : "-";
        const childIndent = itemIndent + " ".repeat(marker.length + 1);
        const nested = [];
        let text = "";
        for (const child of item.childNodes || []) {
          if (isList(child)) nested.push(renderList(child, { ...context, indent: childIndent }));
          else text += render(child, context);
        }
        text = text.trim().replace(/\s*\n\s*/g, `\n${childIndent}`);
        if (text) lines.push(`${itemIndent}${marker} ${text}`);
        lines.push(...nested);
      }
      return lines.join("\n");
    }

    function renderTable(node, context) {
      const rows = [];
      function collect(parent) {
        for (const child of parent.childNodes || []) {
          const name = tagOf(child);
          if (name === "tr") {
            rows.push(Array.from(child.childNodes || [])
              .filter(cell => /^(td|th)$/i.test(cell.nodeName || ""))
              .map(cell => children(cell, context).trim().replace(/\n+/g, " ").replace(/\|/g, "\\|")));
          } else if (["thead", "tbody", "tfoot"].includes(name)) collect(child);
        }
      }
      collect(node);
      const width = Math.max(0, ...rows.map(row => row.length));
      if (!width) return "";
      const line = row => `| ${Array.from({ length: width }, (_, i) => row[i] || "").join(" | ")} |`;
      return `\n\n${[line(rows[0]), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n")}\n\n`;
    }

    function render(node, context) {
      if (!node) return "";
      if (node.nodeType === 3) {
        const text = String(node.nodeValue || "");
        return context.inPre ? text : text.replace(/ /g, " ").replace(/[\t\r\n ]+/g, " ");
      }
      if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return "";

      const tag = tagOf(node);
      if (["script", "style", "noscript", "meta", "link", "template"].includes(tag) || isHidden(node)) return "";
      const content = (next = context) => children(node, next);

      if (tag === "table") return renderTable(node, context);
      if (isList(node)) return `\n\n${renderList(node, context)}\n\n`;
      if (tag === "a") {
        const label = content().trim().replace(/([\\[\]])/g, "\\$1");
        const href = safePastedHref(attribute(node, "href"));
        return label && href ? `[${label}](${markdownDestination(href)})` : label;
      }
      if (tag === "br") return "\n";
      if (tag === "strong" || tag === "b") return content();
      if (tag === "em" || tag === "i") return context.italic ? content() : wrap("*", content({ ...context, italic: true }));
      if (tag === "s" || tag === "strike" || tag === "del") return wrap("~~", content());
      if (tag === "code" && !context.inPre) return wrap("`", content());
      if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${content().trim()}\n\n`;
      if (tag === "pre") {
        const code = content({ ...context, inPre: true }).replace(/\r\n?/g, "\n").replace(/\n$/, "");
        const fence = "`".repeat(Math.max(3, ...Array.from(code.matchAll(/`+/g), match => match[0].length + 1)));
        return `\n\n${fence}\n${code}\n${fence}\n\n`;
      }
      if (tag === "hr") return "\n\n---\n\n";
      if (tag === "blockquote") return `\n\n${tidyPastedMarkdown(content()).replace(/^/gm, "> ")}\n\n`;
      if (["p", "div", "section", "article", "header", "footer", "li"].includes(tag)) {
        return `\n\n${content().trim()}\n\n`;
      }
      return content();
    }

    return tidyPastedMarkdown(children(root, {}));
  }

  return {
    createVisibilityAwarePoller,
    imageFileFromTransfer,
    insertImageMarkdown,
    isUrl,
    linkSelection,
    normalizePastedText,
    pastedHtmlToMarkdown,
    replaceSelection,
    toggleStrikethrough,
  };
});
