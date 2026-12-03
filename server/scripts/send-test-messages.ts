/**
 * Send a short scripted conversation to #general on the dev IRC server, for checking
 * persistence and thread grouping by hand.
 *
 * Connects as a second nick (default `bob`, override with SMOKE_NICK), joins #general and
 * sends 10 messages, including a nick-addressed reply (`alice: ...`) and an `@mention`.
 * Each message carries a backdated `time` tag so the conversation has a 15-minute gap
 * between messages 5 and 6. The dev IRC server relays that tag (dev only) and the
 * gateway uses it as the message timestamp, so the gap should split two threads.
 *
 * Needs `npm run irc:up`, plus `npm run dev -w server` if you want the messages stored:
 * only channel members receive them. Run with `npm run smoke:messages -w server`.
 */
import { Client } from 'irc-framework';
import { loadIrcConfig } from '../src/config.js';
import { serializeIrcLine } from '../src/irc/serialize.js';
import { isValidNick } from '../src/irc/validate.js';

const CHANNEL = '#general';
const MINUTE = 60_000;
const SEND_INTERVAL_MS = 150;
const TIMEOUT_MS = 15_000;

/** Minutes after the first message, and the text. Messages 5 and 6 are 15 minutes apart. */
const SCRIPT: readonly (readonly [number, string])[] = [
  [0, 'has anyone looked at the flaky deploy job?'],
  [1, 'alice: you changed the CI config last week, any ideas?'],
  [2, 'I think the cache step is timing out'],
  [3, '@alice could you check the runner logs when you have a minute?'],
  [4, "ok, I'll open an issue for it"],
  [19, 'new topic: lunch plans for friday?'],
  [20, 'thinking of the noodle place on 5th'],
  [21, 'alice: are you in?'],
  [22, "@carol you too, if you're around"],
  [23, "I'll book a table for 4"],
];

const config = loadIrcConfig(process.env);
if (!config.ok) {
  for (const message of config.error) console.error(`Config error: ${message}`);
  process.exit(1);
}
const requestedNick = process.env.SMOKE_NICK?.trim();
const nick = requestedNick === undefined || requestedNick === '' ? 'bob' : requestedNick;
if (!isValidNick(nick)) {
  console.error(`SMOKE_NICK is not a valid nick: ${nick}`);
  process.exit(1);
}

// Backdate so the last message lands about a minute ago.
const lastOffset = SCRIPT.at(-1)?.[0] ?? 0;
const start = Date.now() - (lastOffset + 1) * MINUTE;

const lines: string[] = [];
for (const [offset, text] of SCRIPT) {
  const time = new Date(start + offset * MINUTE).toISOString();
  const line = serializeIrcLine({
    tags: new Map([['time', time]]),
    command: 'PRIVMSG',
    params: [CHANNEL, text],
  });
  if (!line.ok) {
    console.error(`Could not build message "${text}": ${line.error.message}`);
    process.exit(1);
  }
  lines.push(line.value);
}

const client = new Client();
let finished = false;

function finish(code: number, message: string): void {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  (code === 0 ? console.log : console.error)(message);
  try {
    client.quit('done');
  } catch {
    // Not connected.
  }
  // Give the QUIT a moment to flush before exiting.
  setTimeout(() => process.exit(code), 200);
}

const timer = setTimeout(() => {
  finish(
    1,
    `Timed out after ${String(TIMEOUT_MS / 1000)}s. Is the dev IRC server running on ${config.value.host}:${String(config.value.port)}?`,
  );
}, TIMEOUT_MS);

client.on('registered', () => {
  console.log(`Registered as ${nick}, joining ${CHANNEL}`);
  client.join(CHANNEL);
});

client.on('join', (event) => {
  if (event.nick !== nick || event.channel.toLowerCase() !== CHANNEL) return;
  console.log(`Joined ${CHANNEL}, sending ${String(lines.length)} messages`);
  lines.forEach((line, index) => {
    setTimeout(
      () => {
        client.raw(line);
        console.log(`-> ${line}`);
        if (index === lines.length - 1) {
          finish(
            0,
            `Sent ${String(lines.length)} messages. Gap of 15 minutes between messages 5 and 6.`,
          );
        }
      },
      (index + 1) * SEND_INTERVAL_MS,
    );
  });
});

client.on('nick in use', () => {
  finish(1, `Nick ${nick} is already in use. Set SMOKE_NICK to another nick.`);
});

client.on('socket error', (error) => {
  finish(1, `Socket error: ${error.message}`);
});

client.on('close', () => {
  finish(1, 'Connection closed before all messages were sent.');
});

client.connect({
  host: config.value.host,
  port: config.value.port,
  nick,
  username: nick,
  gecos: 'irc-reborn test messages',
  auto_reconnect: false,
});
