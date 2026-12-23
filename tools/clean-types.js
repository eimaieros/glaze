// tsc never removes the .d.ts of a file that no longer exists, so start empty.
import { rmSync } from 'node:fs';

rmSync(new URL('../types', import.meta.url), { recursive: true, force: true });
