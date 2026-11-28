import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
import { bundleEntry } from "@bolojs/registry/bundle";
import { createLiveShimRegistry } from "/home/own-agents/src/bolo/.worktrees/npm-fails/packages/node-runtime-shims/dist/index.js";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["parcel"]);
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import parcel from 'parcel';\nconsole.log(typeof parcel);`);
const shims = createLiveShimRegistry({ vfs, cwd, argv:["node","e"], onStdout:()=>{}, onStderr:()=>{} });
globalThis.__browserContainers = { vfs, shims };
try {
  const { code, warnings } = await bundleEntry(`${cwd}/probe/entry.mjs`, { vfs, cwd, getShim:(b)=>shims[b] });
  console.log("BUNDLED OK; warnings:", warnings.length);
  for (const w of warnings) console.log(" -", String(w).slice(0,160));
} catch(e) { console.log("ERR:", (e.message||"").slice(0,600)); }
