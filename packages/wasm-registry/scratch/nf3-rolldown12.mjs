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
try {
  const { code } = await bundleEntry(`${cwd}/probe/entry.mjs`, { vfs, cwd, getShim:(b)=>shims[b] });
  const i = code.indexOf("Cannot find native binding");
  console.log("=== bundle around binding:");
  console.log(code.slice(i-4000, i+200));
  const j = code.indexOf("binding-wasm32-wasi");
  console.log("=== occurrences of binding-wasm32-wasi:", code.split("binding-wasm32-wasi").length-1);
} catch(e) { console.log("ERR", e.message.slice(0,2000)); }
