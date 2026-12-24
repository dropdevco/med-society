// The dev server must not be open to the network by default: it can read the project's files,
// .env.local included, and Vite before 8.1.7 let anyone who could reach it run code on the
// computer (GHSA-p4f5-76q4-ffq7). No network, no server started.
//   npx tsx scripts/dev-server-selftest.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveConfig } from 'vite';

for (const messaging of ['', 'on']) {
    process.env.VITE_MESSAGING = messaging;
    const config = await resolveConfig({ logLevel: 'silent' }, 'serve', 'development');
    assert.equal(config.server.host, 'localhost', `npm run dev is open to the network (messaging "${messaging}")`);
    assert.equal(config.preview.host, 'localhost', `npm run preview is open to the network (messaging "${messaging}")`);
    console.log(`ok   dev server and preview answer only on this computer, messaging ${messaging || 'off'}`);
}

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { version?: string }> };
const vites = Object.entries(lock.packages).filter(([path]) => path.endsWith('node_modules/vite'));
assert.ok(vites.length > 0, 'vite is not in package-lock.json');
for (const [path, { version = '' }] of vites) {
    const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
    assert.ok(major > 8 || (major === 8 && (minor > 1 || (minor === 1 && patch >= 7))), `${path} is ${version}; 8.1.7 or newer is needed`);
    console.log(`ok   ${path} ${version} has the fix`);
}
console.log('all passing');
