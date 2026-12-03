import fs from 'node:fs';
import * as yup from 'yup';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
const schema = yup.object({ name: yup.string().required(), age: yup.number().min(0) });
const ok = await schema.validate({ name: 'a', age: 3 });
fs.writeFileSync(markerDir + '/0000-yup', JSON.stringify(ok.name));
fs.writeFileSync(markerDir + '/0001-YUP_PASS', 'done');
