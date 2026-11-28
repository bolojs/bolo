import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["vite"]);
// find binding.js / native binding lookups
const walk=(dir,depth=0)=>{
  let ents; try { ents=vfs.hot.readdirSync(dir,{withFileTypes:true}); } catch { return; }
  for (const e of ents) { const p=dir+"/"+e.name;
    if (e.isDirectory()) { if(depth<6) walk(p,depth+1); }
    else if (p.includes("rolldown") && e.name.endsWith(".js")) {
      let c; try { c=vfs.hot.readFileSync(p,"utf8"); } catch { continue; }
      if (c.includes("Cannot find native binding")) console.log("THROW:",p);
    }
  }
};
walk("/home/web/app/node_modules/.bolo");
