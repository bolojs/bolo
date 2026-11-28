import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["vite"]);
const walk=(dir,depth=0)=>{
  let ents; try { ents=vfs.hot.readdirSync(dir,{withFileTypes:true}); } catch { return; }
  for (const e of ents) { const p=dir+"/"+e.name;
    if (e.isDirectory()) { if(depth<8) walk(p,depth+1); }
    else if (e.name.endsWith(".js") || e.name.endsWith(".mjs") || e.name.endsWith(".cjs")) {
      let c; try { c=vfs.hot.readFileSync(p,"utf8"); } catch { continue; }
      if (c.includes("Cannot find native binding")) console.log("THROW:",p);
    }
  }
};
walk("/home/web/app/node_modules/.bolo");
console.log(vfs.hot.readFileSync("/home/web/app/node_modules/.bolo/rolldown@1.2.19/node_modules/rolldown/dist/shared/binding-DXnWtC_4.mjs","utf8").slice(0,3000));
const c=vfs.hot.readFileSync("/home/web/app/node_modules/.bolo/rolldown@1.2.19/node_modules/rolldown/dist/shared/binding-DXnWtC_4.mjs","utf8");
const i=c.indexOf("Cannot find native binding");
console.log(c.slice(i-2500,i+500));
const walk3=(dir,depth=0)=>{
  let ents; try { ents=vfs.hot.readdirSync(dir,{withFileTypes:true}); } catch { return; }
  for (const e of ents) { const p=dir+"/"+e.name;
    if (e.isDirectory()) { if(depth<8) walk3(p,depth+1); }
    else if (p.includes("binding-wasm32-wasi")) console.log("WASI:",p);
  }
};
walk3("/home/web/app/node_modules/.bolo");
console.log(vfs.hot.readFileSync("/home/web/app/node_modules/.bolo/@rolldown/binding-wasm32-wasi@1.2.19/node_modules/@rolldown/binding-wasm32-wasi/package.json","utf8"));

const pj=JSON.parse(vfs.hot.readFileSync("/home/web/app/node_modules/.bolo/@rolldown/binding-wasm32-wasi@1.2.19/node_modules/@rolldown/binding-wasm32-wasi/package.json","utf8"));
console.log("main:",pj.main,"browser:",pj.browser,"exports:",JSON.stringify(pj.exports),"type:",pj.type);
