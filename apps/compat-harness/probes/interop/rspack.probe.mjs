import fs from 'node:fs';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
const mark = (name, data) => fs.writeFileSync(markerDir + '/' + name, String(data));
try {
  const mod = await import('@rspack/browser');
  mark('0000-import', Object.keys(mod).slice(0, 8).join(','));
  console.log('IMPORT_OK keys:' + Object.keys(mod).length + ' rspack:' + typeof mod.rspack + ' memfs:' + typeof mod.builtinMemFs);
  const { rspack, builtinMemFs } = mod;
  if (typeof rspack !== 'function') throw new Error('rspack export missing: ' + typeof rspack);
  const { fs: mfs, vol } = builtinMemFs.memfs();
  vol.fromJSON({ '/src/index.js': 'export const answer = 42; console.log("rspack-in-bolo", answer);' });
  const compiler = rspack({
    context: '/',
    entry: './src/index.js',
    output: { path: '/dist', filename: 'bundle.js' },
    mode: 'production',
  });
  mark('0001-compiler', 'created');
  const stats = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rspack build timed out after 45s')), 45000);
    compiler.run((err, s) => { clearTimeout(timer); err ? reject(err) : resolve(s); });
  });
  const out = vol.existsSync('/dist/bundle.js') || (mfs.existsSync && mfs.existsSync('/dist/bundle.js'));
  mark('0002-build', 'stats:' + (stats ? 'yes' : 'no') + ' output:' + out);
  if (!stats) throw new Error('no stats');
  mark('0003-RSPACK_PASS', 'done');
  console.log('RSPACK_PASS output:' + out);
} catch (err) {
  console.log('RSPACK_FAIL ' + String(err && err.message ? err.message : err).slice(0, 200));
  mark('0099-RSPACK_FAIL', String(err && err.message ? err.message : err).slice(0, 300) + '|' + String(err && err.stack ? err.stack : '').slice(0, 300));
}
