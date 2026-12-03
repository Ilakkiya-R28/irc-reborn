/**
 * Send a short, realistic conversation to #general on the dev IRC server, for checking
 * persistence, thread grouping and the catch-up digest by hand.
 *
 * Connects as a second nick (default `alice`, override with SMOKE_NICK), joins #general and
 * sends 12 messages across three topics. They include a nick-addressed reply (`bob: ...`),
 * `@mentions`, questions, and a decision ("we agreed to ship on Friday"). If the nick is
 * taken, it tries `alice2`, `alice3` and so on.
 *
 * Steps, each reported on failure: connect, register (wait for 001), join (wait for our own
 * JOIN echo), send (one message every 150 ms), quit.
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
/** Per step, so a slow step is reported as that step. */
const STEP_TIMEOUT_MS = 10_000;
const MAX_NICK_ATTEMPTS = 9;
const NICK_MAX_LENGTH = 30;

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

type Step = 'connect' | 'register' | 'join' | 'send' | 'quit';

const config = loadIrcConfig(process.env);
if (!config.ok) {
  for (const message of config.error) console.error(`Config error: ${message}`);
  process.exit(1);
}
const { host, port } = config.value;
// Say where the address came from: a leftover IRC_PORT in the shell is a common surprise.
const source = [
  process.env.IRC_HOST?.trim() ? `IRC_HOST=${process.env.IRC_HOST.trim()}` : 'default host',
  process.env.IRC_PORT?.trim() ? `IRC_PORT=${process.env.IRC_PORT.trim()}` : 'default port',
].join(', ');

const requestedNick = process.env.SMOKE_NICK?.trim();
const baseNick = requestedNick === undefined || requestedNick === '' ? 'alice' : requestedNick;
if (!isValidNick(baseNick)) {
  console.error(`SMOKE_NICK is not a valid nick: ${baseNick}`);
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

/** `alice`, then `alice2`, `alice3`, ... kept within the nick length limit. */
function nickFor(attempt: number): string {
  if (attempt === 1) return baseNick;
  const suffix = String(attempt);
  return `${baseNick.slice(0, NICK_MAX_LENGTH - suffix.length)}${suffix}`;
}

const client = new Client();
let step: Step = 'connect';
let nick = nickFor(1);
let nickAttempt = 1;
let sent = 0;
let finished = false;
let lastSocketError: string | undefined;
let lastServerError: string | undefined;
let stepTimer: NodeJS.Timeout | undefined;

const log = (message: string): void => {
  console.log(`[${step}] ${message}`);
};

/** Move to the next step and restart its timeout. */
function enter(next: Step): void {
  step = next;
  clearTimeout(stepTimer);
  stepTimer = setTimeout(() => {
    const hint: Record<Step, string> = {
      connect: `Nothing answered at ${host}:${String(port)} (${source}). Is the dev IRC server running there? Start it with \`npm run irc:up\`.`,
      register: 'Connected, but the server never sent the 001 welcome.',
      join: `Registered as ${nick}, but the server never echoed our JOIN for ${CHANNEL}.`,
      send: `Stalled after ${String(sent)} of ${String(lines.length)} messages.`,
      quit: 'The server did not close the connection after QUIT.',
    };
    fail(`timed out after ${String(STEP_TIMEOUT_MS / 1000)} s. ${hint[step]}`);
  }, STEP_TIMEOUT_MS);
}

function exit(code: number): void {
  if (finished) return;
  finished = true;
  clearTimeout(stepTimer);
  // Give the QUIT a moment to flush before exiting.
  setTimeout(() => process.exit(code), 200);
}

function fail(reason: string): void {
  if (finished) return;
  console.error(`FAILED at step "${step}": ${reason}`);
  try {
    client.quit('smoke test failed');
  } catch {
    // Not connected.
  }
  exit(1);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function sendAll(): Promise<void> {
  enter('send');
  for (const line of lines) {
    if (finished || step !== 'send') return;
    client.raw(line);
    sent++;
    log(`-> ${line}`);
    enter('send'); // Restart the step timeout after each message.
    await sleep(SEND_INTERVAL_MS);
  }
  if (finished) return;
  enter('quit');
  console.log(`Sent ${String(sent)} messages as ${nick} in 3 topics, backdated over 43 minutes.`);
  client.quit('done');
}

client.on('socket connected', () => {
  log(`connected to ${host}:${String(port)} (${source})`);
  enter('register');
});

client.on('nick in use', () => {
  if (step !== 'register') {
    fail(`nick ${nick} was rejected as in use after registration.`);
    return;
  }
  if (nickAttempt >= MAX_NICK_ATTEMPTS) {
    fail(`nicks ${baseNick} to ${nick} are all in use. Set SMOKE_NICK to another nick.`);
    return;
  }
  nickAttempt++;
  const taken = nick;
  nick = nickFor(nickAttempt);
  log(`nick ${taken} is in use, trying ${nick}`);
  client.changeNick(nick);
});

client.on('nick invalid', (event) => {
  fail(`the server rejected nick ${event.nick}: ${event.reason}`);
});

client.on('registered', (event) => {
  nick = event.nick;
  log(`received 001 welcome as ${nick}, joining ${CHANNEL}`);
  enter('join');
  client.join(CHANNEL);
});

client.on('join', (event) => {
  if (
    step !== 'join' ||
    event.nick.toLowerCase() !== nick.toLowerCase() ||
    event.channel.toLowerCase() !== CHANNEL
  ) {
    return;
  }
  log(
    `server echoed our JOIN for ${CHANNEL}, sending ${String(lines.length)} messages ${String(SEND_INTERVAL_MS)} ms apart`,
  );
  void sendAll();
});

client.on('irc error', (event) => {
  // ERROR (event.error 'irc') comes right before the server closes the link.
  const detail = `${event.error}${event.reason === undefined ? '' : `: ${event.reason}`}`;
  lastServerError = detail;
  if (event.error !== 'irc') log(`server error reply: ${detail}`);
});

client.on('socket close', (error) => {
  if (error instanceof Error) lastSocketError = error.message;
});

client.on('close', () => {
  if (step === 'quit') {
    log('server closed the connection after QUIT');
    exit(0);
    return;
  }
  const why =
    lastServerError !== undefined
      ? `the server closed the connection (${lastServerError}).`
      : lastSocketError !== undefined
        ? `${lastSocketError}.`
        : 'the server closed the connection without an ERROR line.';
  const where =
    step === 'connect'
      ? ` Could not connect to ${host}:${String(port)} (${source}). Is the dev IRC server running there? Start it with \`npm run irc:up\`, or fix IRC_HOST/IRC_PORT.`
      : step === 'send'
        ? ` ${String(sent)} of ${String(lines.length)} messages were sent.`
        : '';
  fail(`${why}${where}`);
});

enter('connect');
log(`connecting to ${host}:${String(port)} as ${nick} (${source})`);
client.connect({
  host,
  port,
  nick,
  username: baseNick,
  gecos: 'irc-reborn test messages',
  auto_reconnect: false,
});
