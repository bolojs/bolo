import fs from 'node:fs';
import * as vite from 'vite';

const root = '/home/harness/vite-backend-poc';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
let sequence = 0;
const mark = (label, detail = '') => {
  try { fs.writeFileSync(`${markerDir}/${String(sequence++).padStart(4, '0')}-${label}`, String(detail).slice(0, 600)); } catch {}
};

try {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(`${root}/src`, { recursive: true });
  fs.writeFileSync(`${root}/src/util.ts`, `export const greeting: string = 'hello-backend';\n`);
  fs.writeFileSync(`${root}/src/server.ts`, `
import { greeting } from './util';
import http from 'node:http';
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, greeting }));
});
server.listen(3210);
console.log('backend-listening');
`);
  fs.writeFileSync(`${root}/src/entry.ts`, `import './server';\n`);
  mark('fixture-written');

  // vite SSR build: the backend workflow lane — no html, node target
  await vite.build({
    root,
    logLevel: 'silent',
    configFile: false,
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      ssr: 'src/entry.ts',
      target: 'node22',
    },
  });
  mark('build-returned');
  let files = [];
  try {
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(`${root}/dist`);
  } catch (e) { mark('walk-error', String(e && e.message || e)); }
  const jsFile = files.find((f) => f.endsWith('.js') || f.endsWith('.mjs'));
  if (!jsFile) throw new Error('no js output in dist: ' + files.join(','));
  const js = fs.readFileSync(jsFile, 'utf8');
  if (!js.includes('hello-backend')) throw new Error('output missing fixture semantics');
  if (!js.includes('createServer')) throw new Error('output missing http server semantics');
  mark('build-ok', jsFile);
  console.log('VITE_BACKEND_BUILD_PASS');
} catch (error) {
  mark('workflow-error', error && (error.stack || error.message || String(error)));
  console.error(error && (error.stack || error.message || String(error)));
  throw error;
}
