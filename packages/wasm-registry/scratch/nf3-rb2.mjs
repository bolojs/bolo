import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["@rolldown/browser"]);
const nm=`${cwd}/node_modules/.bolo`;
for (const d of vfs.hot.readdirSync(`${nm}/@rolldown`)) console.log(d);
const base=`${nm}/@rolldown`;
for (const d of vfs.hot.readdirSync(base)) {
  const inner = `${base}/${d}/node_modules/@rolldown`;
  try { console.log(d, "->", vfs.hot.readdirSync(inner).join(",")); } catch {}
}
