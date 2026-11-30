/**
 * Shared file fixtures used by probes. Keep them minimal — probes mount
 * what they declare; these factories just avoid duplicating literals.
 */
import type { FileTree } from "./types.js";

/** Removes ANSI SGR escape sequences (some runtimes colorize stdout). */
export const stripAnsi = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");

export const helloJs = (message: string): string => `console.log(${JSON.stringify(message)});
`;

export const nodeScript = (): string => `
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const events = require('node:events');

const dir = path.join('/tmp', 'parity', 'nested');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'data.txt'), 'parity-' + crypto.randomUUID().slice(0, 8));
console.log('read:', fs.readFileSync(path.join(dir, 'data.txt'), 'utf8').startsWith('parity-'));
const ee = new events.EventEmitter();
ee.on('ping', (v) => console.log('event:', v === 42));
ee.emit('ping', 42);
console.log('join:', path.join('a', 'b') === 'a/b' || path.sep === '/');
`;

export const exitScript = (code: number): string => `process.exit(${code});
`;

/**
 * Render-and-report entry used by the dev-server probes. The postMessage is
 * the cross-origin observable signal: WebContainer previews cannot be DOM-
 * inspected from the harness page, but same- and cross-origin frames can both
 * post their rendered marker back to it.
 */
export const hmrEntry = (marker: string): string => `const marker = ${JSON.stringify(marker)};
document.getElementById('root').innerHTML = '<h1>' + marker + '</h1>';
if (window.parent && window.parent !== window) {
  window.parent.postMessage({ source: 'parity-hmr', marker }, '*');
}
if (import.meta.hot) import.meta.hot.accept();
`;

export const HMR_MARKER_V1 = "PARITY_MARKER_V1";
export const HMR_MARKER_V2 = "PARITY_MARKER_V2";

export const reactViteProject = (reactVersion: string): FileTree => ({
  "package.json": {
    file: {
      contents: JSON.stringify(
        {
          name: "parity-react",
          private: true,
          type: "module",
          scripts: { dev: "vite" },
          dependencies: {
            react: reactVersion,
            "react-dom": reactVersion,
          },
          devDependencies: { vite: "^5.4.0" },
        },
        null,
        2,
      ),
    },
  },
  "index.html": {
    file: {
      contents: `<!doctype html>
<html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>
`,
    },
  },
  "src/main.jsx": {
    file: { contents: hmrEntry(HMR_MARKER_V1) },
  },
});
