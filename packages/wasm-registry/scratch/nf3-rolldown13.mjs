import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
import { bundleEntry } from "@bolojs/registry/bundle";
import { createLiveShimRegistry } from "/home/own-agents/src/bolo/.worktrees/npm-fails/packages/node-runtime-shims/dist/index.js";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["rolldown"]);
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import { rolldown } from 'rolldown'; console.log(typeof rolldown);`);
const shims = createLiveShimRegistry({ vfs, cwd, argv:["node","e"], onStdout:()=>{}, onStderr:()=>{} });
globalThis.__browserContainers = { vfs, shims };
const { code } = await bundleEntry(`${cwd}/probe/entry.mjs`, { vfs, cwd, getShim:(b)=>shims[b] });
// find the __require definition and the wasi require call
const m = code.match(/var __require = [^;]+;/);
console.log("__require def:", m ? m[0].slice(0,600) : "NOT FOUND");
const i = code.indexOf("__require(\"@rolldown/binding-wasm32-wasi\")");
console.log("=== require call context:\n", code.slice(i-300, i+300));
