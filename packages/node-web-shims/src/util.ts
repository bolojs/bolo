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
