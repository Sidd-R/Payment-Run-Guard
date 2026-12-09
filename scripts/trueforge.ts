/** npm run trueforge: health-check the configured TrueForge and start it locally if it is down. */
import { join } from 'node:path';
import { ensureTrueForge } from '../packages/trueforge/src/index.ts';
import { config } from '../apps/server/src/config.ts';

const state = await ensureTrueForge(config.trueforgeUrl, { logFile: join(config.dataDir, 'trueforge.log'), log: console.log });
console.log(`TrueForge ${state} at ${config.trueforgeUrl} (UI: ${config.trueforgeUiUrl})`);
