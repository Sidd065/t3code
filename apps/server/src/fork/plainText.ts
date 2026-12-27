/** Turns an agent's Markdown into text for a notification, which shows no formatting. */

const FENCE = /^\s*(`{3,}|~{3,})/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** Markers count only where they stand around words, so `snake_case` and `2 * 3 * 4` stay. */
const plainWords = (text: string) =>
  text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "$1")
    .replace(/(?<!\w)__(\S(?:.*?\S)?)__(?!\w)/g, "$1")
    .replace(/(?<![\w*])\*([^\s*](?:[^*]*[^\s*])?)\*(?![\w*])/g, "$1")
    .replace(/(?<!\w)_([^\s_](?:[^_]*[^\s_])?)_(?!\w)/g, "$1")
    .replace(/~~(\S(?:.*?\S)?)~~/g, "$1");

/** Stands for a piece of code while the rest of its line is cleaned. No font has it. */
const CODE = "\uE000";

/** Code inside a line stays as it is, without its marks. */
function plainInline(line: string): string {
  const codes: Array<string> = [];
  const text = line.replace(/`+[^`]+`+/g, (code) => {
    codes.push(code.replace(/^`+|`+$/g, ""));
    return CODE;
  });
  return plainWords(text).replaceAll(CODE, () => codes.shift() ?? "");
}

function plainLine(line: string): string | null {
  if (RULE.test(line)) return null;
  if (line.includes("|") && TABLE_RULE.test(line)) return null;
  const cells = /^\s*\|(.*)\|\s*$/.exec(line)?.[1];
  if (cells !== undefined) {
    return cells
      .split("|")
      .map((cell) => plainInline(cell.trim()))
      .join(" · ");
  }
  return plainInline(
    line
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s{0,3}>\s?/, "")
      .replace(/^(\s*)[-*+]\s+\[ \]\s+/, "$1☐ ")
      .replace(/^(\s*)[-*+]\s+\[[xX]\]\s+/, "$1☑ ")
      .replace(/^(\s*)[-*+]\s+/, "$1• "),
  );
}

/** Without empty lines, because a notification has little room. */
export function plainText(markdown: string): string {
  let fence: string | null = null;
  const lines: Array<string> = [];
  for (const line of markdown.split(/\r?\n/)) {
    const mark = FENCE.exec(line)?.[1];
    if (mark !== undefined && (fence === null || mark.startsWith(fence))) {
      fence = fence === null ? mark : null;
      continue;
    }
    const text = fence === null ? plainLine(line) : line;
    if (text !== null && text.trim() !== "") lines.push(text.trimEnd());
  }
  return lines.join("\n");
}
