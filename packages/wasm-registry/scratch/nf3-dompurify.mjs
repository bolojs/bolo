import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
import { bundleEntry } from "@bolojs/registry/bundle";
import { createLiveShimRegistry } from "/home/own-agents/src/bolo/.worktrees/npm-fails/packages/node-runtime-shims/dist/index.js";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["dompurify","happy-dom"]);
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/probe/entry.mjs`, `import DOMPurify from 'dompurify';\nimport { Window } from 'happy-dom';\nconst purify = DOMPurify(new Window());\nconsole.log(purify.sanitize('<script>x</script><b>ok</b>'));`);
const shims = createLiveShimRegistry({ vfs, cwd, argv:["node","e"], onStdout:(s)=>console.log("[out]",s), onStderr:(s)=>console.log("[err]",s) });
globalThis.__browserContainers = { vfs, shims };
const { code } = await bundleEntry(`${cwd}/probe/entry.mjs`, { vfs, cwd, getShim:(b)=>shims[b] });
const lines = code.split("\n");
console.log("total lines:", lines.length);
try {
  const mod = await import("data:text/javascript,"+encodeURIComponent(code));
  console.log("LOADED");
} catch(e) { console.log("LOAD ERR:", e.message, "\n", (e.stack||"").slice(0,1500)); }
