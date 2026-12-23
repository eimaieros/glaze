// What a page downloads for glaze. Fails above the size the README promises.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const root = new URL('..', import.meta.url).pathname;
const { outputFiles } = await build({ entryPoints: [`${root}src/index.js`], bundle: true, minify: true, format: 'esm', write: false });
const kb = gzipSync(outputFiles[0].contents, { level: 9 }).length / 1024;
const promised = Number(readFileSync(`${root}README.md`, 'utf8').match(/under (\d+) KB gzipped/)?.[1]);
console.log(`${kb.toFixed(1)} KB gzipped, ${promised} promised`);
if (!(kb < promised)) process.exit(1);
