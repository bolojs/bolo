import fs from 'node:fs';
import { transform } from 'sucrase';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
const out = transform('const x: number = 1; export default x;', { transforms: ['typescript'] });
fs.writeFileSync(markerDir + '/0000-sucrase', out.code.slice(0, 40));
fs.writeFileSync(markerDir + '/0001-SUCRASE_PASS', 'done');
