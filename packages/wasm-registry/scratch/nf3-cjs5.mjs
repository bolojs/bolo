import { VfsBus } from "@bolojs/fs";
import { bundleEntry } from "@bolojs/registry/bundle";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
vfs.hot.writeFileSync(`${cwd}/probe/dep.js`, `'use strict';\n\nrequire('./other');\n`);
vfs.hot.writeFileSync(`${cwd}/probe/other.js`, `module.exports = 42;\n`);
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import d from './dep.js'; console.log('ok', typeof d);`);
const plugin = {
  name: "cjs-forcer",
  async load(id) {
    if (id.endsWith("/dep.js")) {
      return { code: vfs.hot.readFileSync(id, "utf8"), moduleType: "commonjs", map: null };
    }
    return null;
  },
};
// monkeypatch bundleEntry: use rolldown directly instead
const { rolldown } = await import("@rolldown/browser");
const b = await rolldown({ input: `${cwd}/probe/entry.mjs`, cwd, treeshake: false,
  plugins: [ { name:"vfsx", resolveId(id, importer){ const p = id.startsWith(".") ? new URL(id, "file://"+(importer??cwd+"/")).pathname : id; if (vfs.hot.existsSync(p)) return p; return null; }, load(id){ return { code: vfs.hot.readFileSync(id,"utf8"), map:null }; } }, plugin ] });
const out = await b.generate({ format: "esm" });
console.log(out.output[0].code.slice(-600));
