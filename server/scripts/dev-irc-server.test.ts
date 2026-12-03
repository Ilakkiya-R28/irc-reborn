import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client as IrcClient } from 'irc-framework';
import { createDevIrcServer, parseLine, type DevIrcServer } from './dev-irc-server.js';

class RawClient {
  readonly lines: string[] = [];
  private readonly socket: net.Socket;
  private buffer = '';
  private waiters: (() => void)[] = [];

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      const parts = this.buffer.split('\r\n');
      this.buffer = parts.pop() ?? '';
      this.lines.push(...parts);
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  static connect(port: number): Promise<RawClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ port, host: '127.0.0.1' }, () => {
        resolve(new RawClient(socket));
      });
      socket.once('error', reject);
    });
  }

  send(raw: string): void {
    this.socket.write(raw);
  }

  /** Wait until a received line satisfies `predicate`. */
  async waitFor(predicate: (line: string) => boolean, timeoutMs = 2000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.lines.find(predicate);
      if (found !== undefined) return found;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out. Received:\n${this.lines.join('\n')}`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async register(nick: string): Promise<void> {
    this.send(`NICK ${nick}\r\nUSER ${nick} 0 * :Test ${nick}\r\n`);
    await this.waitFor((l) => l.includes(' 004 '));
  }

  close(): void {
    this.socket.destroy();
  }
}

let server: DevIrcServer;
let clients: RawClient[] = [];

async function connect(nick?: string): Promise<RawClient> {
  const client = await RawClient.connect(server.port);
  clients.push(client);
  if (nick !== undefined) await client.register(nick);
  return client;
}

beforeEach(async () => {
  server = await createDevIrcServer({ port: 0 });
  clients = [];
});

afterEach(async () => {
  for (const client of clients) client.close();
  await server.close();
});

describe('parseLine', () => {
  it('parses prefix, params and trailing', () => {
    expect(parseLine(':n!u@h PRIVMSG #c :hello world')).toEqual({
      command: 'PRIVMSG',
      params: ['#c', 'hello world'],
    });
    expect(parseLine('@time=x :n PING :tok')).toEqual({ command: 'PING', params: ['tok'] });
    expect(parseLine('cap ls 302')).toEqual({ command: 'CAP', params: ['ls', '302'] });
  });
});

describe('dev IRC server', () => {
  it('delivers a channel PRIVMSG from one client to the other', async () => {
    const alice = await connect('alice');
    const bob = await connect('bob');
    alice.send('JOIN #general\r\n');
    bob.send('JOIN #general\r\n');
    await bob.waitFor((l) => l.includes(' 366 '));
    await alice.waitFor((l) => l.includes('JOIN #general') && l.startsWith(':bob!'));

    alice.send('PRIVMSG #general :hello bob\r\n');
    const received = await bob.waitFor((l) => l.includes('PRIVMSG #general'));
    expect(received).toMatch(/^:alice!alice@\S+ PRIVMSG #general :hello bob$/);
    // The sender does not get its own message echoed back.
    await new Promise((r) => setTimeout(r, 50));
    expect(alice.lines.some((l) => l.includes('PRIVMSG #general'))).toBe(false);
  });

  it('delivers a private PRIVMSG to a nick', async () => {
    const alice = await connect('alice');
    const bob = await connect('bob');
    alice.send('PRIVMSG bob :psst\r\n');
    await bob.waitFor((l) => /^:alice!\S+ PRIVMSG bob :psst$/.test(l));
    alice.send('PRIVMSG nobody :hi\r\n');
    await alice.waitFor((l) => l.includes(' 401 alice nobody '));
  });

  it('sends welcome numerics 001-004 and answers CAP with no capabilities', async () => {
    const c = await connect();
    c.send('CAP LS 302\r\nNICK carol\r\nUSER carol 0 * :Carol\r\nCAP REQ :multi-prefix\r\n');
    await c.waitFor((l) => l.includes('CAP * LS :'));
    await c.waitFor((l) => l.includes('CAP carol NAK :multi-prefix'));
    // Registration must wait for CAP END.
    await new Promise((r) => setTimeout(r, 50));
    expect(c.lines.some((l) => l.includes(' 001 '))).toBe(false);
    c.send('CAP END\r\n');
    for (const code of ['001', '002', '003', '004']) {
      await c.waitFor((l) => l.includes(` ${code} carol `));
    }
  });

  it('rejects duplicate nicks with 433 (case-insensitive)', async () => {
    await connect('alice');
    const other = await connect();
    other.send('NICK ALICE\r\n');
    await other.waitFor((l) => l.includes(' 433 * ALICE '));
    other.send('NICK alice2\r\nUSER a 0 * :A\r\n');
    await other.waitFor((l) => l.includes(' 001 alice2 '));
  });

  it('reassembles commands split across TCP chunks', async () => {
    const alice = await connect('alice');
    const bob = await connect('bob');
    bob.send('JOIN #general\r\n');
    await bob.waitFor((l) => l.includes(' 366 '));
    alice.send('JOIN #gen');
    await new Promise((r) => setTimeout(r, 20));
    alice.send('eral\r\nPRIVMSG #general :split');
    await new Promise((r) => setTimeout(r, 20));
    alice.send(' message\r');
    await new Promise((r) => setTimeout(r, 20));
    alice.send('\n');
    await bob.waitFor((l) => l.endsWith('PRIVMSG #general :split message'));
  });

  it('sends NAMES on join and broadcasts PART and QUIT', async () => {
    const alice = await connect('alice');
    const bob = await connect('bob');
    alice.send('JOIN #general\r\n');
    await alice.waitFor((l) => l.includes(' 353 alice = #general :alice'));
    bob.send('JOIN #general\r\n');
    const names = await bob.waitFor((l) => l.includes(' 353 '));
    expect(names).toMatch(/:(alice bob|bob alice)$/);

    bob.send('PART #general :bye\r\n');
    await alice.waitFor((l) => /^:bob!\S+ PART #general :bye$/.test(l));
    bob.send('JOIN #general\r\n');
    await alice.waitFor((l) => l.startsWith(':bob!') && l.includes('JOIN #general'));
    bob.send('QUIT :gone\r\n');
    await alice.waitFor((l) => /^:bob!\S+ QUIT :gone$/.test(l));
  });

  it('handles TOPIC and nick changes', async () => {
    const alice = await connect('alice');
    const bob = await connect('bob');
    alice.send('JOIN #general\r\n');
    bob.send('JOIN #general\r\n');
    await bob.waitFor((l) => l.includes(' 366 '));
    alice.send('TOPIC #general :new topic\r\n');
    await bob.waitFor((l) => l.endsWith('TOPIC #general :new topic'));
    bob.send('TOPIC #general\r\n');
    await bob.waitFor((l) => l.includes(' 332 bob #general :new topic'));

    alice.send('NICK alicia\r\n');
    await bob.waitFor((l) => /^:alice!\S+ NICK :alicia$/.test(l));
    await alice.waitFor((l) => /^:alice!\S+ NICK :alicia$/.test(l));
    bob.send('PRIVMSG alicia :renamed\r\n');
    await alice.waitFor((l) => l.endsWith('PRIVMSG alicia :renamed'));
  });

  it('answers PING with PONG', async () => {
    const c = await connect('alice');
    c.send('PING :token123\r\n');
    await c.waitFor((l) => l.includes('PONG') && l.endsWith(':token123'));
  });
});

describe('irc-framework compatibility', () => {
  it('connects, joins #general and receives a message', async () => {
    const bot = new IrcClient();
    const alice = await connect('alice');
    const received = new Promise<{ nick: string; target: string; message: string }>((resolve) => {
      bot.on('privmsg', (event) => {
        resolve({ nick: event.nick, target: event.target, message: event.message });
      });
    });
    const joined = new Promise<string[]>((resolve) => {
      bot.on('userlist', (event) => {
        resolve(event.users.map((u) => u.nick));
      });
    });
    bot.on('registered', () => {
      bot.join('#general');
    });
    bot.connect({ host: '127.0.0.1', port: server.port, nick: 'ircbot', auto_reconnect: false });

    try {
      const users = await joined;
      expect(users).toContain('ircbot');
      alice.send('JOIN #general\r\n');
      await alice.waitFor((l) => l.includes(' 366 '));
      alice.send('PRIVMSG #general :hello from alice\r\n');
      await expect(received).resolves.toEqual({
        nick: 'alice',
        target: '#general',
        message: 'hello from alice',
      });
    } finally {
      bot.quit();
    }
  });
});
