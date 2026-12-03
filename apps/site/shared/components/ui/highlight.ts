/** Token kinds rendered by CodeBlock. Matches the --syntax-* tokens. */
export type TokenKind = "kw" | "str" | "fn" | "num" | "com" | "plain";
export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set([
  "import", "from", "export", "const", "let", "var", "await", "async", "return", "new",
  "function", "if", "else", "for", "of", "in", "true", "false", "null", "undefined", "type",
  "interface", "class", "extends", "default", "typeof",
]);

const PATTERN =
  /(\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)/g;

const classify = (m: RegExpMatchArray): TokenKind => {
  const [, com, str, num, fn, word] = m;
  if (com) return "com";
  if (str) return "str";
  if (num) return "num";
  if (fn) return KEYWORDS.has(fn) ? "kw" : "fn";
  if (word && KEYWORDS.has(word)) return "kw";
  return "plain";
};

/**
 * Tiny JS/TS highlighter for static marketing snippets. Not a parser: good
 * enough for short, hand-written examples, and zero runtime cost because it
 * runs during the Astro build.
 */
export const highlight = (source: string): Token[][] =>
  source.split("\n").map((line) => {
    const tokens: Token[] = [];
    let last = 0;
    for (const m of line.matchAll(PATTERN)) {
      const index = m.index ?? 0;
      if (index > last) tokens.push({ kind: "plain", text: line.slice(last, index) });
      tokens.push({ kind: classify(m), text: m[0] });
      last = index + m[0].length;
    }
    if (last < line.length) tokens.push({ kind: "plain", text: line.slice(last) });
    return tokens;
  });
