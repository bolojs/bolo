import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["parcel"]);
// find .node files
const walk=(dir,depth=0)=>{
  let ents; try { ents=vfs.hot.readdirSync(dir,{withFileTypes:true}); } catch { return; }
  for (const e of ents) { const p=dir+"/"+e.name;
    if (e.isDirectory()) { if(depth<6) walk(p,depth+1); }
    else if (e.name.endsWith(".node")) console.log("NODE:",p);
  }
};
walk("/home/web/app/node_modules/.bolo");
// find which file references ./artifacts/index.browser-x64.node
const walk2=(dir,depth=0)=>{
  let ents; try { ents=vfs.hot.readdirSync(dir,{withFileTypes:true}); } catch { return; }
  for (const e of ents) { const p=dir+"/"+e.name;
    if (e.isDirectory()) { if(depth<6) walk2(p,depth+1); }
    else if (e.name.endsWith(".js")) {
      let c; try { c=vfs.hot.readFileSync(p,"utf8"); } catch { continue; }
      if (c.includes("artifacts/index.browser-x64.node") || c.includes("./artifacts/")) console.log("REF:",p);
    }
  }
};
walk2("/home/web/app/node_modules/.bolo");
console.log(vfs.hot.readFileSync("/home/web/app/node_modules/.bolo/@parcel/source-map@2.1.1/node_modules/@parcel/source-map/parcel_sourcemap_node/index.js","utf8"));
