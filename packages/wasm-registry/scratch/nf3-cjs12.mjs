import { VfsBus } from "@bolojs/fs";
const { rolldown } = await import("@rolldown/browser");
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
vfs.hot.writeFileSync(`${cwd}/probe/dep.js`, `'use strict';\n\nrequire('./other');\n`);
vfs.hot.writeFileSync(`${cwd}/probe/other.js`, `module.exports = 42;\n`);
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import d from './dep.js'; console.log('ok', typeof d);`);
for (const t of ["commonjs-with-extension", "cjs-with-extension"]) {
  try {
    const b = await rolldown({ input: `${cwd}/probe/entry.mjs`, cwd, treeshake: false,
      moduleTypes: { js: t },
      plugins: [{ name:"vfsx",
        resolveId(id, importer){
          if (id.startsWith("/") && vfs.hot.existsSync(id)) return id;
          if (id.startsWith(".")) {
            const base = importer ? importer.slice(0, importer.lastIndexOf("/")) : cwd;
            const p = new URL(id, "file://" + base + "/").pathname;
            if (vfs.hot.existsSync(p)) return p;
          }
          return null;
        },
        load(id){ return vfs.hot.existsSync(id) ? { code: vfs.hot.readFileSync(id, "utf8"), map: null } : null; } }] });
    const out = await b.generate({ format: "esm" });
    console.log(t, "OK:", out.output[0].code.slice(-300));
  } catch(e) { console.log(t, "ERR:", String(e.message).slice(0,150)); }
}
