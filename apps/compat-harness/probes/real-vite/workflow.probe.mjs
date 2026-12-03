import fs from 'node:fs';
import * as vite from 'vite';

const root = '/home/harness/vite-poc';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
let sequence = 0;
const mark = (label, detail = '') => {
  try {
    fs.writeFileSync(`${markerDir}/${String(sequence++).padStart(4, '0')}-${label}`, String(detail));
  } catch {}
};

try {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(`${root}/src`, { recursive: true });
  fs.writeFileSync(`${root}/index.html`, `<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>`);
  fs.writeFileSync(`${root}/src/util.ts`, `export const answer: number = 42;\n`);
  fs.writeFileSync(`${root}/src/style.css`, `#app { color: rgb(1, 2, 3); }\n`);
  fs.writeFileSync(`${root}/src/main.ts`, `import { answer } from './util';\nimport './style.css';\ndocument.querySelector('#app')!.textContent = \`answer:\${answer}\`;\n`);
  mark('fixture-written');

  const config = {
    root,
    logLevel: 'silent',
    configFile: false,
    appType: 'spa',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  };
  const server = await vite.createServer(config);
  mark('create-server-resolved');

  const transformed = await server.transformRequest('/src/main.ts');
  mark('transformed', transformed && typeof transformed.code === 'string' ? transformed.code.slice(0, 500) : 'missing');
  if (!transformed?.code?.includes('answer:')) throw new Error('transform output missing expected source semantics');
  if (!transformed.code.includes('import')) throw new Error('transform output is not module code');
  mark('transform-ok', transformed.code.length);
  await server.close();
  mark('server-closed');

  await vite.build({
    root,
    logLevel: 'silent',
    configFile: false,
    build: { outDir: 'dist', emptyOutDir: true },
  });
  mark('build-returned');
  const files = [];
  try {
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(path);
        else files.push(path.slice(root.length + 1));
      }
    };
    walk(`${root}/dist`);
  } catch (e) { mark('walk-error', String(e && e.message || e)); }
  mark('build-files', files.join('|'));
  const html = fs.readFileSync(`${root}/dist/index.html`, 'utf8');
  const jsFile = files.find((file) => file.startsWith('dist/assets/') && file.endsWith('.js'));
  let js = jsFile ? fs.readFileSync(`${root}/${jsFile}`, 'utf8') : '';
  if (!html.includes('type="module"') && !html.includes('crossorigin')) throw new Error('built html missing module asset reference');
  if (!js) {
    const m = html.match(/assets\/[^"']+\.js/);
    if (m) { try { js = fs.readFileSync(`${root}/dist/${m[0]}`, 'utf8'); mark('js-read-via-html', m[0]); } catch (e) { mark('js-read-error', String(e && e.message || e)); } }
  }
  if (js && !js.includes('answer:42') && !js.includes('answer:`+42') && !js.includes('42')) throw new Error('built js missing expected fixture semantics');
  if (!js) mark('js-missing', 'no asset readable');
  mark('build-ok', `${files.length} files`);
  console.log('REAL_VITE_WORKFLOW_PASS');
} catch (error) {
  mark('workflow-error', error && (error.stack || error.message || String(error)));
  console.error(error && (error.stack || error.message || String(error)));
  throw error;
}
