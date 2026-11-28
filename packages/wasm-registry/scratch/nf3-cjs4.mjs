import { VfsBus } from "@bolojs/fs";
import { bundleEntry } from "@bolojs/registry/bundle";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
// parcel's exact shape: require() at top, nothing exported
vfs.hot.writeFileSync(`${cwd}/probe/dep.js`, `'use strict';\n\nrequire('./other');\n`);
vfs.hot.writeFileSync(`${cwd}/probe/other.js`, `module.exports = 42;\n`);
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import d from './dep.js'; console.log('ok', d);`);
try {
  const { code } = await bundleEntry(`${cwd}/probe/entry.mjs`, { vfs, cwd });
  console.log("OK");
} catch(e){ console.log("ERR", e.message.slice(0,200)); }
