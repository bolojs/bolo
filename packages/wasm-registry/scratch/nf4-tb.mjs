import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["winston"]);
const base="/home/web/app/node_modules/.bolo/triple-beam@1.4.1/node_modules/triple-beam";
const dump=(dir,depth=0)=>{
  for (const e of vfs.hot.readdirSync(dir,{withFileTypes:true})) {
    const p = dir+"/"+e.name;
    if (e.isDirectory()) { console.log("DIR ",p); if(depth<2) dump(p,depth+1); }
    else console.log("FILE",p);
  }
};
dump(base);
console.log("--- index.js ---");
console.log(vfs.hot.readFileSync(base+"/index.js","utf8"));
console.log("--- pkg ---");
console.log(vfs.hot.readFileSync(base+"/package.json","utf8"));
console.log("--- index tail ---");
console.log(vfs.hot.readFileSync(base+"/index.js","utf8").slice(-800));
