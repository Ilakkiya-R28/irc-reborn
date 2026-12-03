import { registerApi } from './api/routes.js';
import {
  loadGatewayConfig,
  loadIrcConfig,
  loadLlmConfig,
  loadShareConfig,
  loadStoreConfig,
} from './config.js';
import { DigestService } from './digest/service.js';
import { createGateway } from './gateway/gateway.js';
import { IrcConnection } from './irc/connection.js';
import { createLlmClient } from './llm/client.js';
import { MessageStore } from './store/message-store.js';
import { persistMessages } from './store/persist.js';

const irc = loadIrcConfig(process.env);
const gateway = loadGatewayConfig(process.env);
const storeConfig = loadStoreConfig(process.env);
const llmConfig = loadLlmConfig(process.env);
const shareConfig = loadShareConfig(process.env);
if (!irc.ok || !gateway.ok || !storeConfig.ok || !llmConfig.ok || !shareConfig.ok) {
  const errors = [
    ...(irc.ok ? [] : irc.error),
    ...(gateway.ok ? [] : gateway.error),
    ...(storeConfig.ok ? [] : storeConfig.error),
    ...(llmConfig.ok ? [] : llmConfig.error),
    ...(shareConfig.ok ? [] : shareConfig.error),
  ];
  for (const message of errors) console.error(`Config error: ${message}`);
  process.exit(1);
}

const store = MessageStore.open(storeConfig.value.dbPath);
const connection = new IrcConnection({ config: irc.value });
persistMessages(connection, store);

const { apiKey, provider, model, timeoutMs } = llmConfig.value;
const llm =
  apiKey === undefined ? undefined : createLlmClient({ provider, apiKey, model, timeoutMs });
const digest = new DigestService({
  store,
  llm,
  // Caps the whole digest at about two full-length requests; later attempts are aborted.
  deadlineMs: 2 * timeoutMs + 5000,
});

const server = createGateway({
  backend: connection,
  allowedOrigins: gateway.value.allowedOrigins,
});
registerApi(server.app, store, {
  allowedOrigins: gateway.value.allowedOrigins,
  digest,
  share: { config: shareConfig.value },
});

const port = await server.listen(gateway.value.port, gateway.value.host);
console.log(
  `Gateway listening on ${gateway.value.host}:${String(port)} (WebSocket /ws, REST /api)`,
);
console.log(`Database: ${storeConfig.value.dbPath}`);
console.log(
  llm === undefined
    ? 'Digest: offline fallback (LLM_API_KEY is not set)'
    : `Digest: ${provider} model ${model}`,
);
// Report only whether each webhook is set; the URLs are secrets.
const configured = (url: string | undefined): string =>
  url === undefined ? 'not configured' : 'configured';
console.log(
  `Share: Slack ${configured(shareConfig.value.slackWebhookUrl)}, Discord ${configured(shareConfig.value.discordWebhookUrl)} (dry runs always work)`,
);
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
