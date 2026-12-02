import fs from 'node:fs';
import * as vite from 'vite';
import vuePlugin from '@vitejs/plugin-vue';

const root = '/home/harness/vite-vue-poc';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
let sequence = 0;
const mark = (label, detail = '') => {
  try { fs.writeFileSync(`${markerDir}/${String(sequence++).padStart(4, '0')}-${label}`, String(detail)); } catch {}
};

try {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(`${root}/src`, { recursive: true });
  fs.writeFileSync(`${root}/index.html`, `<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>`);
  fs.writeFileSync(`${root}/src/App.vue`, `<template><h1>hello vue</h1></template>\n<script setup>const msg = 'vue'</script>\n`);
  fs.writeFileSync(`${root}/src/main.js`, `import { createApp } from 'vue';\nimport App from './App.vue';\ncreateApp(App).mount('#app');\n`);
  mark('fixture-written');

  await vite.build({
    root,
    logLevel: 'silent',
    configFile: false,
    plugins: [vuePlugin()],
    build: { outDir: 'dist', emptyOutDir: true },
  });
  mark('build-returned');
  const html = fs.readFileSync(`${root}/dist/index.html`, 'utf8');
  const m = html.match(/assets\/[^"']+\.js/);
  if (!m) throw new Error('no js asset in html');
  const js = fs.readFileSync(`${root}/dist/${m[0]}`, 'utf8');
  if (!js.includes('hello vue')) throw new Error('built js missing app semantics');
  mark('build-ok', `${js.length}b`);
  console.log('VITE_VUE_BUILD_PASS');
} catch (error) {
  mark('workflow-error', error && (error.stack || error.message || String(error)));
  console.error(error && (error.stack || error.message || String(error)));
  throw error;
}
