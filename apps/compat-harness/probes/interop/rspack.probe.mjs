import fs from 'node:fs';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
const mark = (name, data) => fs.writeFileSync(markerDir + '/' + name, String(data));
const feature = (name, ok) => console.log('FEATURE ' + name + (ok ? ' pass' : ' fail'));
try {
  const mod = await import('@rspack/browser');
  mark('0000-import', Object.keys(mod).slice(0, 8).join(','));
  feature('import', typeof mod.rspack === 'function');
  const { rspack, builtinMemFs } = mod;
  const { fs: mfs, vol } = builtinMemFs.memfs();
  vol.fromJSON({
    '/src/index.js': 'import { answer } from "./dep.js"; console.log("rspack-in-bolo", answer);',
    '/src/dep.js': 'export const answer = 42;',
  });
  feature('memfs', vol.existsSync('/src/index.js'));
  const compiler = rspack({
    context: '/',
    entry: './src/index.js',
    output: { path: '/dist', filename: 'bundle.js' },
    mode: 'production',
  });
  feature('compiler-create', typeof compiler.run === 'function');
  const stats = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rspack build timed out after 90s')), 90000);
    compiler.run((err, s) => { clearTimeout(timer); err ? reject(err) : resolve(s); });
  });
  feature('compile', !!stats);
  const errors = stats && typeof stats.hasErrors === 'function' && stats.hasErrors();
  feature('compile-no-errors', !errors);
  if (errors) {
    try {
      const info = stats.toJson({ errors: true });
      mark('errors', JSON.stringify((info.errors || []).slice(0, 2)).slice(0, 400));
      console.log('COMPILE_ERRORS ' + JSON.stringify((info.errors || []).slice(0, 1)).slice(0, 200));
    } catch {}
  }
  const candidates = ['/dist/bundle.js', '/dist/main.js'];
  const written = candidates.filter((p) => vol.existsSync(p));
  const anyOutput = written.length > 0;
  feature('output-written', anyOutput);
  if (anyOutput) {
    const code = vol.readFileSync(written[0], 'utf8');
    feature('output-has-answer', typeof code === 'string' && code.includes('42'));
  }
  // summary classification line for the matrix runner
  const keys = Object.keys(vol.toJSON ? vol.toJSON() : {}).filter((k) => k.startsWith('/dist'));
  mark('0002-dist', keys.join(','));
  console.log('RSPACK_PASS dist:' + keys.length);
} catch (err) {
  console.log('RSPACK_FAIL ' + String(err && err.message ? err.message : err).slice(0, 200));
  mark('0099-RSPACK_FAIL', String(err && err.message ? err.message : err).slice(0, 300));
}
