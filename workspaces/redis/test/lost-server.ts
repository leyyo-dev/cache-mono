import { createServer, type Server, type Socket } from 'node:net';

/**
 * A Redis server on 127.0.0.1 that answers the few commands a connection sends (`PING`, `INFO`,
 * `GET` as a miss, everything else `+OK`) until `lose()`: the sockets open by then stay open and
 * get no answer any more, like a server lost without a reset (a socket left half-open). Sockets
 * opened later are answered again. `silent: true` answers no socket at all.
 */
export class LostServer {
  private readonly _server: Server;
  private readonly _lost = new Set<Socket>();
  private readonly _sockets = new Set<Socket>();
  private _isSilent: boolean;

  private constructor(isSilent: boolean) {
    this._isSilent = isSilent;
    this._server = createServer((socket) => {
      this._serve(socket);
    });
  }

  /** Starts a server on `port`, a free port without it. */
  static async start(options: { silent?: boolean; port?: number } = {}): Promise<LostServer> {
    const server = new LostServer(options.silent === true);
    await new Promise<void>((resolve) =>
      server._server.listen(options.port ?? 0, '127.0.0.1', resolve),
    );
    return server;
  }

  /** The port of the server. */
  get port(): number {
    const address = this._server.address();
    return typeof address === 'object' && address !== null ? address.port : 0;
  }

  /** The URL of the server. */
  get url(): string {
    return `redis://127.0.0.1:${String(this.port)}`;
  }

  /** How many sockets were opened. */
  get connections(): number {
    return this._sockets.size;
  }

  /** How many sockets are still connected. */
  get activeConnections(): number {
    return [...this._sockets].filter((socket) => !socket.destroyed).length;
  }

  /** The sockets open now get no answer any more. */
  lose(): void {
    for (const socket of this._sockets) {
      this._lost.add(socket);
    }
  }

  /** Freezes the whole server: no socket gets an answer, also a new one, until `thaw()`. */
  freeze(): void {
    this.lose();
    this._isSilent = true;
  }

  /** Answers the sockets opened from now on again. */
  thaw(): void {
    this.lose();
    this._isSilent = false;
  }

  /** Stops the server and drops its sockets. */
  async stop(): Promise<void> {
    this._isSilent = true;
    const closed = new Promise<void>((resolve) =>
      this._server.close(() => {
        resolve();
      }),
    );
    for (const socket of this._sockets) {
      socket.destroy();
    }
    await closed;
  }

  private _serve(socket: Socket): void {
    this._sockets.add(socket);
    if (!this._server.listening) {
      socket.destroy();
      return;
    }
    socket.on('error', () => undefined);
    let pending = '';
    socket.on('data', (data) => {
      if (this._isSilent || this._lost.has(socket)) {
        return;
      }
      pending += data.toString('latin1');
      for (;;) {
        const parsed = this._parse(pending);
        if (parsed === undefined) {
          return;
        }
        pending = pending.slice(parsed.length);
        socket.write(this._answer(parsed.args));
      }
    });
  }

  /** One command of RESP (an array of bulk strings) at the start of `text`. */
  private _parse(text: string): { args: string[]; length: number } | undefined {
    if (!text.startsWith('*')) {
      return undefined;
    }
    let at = text.indexOf('\r\n');
    if (at < 0) {
      return undefined;
    }
    const count = Number(text.slice(1, at));
    at += 2;
    const args: string[] = [];
    for (let index = 0; index < count; index++) {
      const end = text.indexOf('\r\n', at);
      if (end < 0) {
        return undefined;
      }
      const size = Number(text.slice(at + 1, end));
      const start = end + 2;
      if (text.length < start + size + 2) {
        return undefined;
      }
      args.push(text.slice(start, start + size));
      at = start + size + 2;
    }
    return { args, length: at };
  }

  private _answer(args: readonly string[]): string {
    const command = (args[0] ?? '').toUpperCase();
    if (command === 'PING') {
      return '+PONG\r\n';
    }
    if (command === 'INFO') {
      const info = 'cluster_enabled:0\r\n';
      return `$${String(info.length)}\r\n${info}\r\n`;
    }
    if (command === 'HELLO') {
      // RESP3 when asked for it (node-redis), an error otherwise (ioredis falls back to RESP2).
      return args[1] === '3' ? '%1\r\n+server\r\n+redis\r\n' : "-ERR unknown command 'HELLO'\r\n";
    }
    if (command === 'GET') {
      return '$-1\r\n';
    }
    return '+OK\r\n';
  }
}
