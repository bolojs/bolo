import fs from 'node:fs';
import * as vite from 'vite';

const root = '/home/harness/vite-react-poc';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
let sequence = 0;
const mark = (label, detail = '') => {
  try { fs.writeFileSync(`${markerDir}/${String(sequence++).padStart(4, '0')}-${label}`, String(detail)); } catch {}
};

try {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(`${root}/src`, { recursive: true });
  fs.writeFileSync(`${root}/index.html`, `<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`);
  fs.writeFileSync(`${root}/src/App.jsx`, `export default function App() { return <h1>hello react</h1>; }\n`);
  fs.writeFileSync(`${root}/src/main.jsx`, `import React from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\ncreateRoot(document.getElementById('root')).render(<App />);\n`);
  mark('fixture-written');

  await vite.build({
    root,
    logLevel: 'silent',
    configFile: false,
    build: { outDir: 'dist', emptyOutDir: true },
  });
  mark('build-returned');
  const html = fs.readFileSync(`${root}/dist/index.html`, 'utf8');
  const m = html.match(/assets\/[^"']+\.js/);
  if (!m) throw new Error('no js asset in html: ' + html.slice(0, 300));
  const js = fs.readFileSync(`${root}/dist/${m[0]}`, 'utf8');
  if (!js.includes('hello react')) throw new Error('built js missing app semantics');
  mark('build-ok', `${js.length}b`);
  console.log('VITE_REACT_BUILD_PASS');
} catch (error) {
  mark('workflow-error', error && (error.stack || error.message || String(error)));
  console.error(error && (error.stack || error.message || String(error)));
  throw error;
}
