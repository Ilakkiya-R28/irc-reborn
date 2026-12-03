import { loadGatewayConfig, loadIrcConfig } from './config.js';
import { createGateway } from './gateway/gateway.js';
import { IrcConnection } from './irc/connection.js';

const irc = loadIrcConfig(process.env);
const gateway = loadGatewayConfig(process.env);
if (!irc.ok || !gateway.ok) {
  const errors = [...(irc.ok ? [] : irc.error), ...(gateway.ok ? [] : gateway.error)];
  for (const message of errors) console.error(`Config error: ${message}`);
  process.exit(1);
}

const connection = new IrcConnection({ config: irc.value });
const server = createGateway({
  backend: connection,
  allowedOrigins: gateway.value.allowedOrigins,
});

const port = await server.listen(gateway.value.port, gateway.value.host);
console.log(`Gateway listening on ${gateway.value.host}:${String(port)} (WebSocket path /ws)`);
connection.start();

const shutdown = (): void => {
  connection.stop();
  void server.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
