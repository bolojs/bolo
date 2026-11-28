import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
import { bundleEntry } from "@bolojs/registry/bundle";
import { createLiveShimRegistry } from "/home/own-agents/src/bolo/.worktrees/npm-fails/packages/node-runtime-shims/dist/index.js";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["vite"]);
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import * as vite from 'vite'; console.log(typeof vite.createServer);`);
const shims = createLiveShimRegistry({ vfs, cwd, argv:["node","e"], onStdout:()=>{}, onStderr:()=>{} });
globalThis.__browserContainers = { vfs, shims };
try {
  const { code } = await bundleEntry(`${cwd}/probe/entry.mjs`, { vfs, cwd, getShim:(b)=>shims[b] });
  console.log("BUNDLED OK");
} catch(e) { console.log("STACK:\n", (e.stack||"").slice(0,3000)); }
