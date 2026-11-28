/**
 * Stub for the Node-only `node:fs` sync helpers that `@rolldown/browser`'s
 * `utils-index.browser.mjs` imports at module scope (lstatSync, realpathSync,
 * statSync). They back its filesystem watcher, which cannot run in a browser
 * at all — but the static import still has to resolve for the module to
 * evaluate. The harness rewrites that import to this file when serving
 * @rolldown/browser (see vite.config.ts's browserChainRewrite plugin).
 *
 * The stubs throw rather than silently returning fake data: a caller that
 * actually needs filesystem stats in the browser has no correct answer.
 */
const unsupported = (name) => () => {
  throw new Error(`[rolldown-browser] fs.${name} is not available in the browser`);
};

export const lstatSync = unsupported("lstatSync");
export const realpathSync = unsupported("realpathSync");
export const statSync = unsupported("statSync");
