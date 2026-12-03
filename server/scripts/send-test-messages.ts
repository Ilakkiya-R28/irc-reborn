/**
 * Send a short, realistic conversation to #general on the dev IRC server, for checking
 * persistence, thread grouping and the catch-up digest by hand.
 *
 * Connects as a second nick (default `alice`, override with SMOKE_NICK), joins #general and
 * sends 12 messages across three topics. They include a nick-addressed reply (`bob: ...`),
 * `@mentions`, questions, and a decision ("we agreed to ship on Friday").
 *
 * Each message carries a backdated `time` tag, with more than 10 minutes between topics,
 * so each topic becomes its own thread. The dev IRC server relays that tag (dev only) and
 * the gateway uses it as the message timestamp.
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

/** Minutes after the first message, and the text. Topics are 16 and 17 minutes apart. */
const SCRIPT: readonly (readonly [number, string])[] = [
  // Topic 1: a failed deploy.
  [0, 'morning all, the staging deploy failed again overnight'],
  [1, 'bob: did your migration change touch the users table?'],
  [2, 'looks like the migration timed out after 30 seconds'],
  [3, 'can someone with prod access check for a lock on that table? @carol maybe?'],
  [4, "I'll bump the timeout and rerun the deploy"],
  // Topic 2: the release.
  [20, 'release check: is everything for v2.3 merged?'],
  [21, 'the changelog still needs the API notes'],
  [22, 'ok, we agreed to ship on Friday'],
  [23, '@bob can you tag the release once CI is green?'],
  // Topic 3: team lunch.
  [40, 'unrelated: team lunch next week, any preferences?'],
  [41, 'the ramen place on Market St got good reviews'],
  [42, "I'll send a calendar invite for Wednesday"],
];

const config = loadIrcConfig(process.env);
if (!config.ok) {
  for (const message of config.error) console.error(`Config error: ${message}`);
  process.exit(1);
}
const requestedNick = process.env.SMOKE_NICK?.trim();
const nick = requestedNick === undefined || requestedNick === '' ? 'alice' : requestedNick;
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
            `Sent ${String(lines.length)} messages in 3 topics, backdated over 43 minutes.`,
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
