import fs from 'node:fs';
import semver from 'semver';
const markerDir = '/home/harness/vite-markers';
fs.mkdirSync(markerDir, { recursive: true });
const results = [semver.lt('1.0.0', '2.0.0'), semver.satisfies('1.2.3', '^1.0.0'), semver.valid('1.0.0')];
fs.writeFileSync(markerDir + '/0000-semver', JSON.stringify(results));
fs.writeFileSync(markerDir + '/0001-SEMVER_PASS', 'done');
