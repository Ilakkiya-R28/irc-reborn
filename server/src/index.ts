import { registerApi } from './api/routes.js';
import { loadGatewayConfig, loadIrcConfig, loadStoreConfig } from './config.js';
import { createGateway } from './gateway/gateway.js';
import { IrcConnection } from './irc/connection.js';
import { MessageStore } from './store/message-store.js';
import { persistMessages } from './store/persist.js';

const irc = loadIrcConfig(process.env);
const gateway = loadGatewayConfig(process.env);
const storeConfig = loadStoreConfig(process.env);
if (!irc.ok || !gateway.ok || !storeConfig.ok) {
  const errors = [
    ...(irc.ok ? [] : irc.error),
    ...(gateway.ok ? [] : gateway.error),
    ...(storeConfig.ok ? [] : storeConfig.error),
  ];
  for (const message of errors) console.error(`Config error: ${message}`);
  process.exit(1);
}

const store = MessageStore.open(storeConfig.value.dbPath);
const connection = new IrcConnection({ config: irc.value });
persistMessages(connection, store);

const server = createGateway({
  backend: connection,
  allowedOrigins: gateway.value.allowedOrigins,
});
registerApi(server.app, store, { allowedOrigins: gateway.value.allowedOrigins });

const port = await server.listen(gateway.value.port, gateway.value.host);
console.log(
  `Gateway listening on ${gateway.value.host}:${String(port)} (WebSocket /ws, REST /api)`,
);
console.log(`Database: ${storeConfig.value.dbPath}`);
connection.start();

const shutdown = (): void => {
  connection.stop();
  void server.close().then(() => {
    store.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
