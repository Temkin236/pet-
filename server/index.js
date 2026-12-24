import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const { app, store } = await createApp(config);
const server = app.listen(config.port, (e) => {
  if (e) throw e;
  console.log(`Streakling is awake at ${config.origin}`);
  if (!config.production && config.ownIdp) console.log(`Admin sign-in: ${config.adminUser} / ${config.adminPassword}`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.closeAllConnections();
    server.close(async () => {
      await store.close();
      process.exit(0);
    });
  });
}
