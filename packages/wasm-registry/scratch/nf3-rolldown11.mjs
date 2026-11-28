import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["rolldown"]);
const b=`${cwd}/node_modules/.bolo/rolldown@1.3.2/node_modules/@rolldown/binding-wasm32-wasi/package.json`;
console.log(vfs.hot.readFileSync(b,"utf8"));
