import fs from 'node:fs/promises';
import path from 'node:path';

const srcAssets = path.resolve('.cloudflare/output/v1/workers/default/assets');
const srcServer = path.resolve('server/index.mjs');
const dstRoot = path.resolve('treadmill_coach');
const dstPublic = path.join(dstRoot, 'public');
const dstServerDir = path.join(dstRoot, 'server');

await fs.rm(dstPublic, { recursive: true, force: true });
await fs.mkdir(dstPublic, { recursive: true });
await fs.mkdir(dstServerDir, { recursive: true });

await fs.cp(srcAssets, dstPublic, { recursive: true });
await fs.copyFile(srcServer, path.join(dstServerDir, 'index.mjs'));

console.log('Synced built assets and server/index.mjs into treadmill_coach/');
