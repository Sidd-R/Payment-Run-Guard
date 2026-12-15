/** API server entry: boot TrueForge wiring, then serve REST + SSE (and the built web app). */
import { createApp } from './app.ts';
import { boot } from './boot.ts';
import { config } from './config.ts';

const { store, runner, tf, wiring } = await boot('prg.sqlite');

// Runs that were live when the server stopped cannot be resumed from here.
for (const r of store.listRuns().filter((x) => ['running', 'waiting_approval', 'waiting_input'].includes(x.status))) {
  for (const a of store.approvals(r.id).filter((x) => x.status === 'pending')) store.decideApproval(a.id, 'rejected');
  store.updateRun(r.id, { status: 'failed', error: 'The server restarted while this run was in progress.', finished_at: new Date().toISOString() });
}

const app = createApp({ store, runner, tf, cfg: config, mcpUrl: wiring.mcp.urlFor('ap-mcp'), release: wiring.release });
app.listen(config.apiPort, '127.0.0.1', (err?: Error) => {
  if (err) {
    console.error(`Cannot listen on 127.0.0.1:${config.apiPort}: ${err.message}. Set PRG_API_PORT in .env to a free port.`);
    process.exit(1);
  }
  console.log(`Payment Run Guard API on http://127.0.0.1:${config.apiPort}`);
});
