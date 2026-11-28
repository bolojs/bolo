import { VfsBus } from "@bolojs/fs";
const { rolldown } = await import("@rolldown/browser");
const vfs=new VfsBus(); const cwd="/home/web/app";
vfs.hot.mkdirSync(`${cwd}/probe`,{recursive:true});
vfs.hot.writeFileSync(`${cwd}/package.json`,JSON.stringify({name:"p",version:"1.0.0"}));
vfs.hot.writeFileSync(`${cwd}/probe/dep.js", `x`, "utf8");
