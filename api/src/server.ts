import { createApp } from './app.js';
import { config } from './config.js';
import { closePools } from './db.js';
import { recoverJobs, whenIdle } from './jobs.js';
import { migrate } from './migrate.js';

async function main() {
  await migrate();
  const app = createApp();
  const server = app.listen(config.PORT, () => console.log(`[api] listening on :${config.PORT}`));
  await recoverJobs();

  const shutdown = async () => {
    console.log('[api] shutting down');
    server.close();
    await whenIdle(20_000).catch(() => {});
    await closePools();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
