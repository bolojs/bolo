import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["rolldown"]);
const b=`${cwd}/node_modules/.bolo/rolldown@1.3.2/node_modules/rolldown/dist`;
const shared=`${b}/shared`;
for (const f of vfs.hot.readdirSync(shared)) {
  const c=vfs.hot.readFileSync(`${shared}/${f}`,"utf8");
  if (c.includes("Cannot find native binding")) console.log("HIT:", f, c.length);
}
