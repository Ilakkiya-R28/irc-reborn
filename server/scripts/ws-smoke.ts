/**
 * Manual smoke test for the WebSocket gateway.
 * Prints every event, sends one test message to #general once the server reports
 * an IRC connection, and exits after 10 seconds.
 *
 * Needs `npm run irc:up` and `npm run dev -w server` running. Run with `npm run smoke:ws`.
 */
import { WebSocket } from 'ws';
import type { ClientCommand, ServerEvent } from '@irc-reborn/shared';

const URL = process.env.WS_URL ?? 'ws://127.0.0.1:3000/ws';
const RUN_MS = 10_000;

const socket = new WebSocket(URL);
let sent = false;

const timer = setTimeout(() => {
  console.log(`Done after ${String(RUN_MS / 1000)}s.`);
  socket.close();
  process.exit(0);
}, RUN_MS);

function sendTestMessage(): void {
  if (sent) return;
  sent = true;
  const command: ClientCommand = {
    type: 'send_message',
    channel: '#general',
    text: `ws-smoke test message at ${new Date().toISOString()}`,
  };
  console.log('-> sending', JSON.stringify(command));
  socket.send(JSON.stringify(command));
}

socket.on('open', () => {
  console.log(`Connected to ${URL}`);
});

socket.on('message', (data) => {
  const text = Buffer.isBuffer(data)
    ? data.toString('utf8')
    : Buffer.concat(data as Buffer[]).toString('utf8');
  console.log('<-', text);
  try {
    const event = JSON.parse(text) as ServerEvent;
    // The server needs a moment after registering to join #general, so wait briefly.
    if (event.type === 'connection' && event.state === 'connected') {
      setTimeout(sendTestMessage, 1000);
    }
  } catch {
    // Already printed raw above.
  }
});

socket.on('error', (error) => {
  console.error(`WebSocket error: ${error.message}. Is the server running on ${URL}?`);
  clearTimeout(timer);
  process.exit(1);
});

socket.on('close', () => {
  console.log('Connection closed.');
});
