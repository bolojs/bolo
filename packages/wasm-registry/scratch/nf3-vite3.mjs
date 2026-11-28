import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
import { bundleEntry } from "@bolojs/registry/bundle";
import * as nws from "@bolojs/node-web-shims";
import { createLiveShimRegistry } from "/home/own-agents/src/bolo/.worktrees/npm-fails/packages/node-runtime-shims/dist/index.js";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["vite"]);
const src = `import * as vite from 'vite'; console.log(typeof vite.createServer);`;
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, src);
const shims = createLiveShimRegistry({ vfs, cwd, argv:["node","probe/entry.mjs"], onStdout:()=>{}, onStderr:()=>{} });
globalThis.__browserContainers = { vfs, shims };
try {
  const { code, warnings } = await bundleEntry(`${cwd}/probe/entry.mjs`, { vfs, cwd, getShim:(b)=>shims[b] });
  for (const w of warnings) console.log("WARN:", String(w).slice(0,150));
  const mod = await import("data:text/javascript,"+encodeURIComponent(code));
  console.log("LOADED OK, createServer:", typeof mod.createServer ?? typeof (await import("data:text/javascript,"+encodeURIComponent(code))).default?.createServer);
} catch(e) { console.log("BUNDLE ERROR:", (e.message||String(e)).slice(0,3000)); }
