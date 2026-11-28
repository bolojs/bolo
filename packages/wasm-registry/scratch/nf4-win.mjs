import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
import { bundleEntry } from "@bolojs/registry/bundle";
import { createLiveShimRegistry } from "/home/own-agents/src/bolo/.worktrees/npm-fails/packages/node-runtime-shims/dist/index.js";
import { writeFileSync } from "node:fs";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["winston"]);
// dump dabh + triple-beam files
const dump=(dir)=>{
  for (const e of vfs.hot.readdirSync(dir,{withFileTypes:true})) {
    const p = dir.endsWith("/")? dir+e.name : dir+"/"+e.name;
    if (e.isDirectory()) dump(p);
    else if (e.name.endsWith(".js")) {
      const c = vfs.hot.readFileSync(p,"utf8");
      if (c.includes("require(") || c.length<800) console.log("=== ", p, "\n", c.slice(0,500));
    }
  }
};
dump("/home/web/app/node_modules/.bolo/@dabh/diagnostics@2.0.9/node_modules/@dabh/diagnostics");dump("/home/web/app/node_modules/.bolo/triple-beam@1.4.1/node_modules/triple-beam");;
