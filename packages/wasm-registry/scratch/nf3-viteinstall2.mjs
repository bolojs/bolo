import { VfsBus } from "@bolojs/fs";
import { PackageManager } from "@bolojs/pm";
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(cwd,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
const pm=new PackageManager({vfs,cwd,stdout:(s)=>process.stdout.write(s),stderr:()=>{}});
await pm.install(["vite"]);
const nm=`${cwd}/node_modules/.bolo`;
console.log("BOLO PKGS:", vfs.hot.readdirSync(nm));
for (const p of vfs.hot.readdirSync(nm)) {
  const base=`${nm}/${p}`;
  try {
    const pj=JSON.parse(vfs.hot.readFileSync(`${base}/package.json`,"utf8"));
    console.log(p, pj.version, JSON.stringify(pj.optionalDependencies||{}), JSON.stringify(pj.dependencies||{}).slice(0,200));
  } catch(e) { console.log(p, "ERR", e.message.slice(0,80)); }
}
