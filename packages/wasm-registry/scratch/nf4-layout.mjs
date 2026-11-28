import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/harness";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:()=>{},stderr:()=>{}});
await pm.install(["vite"]);
console.log("cwd nm:", vfs.hot.readdirSync(cwd+"/node_modules").join(","));
console.log("store:", vfs.hot.readdirSync(cwd+"/node_modules/.bolo").join(","));
try { console.log("lstat vite:", JSON.stringify(vfs.hot.lstatSync(cwd+"/node_modules/vite"))); } catch(e){ console.log("lstat err", e.message); }
console.log("realpath vite:", vfs.hot.realpathSync(cwd+"/node_modules/vite"));
try { console.log("exists @rolldown top:", vfs.hot.existsSync(cwd+"/node_modules/@rolldown")); } catch(e){}
