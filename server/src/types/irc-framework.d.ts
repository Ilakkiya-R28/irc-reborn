// irc-framework ships no type definitions. This declares only the surface the project uses;
// extend it as needed.
declare module 'irc-framework' {
  export interface ConnectOptions {
    host: string;
    port: number;
    nick: string;
    username?: string;
    gecos?: string;
    tls?: boolean;
    auto_reconnect?: boolean;
  }

  export interface MessageEvent {
    nick: string;
    ident: string;
    hostname: string;
    target: string;
    message: string;
    type: string;
    time?: string | undefined;
  }

  export interface JoinEvent {
    nick: string;
    channel: string;
  }

  export interface RegisteredEvent {
    nick: string;
  }

  export interface UserListEvent {
    channel: string;
    users: { nick: string }[];
  }

  export interface EventMap {
    registered: (event: RegisteredEvent) => void;
    join: (event: JoinEvent) => void;
    userlist: (event: UserListEvent) => void;
    privmsg: (event: MessageEvent) => void;
    close: () => void;
    'nick in use': (event: { nick: string; reason: string }) => void;
    raw: (event: { line: string; from_server: boolean }) => void;
    'socket error': (error: Error) => void;
  }

  export class Client {
    constructor(options?: Partial<ConnectOptions>);
    connect(options?: Partial<ConnectOptions>): void;
    /** Send one raw line. A single string argument is written unchanged. */
    raw(line: string): void;
    join(channel: string, key?: string): void;
    say(target: string, message: string): void;
    quit(message?: string): void;
    on<E extends keyof EventMap>(event: E, listener: EventMap[E]): this;
  }
}
