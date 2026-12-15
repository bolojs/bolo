import unenvUtil from "unenv/node/util";
import { promisify as unenvPromisify } from "unenv/node/util";

import { customInspectSymbol, format, formatWithOptions, inspect } from "./util/inspect.js";
import { utilTypes } from "./util/types.js";

export * from "unenv/node/util";

export { format, formatWithOptions, inspect };
export type { InspectOptions } from "./util/inspect.js";

// unenv's util.mjs imports `node:util/types` itself, which lands as a dead
// `browser_external_*` namespace in consumer bundles. unenv's own
// `node/util/types` module is used as the base, but its predicates are mostly
// `notImplemented()` stubs (they throw) and its `isExternal` is a constant
// `false`, so the browser-faithful implementation in ./util/types.ts replaces
// it wholesale.
export const types = utilTypes;

/**
 * unenv's `promisify()` reads its own custom-promisify symbol (not Node's
 * `Symbol.for("nodejs.util.promisify.custom")`). Expose it so other shims
 * can tag their functions with the symbol unenv's promisify actually reads.
 */
export const customPromisifySymbol = (unenvUtil as unknown as { promisify: { custom: symbol } })
  .promisify.custom;

/**
 * `util.promisify` — Node reads `Symbol.for("nodejs.util.promisify.custom")`
 * (and keeps `.custom` pointing at it). unenv's version reads its own
 * module-local symbol, so a function tagged with Node's symbol (or vice
 * versa) is invisible. Try both.
 */
const promisify = <F extends (...args: any[]) => any>(fn: F) => {
  const tagged =
    (fn as Record<PropertyKey, unknown>)[Symbol.for("nodejs.util.promisify.custom")] ??
    (fn as Record<PropertyKey, unknown>)[customPromisifySymbol];
  if (tagged) return tagged as (...args: Parameters<F>) => Promise<unknown>;
  return unenvPromisify(fn as never);
};
promisify.custom = Symbol.for("nodejs.util.promisify.custom");

export const callbackify = <T extends unknown[]>(fn: (...args: [...T]) => Promise<unknown>) => {
  const callbackified = (...args: [...T, (err: unknown, value?: unknown) => void]) => {
    const cb = args.pop() as (err: unknown, value?: unknown) => void;
    Promise.resolve()
      .then(() => fn(...(args as unknown as T)))
      .then(
        (v) => cb(null, v),
        (e) => cb(e),
      );
  };
  return callbackified;
};

export const toUSVString = (val: unknown): string => {
  const s = String(val);
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "�");
};

/**
 * Node 22+ `util.getCallSites()`. unenv stubs it as notImplemented, which
 * kills pino's transport-target resolution at import time. Implemented with
 * the V8 stack trace API — the same API Node itself uses, and available in
 * Chromium/webkit-based browser engines where bolo runs.
 */
export interface CallSiteInfo {
  functionName: string | undefined;
  scriptName: string | undefined;
  lineNumber: number | undefined;
  columnNumber: number | undefined;
}

export const getCallSites = (frameCount = 10): CallSiteInfo[] => {
  const prepare = Error.prepareStackTrace;
  const err = new Error();
  Error.prepareStackTrace = (_e, frames) => frames;
  const frames = (err.stack as unknown as NodeJS.CallSite[] | undefined) ?? [];
  Error.prepareStackTrace = prepare;
  return (Array.isArray(frames) ? frames : []).slice(1, frameCount + 1).map((frame) => ({
    functionName: frame.getFunctionName() ?? undefined,
    scriptName: frame.getScriptNameOrSourceURL() ?? frame.getFileName() ?? undefined,
    lineNumber: frame.getLineNumber() ?? undefined,
    columnNumber: frame.getColumnNumber() ?? undefined,
  }));
};

/**
 * `util.stripVTControlCharacters` — strips ANSI escape sequences. unenv
 * stubs it as notImplemented, which breaks CLI packages like ora. The regex
 * matches Node's own implementation: CSI sequences plus a few legacy
 * single-character escapes.
 */
export const stripVTControlCharacters = (str: string): string =>
  String(str).replace(
    // eslint-disable-next-line no-control-regex
    /(?:\x1B[@-Z\\-_]|\x1B\[[0-?]*[ -/]*[@-~]|\x1B\][^\x07]*(?:\x07|\x1B\\)|\x9B[0-?]*[ -/]*[@-~])/g,
    "",
  );

/**
 * `util.styleText` — wraps text in the ANSI SGR sequences for the named
 * formats. unenv stubs it as notImplemented, which kills CLI prompt
 * packages (inquirer dies at import time). Covers Node's documented color,
 * background-color and modifier names; unknown names throw the same
 * TypeError shape Node raises for them.
 */
const STYLE_TEXT_CODES: Record<string, [number, number]> = {
  reset: [0, 0],
  bold: [1, 22],
  dim: [2, 22],
  italic: [3, 23],
  underline: [4, 24],
  blink: [5, 25],
  inverse: [7, 27],
  hidden: [8, 28],
  strikethrough: [9, 29],
  doubleunderline: [21, 24],
  black: [30, 39],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  blue: [34, 39],
  magenta: [35, 39],
  cyan: [36, 39],
  white: [37, 39],
  gray: [90, 39],
  grey: [90, 39],
  brightred: [91, 39],
  brightgreen: [92, 39],
  brightyellow: [93, 39],
  brightblue: [94, 39],
  brightmagenta: [95, 39],
  brightcyan: [96, 39],
  brightwhite: [97, 39],
  bgblack: [40, 49],
  bgred: [41, 49],
  bggreen: [42, 49],
  bgyellow: [43, 49],
  bgblue: [44, 49],
  bgmagenta: [45, 49],
  bgcyan: [46, 49],
  bgwhite: [47, 49],
  bggray: [100, 49],
  bggrey: [100, 49],
  bgbrightred: [101, 49],
  bgbrightgreen: [102, 49],
  bgbrightyellow: [103, 49],
  bgbrightblue: [104, 49],
  bgbrightmagenta: [105, 49],
  bgbrightcyan: [106, 49],
  bgbrightwhite: [107, 49],
};

export const styleText = (format: string | string[], text: string): string => {
  const formats = Array.isArray(format) ? format : [format];
  const parts = formats.map((name) => {
    const codes = STYLE_TEXT_CODES[String(name).toLowerCase()];
    if (!codes) {
      throw new TypeError(
        `The argument 'format' must be one of ${Object.keys(STYLE_TEXT_CODES).join(", ")}. Received '${name}'`,
      );
    }
    return codes;
  });
  const open = parts.map(([o]) => o).join(";");
  const close = parts
    .map(([, c]) => c)
    .reverse()
    .join(";");
  return `\x1B[${open}m${String(text)}\x1B[${close}m`;
};

const util = {
  ...unenvUtil,
  types: utilTypes,
  inspect,
  format,
  formatWithOptions,
  callbackify,
  toUSVString,
  promisify,
  getCallSites,
  stripVTControlCharacters,
  styleText,
};

/**
 * Creates a node:util shim. Overrides unenv's `format`/`inspect` (which broke
 * on non-string format args and circular objects) and wires `types` to the
 * real `unenv/node/util/types` module rather than the dead `node:util/types`
 * import inside unenv's util.
 */
export const createUtilShim = (): typeof util => {
  return util;
};

export { customInspectSymbol };

export default createUtilShim();
