import fs from 'node:fs';
import { z } from 'zod';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
const schema = z.object({ name: z.string(), age: z.number().int().min(0) });
const ok = schema.parse({ name: 'a', age: 3 });
let err = '';
try { schema.parse({ name: 'b', age: -1 }); } catch (e) { err = e.issues ? 'issues-ok' : 'wrong-error'; }
fs.writeFileSync(markerDir + '/0000-zod', JSON.stringify([ok.name, err]));
fs.writeFileSync(markerDir + '/0001-ZOD_PASS', 'done');
