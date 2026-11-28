import { VfsBus } from "@bolojs/fs";
import { bundleEntry } from "@bolojs/registry/bundle";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
vfs.hot.writeFileSync(`${cwd}/probe/dep.js`, `'use strict';\nrequire('./other');\nmodule.exports = { hi: 1 };\n`);
vfs.hot.writeFileSync(`${cwd}/probe/other.js`, `module.exports = 42;\n`);
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import d from './dep.js'; console.log(typeof d, JSON.stringify(d));`);
try {
  const { code } = await bundleEntry(`${cwd}/probe/entry.mjs`, { vfs, cwd });
  console.log(code.slice(-1500));
} catch(e){ console.log("ERR", e.message.slice(0,1500)); }
