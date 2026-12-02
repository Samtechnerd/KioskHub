import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { BRAND } from '../shared/brand.js';

const cfg = loadConfig();
const { app, close } = await buildApp(cfg);

await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`${BRAND.name} listening on ${cfg.host}:${cfg.port}, public URL ${cfg.publicUrl}`);

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    app.log.info(`${sig} received, shutting down`);
    close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  });
}
