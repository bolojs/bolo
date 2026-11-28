import { VfsBus } from "@bolojs/fs";
const { rolldown } = await import("@rolldown/browser");
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
vfs.hot.writeFileSync(`${cwd}/probe/dep.js`, `'use strict';\n\nrequire('./other');\n`);
vfs.hot.writeFileSync(`${cwd}/probe/other.js`, `module.exports = 42;\n`);
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import d from './dep.js'; console.log('ok', typeof d);`);
const b = await rolldown({ input: `${cwd}/probe/entry.mjs`, cwd, treeshake: false,
  plugins: [{
    name:"vfsx",
    resolveId(id, importer){
      let p = null;
      if (id.startsWith("/") && vfs.hot.existsSync(id)) p = id;
      else if (id.startsWith(".")) {
        const base = importer ? importer.slice(0, importer.lastIndexOf("/")) : cwd;
        p = new URL(id, "file://" + base + "/").pathname;
      }
      if (!p || !vfs.hot.existsSync(p)) return null;
      const code = vfs.hot.readFileSync(p, "utf8");
      const looksCjs = p.endsWith(".js") && !/^\s*(?:import|export)\s/m.test(code) && /\b(?:require|module\.exports|exports\.)/.test(code);
      return looksCjs ? { id: p, moduleType: "commonjs" } : p;
    },
    load(id){
      if (!vfs.hot.existsSync(id)) return null;
      return { code: vfs.hot.readFileSync(id, "utf8"), map: null };
    }
  }] });
const out = await b.generate({ format: "esm" });
console.log("OK:", out.output[0].code.slice(-600));
