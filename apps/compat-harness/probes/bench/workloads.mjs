// Shared workload sources for the node-vs-bolo benchmark. Each workload is a
// self-contained program string executed both by native node and inside the
// bolo container; the harness times wall-clock and captures peak memory.
export const WORKLOADS = {
  'compute-fib': `
const fib = (n) => n < 2 ? n : fib(n - 1) + fib(n - 2);
const t0 = Date.now();
const r = fib(28);
console.log('fib28:' + r + ' wall:' + (Date.now() - t0));
console.log('PASS');
`,
  'fs-write-read': `
import fs from 'node:fs';
const t0 = Date.now();
for (let i = 0; i < 200; i++) {
  fs.writeFileSync('/tmp/bench-f' + i + '.txt', 'x'.repeat(4096));
}
let bytes = 0;
for (let i = 0; i < 200; i++) {
  bytes += fs.readFileSync('/tmp/bench-f' + i + '.txt', 'utf8').length;
}
console.log('fs-bytes:' + bytes + ' wall:' + (Date.now() - t0));
console.log('PASS');
`,
  'string-json': `
const t0 = Date.now();
const obj = { items: Array.from({ length: 5000 }, (_, i) => ({ id: i, name: 'item-' + i, tags: ['a', 'b'] })) };
let acc = 0;
for (let i = 0; i < 100; i++) {
  acc += JSON.parse(JSON.stringify(obj)).items.length;
}
console.log('json-acc:' + acc + ' wall:' + (Date.now() - t0));
console.log('PASS');
`,
};
