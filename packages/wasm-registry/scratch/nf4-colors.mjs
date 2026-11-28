import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["winston"]);
const base="/home/web/app/node_modules/.bolo/@colors/colors@1.6.0/node_modules/@colors/colors";
for (const f of ["lib/system/has-flag.js","lib/system/supports-colors.js"]) {
  console.log("=== ",f);
  console.log(vfs.hot.readFileSync(base+"/"+f,"utf8"));
}
console.log("=== supports-colors require lines");
const sc = vfs.hot.readFileSync(base+"/lib/system/supports-colors.js","utf8");
console.log(sc.split("\n").filter(l=>l.includes("require")).join("\n"));
