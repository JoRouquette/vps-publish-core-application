const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

/** Longest inline code span looked for, so the scan stays linear on pathological input. */
const MAX_INLINE_CODE_SPAN = 4096;

const BLANK_LINE = /\r?\n[ \t]*\r?\n/;

/** Index of the first backtick run of exactly `length` characters (CommonMark closing rule). */
function findRunOfLength(text: string, length: number): number {
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '`') {
      i++;
      continue;
    }
    let end = i;
    while (text[end] === '`') end++;
    if (end - i === length) return i;
    i = end;
  }
  return -1;
}

function isFenceClose(line: string, marker: string): boolean {
  const trimmed = line.replace(/^ {0,3}/, '').replace(/[ \t\r]+$/, '');
  return (
    trimmed.length >= marker.length &&
    trimmed[0] === marker[0] &&
    [...trimmed].every((char) => char === marker[0])
  );
}

/**
 * Removes Obsidian comments (`%% ... %%`, inline or spanning several lines) from a note body, so
 * their text, links and embeds are never published. Fenced code blocks and inline code are left
 * untouched, and a `%%` that is never closed is kept as is.
 */
export function stripObsidianComments(content: string): string {
  if (!content.includes('%%')) {
    return content;
  }

  let out = '';
  let i = 0;

  while (i < content.length) {
    const atLineStart = i === 0 || content[i - 1] === '\n';

    if (atLineStart) {
      const lineEnd = content.indexOf('\n', i);
      const line = content.slice(i, lineEnd === -1 ? content.length : lineEnd);
      const fence = FENCE_OPEN.exec(line);
      // CommonMark: a backtick fence cannot have a backtick in its info string (inline code).
      if (fence && !(fence[1][0] === '`' && line.slice(fence[0].length).includes('`'))) {
        const marker = fence[1];
        let cursor = lineEnd === -1 ? content.length : lineEnd + 1;
        while (cursor < content.length) {
          const next = content.indexOf('\n', cursor);
          const current = content.slice(cursor, next === -1 ? content.length : next);
          cursor = next === -1 ? content.length : next + 1;
          if (isFenceClose(current, marker)) {
            break;
          }
        }
        out += content.slice(i, cursor);
        i = cursor;
        continue;
      }
    }

    const char = content[i];

    if (char === '`') {
      let runEnd = i;
      while (content[runEnd] === '`') runEnd++;
      const run = content.slice(i, runEnd);
      // Only the next MAX_INLINE_CODE_SPAN characters are looked at: the scan stays linear.
      const window = content.slice(runEnd, runEnd + MAX_INLINE_CODE_SPAN);
      const paragraphEnd = BLANK_LINE.exec(window);
      const close = findRunOfLength(
        paragraphEnd ? window.slice(0, paragraphEnd.index) : window,
        run.length
      );
      if (close !== -1) {
        const end = runEnd + close + run.length;
        out += content.slice(i, end);
        i = end;
      } else {
        out += run;
        i = runEnd;
      }
      continue;
    }

    if (char === '%' && content[i + 1] === '%') {
      const close = content.indexOf('%%', i + 2);
      if (close !== -1) {
        i = close + 2;
        continue;
      }
      out += content.slice(i);
      break;
    }

    out += char;
    i++;
  }

  return out;
}
