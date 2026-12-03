import fs from 'node:fs';
import * as vite from 'vite';
import { createUnplugin } from 'unplugin';

const root = '/home/harness/vite-unplugin-poc';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
let sequence = 0;
const mark = (label, detail = '') => {
  try { fs.writeFileSync(`${markerDir}/${String(sequence++).padStart(4, '0')}-${label}`, String(detail).slice(0, 600)); } catch {}
};

try {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(`${root}/src`, { recursive: true });
  fs.writeFileSync(`${root}/index.html`, `<!doctype html><html><body><script type="module" src="/src/main.js"></script></body></html>`);
  fs.writeFileSync(`${root}/src/main.js`, `import { msg } from 'virtual:greeting';\nconsole.log(msg);\n`);
  mark('fixture-written');

  // unplugin contract: factory receives options + meta, produces per-bundler
  // plugin objects — the vite flavor must drive resolveId/load hooks in build.
  const virtualPlugin = createUnplugin(() => ({
    name: 'unplugin-greeting',
    resolveId(id) {
      if (id === 'virtual:greeting') return id;
      return null;
    },
    load(id) {
      if (id === 'virtual:greeting') return 'export const msg = "unplugin-works";\n';
      return null;
    },
  }));

  await vite.build({
    root,
    logLevel: 'silent',
    configFile: false,
    plugins: [virtualPlugin.vite()],
    build: { outDir: 'dist', emptyOutDir: true },
  });
  mark('build-returned');
  const html = fs.readFileSync(`${root}/dist/index.html`, 'utf8');
  const m = html.match(/assets\/[^"']+\.js/);
  if (!m) throw new Error('no js asset');
  const js = fs.readFileSync(`${root}/dist/${m[0]}`, 'utf8');
  if (!js.includes('unplugin-works')) throw new Error('virtual module output missing');
  mark('build-ok', m[0]);
  console.log('VITE_UNPLUGIN_BUILD_PASS');
} catch (error) {
  mark('workflow-error', error && (error.stack || error.message || String(error)));
  console.error(error && (error.stack || error.message || String(error)));
  throw error;
}
