/** The reply of a server to a command, in RESP; `undefined` for the usual one of `LostServer`. */
export type Answer = (args: readonly string[]) => string | undefined;

const bulk = (text: string): string => `$${String(text.length)}\r\n${text}\r\n`;

const list = (items: readonly string[]): string => `*${String(items.length)}\r\n${items.join('')}`;

/**
 * The replies of a Redis Sentinel for `LostServer`: it names `primary` (`host:port`) for every name,
 * tells the other sentinels `others`, and has no keys.
 */
export function sentinelAnswer(primary: string, others: readonly string[] = []): Answer {
  return (args) => {
    const [command = '', sub] = args.map((a) => a.toLowerCase());
    if (command === 'info') {
      return bulk(sub === 'cluster' ? '' : '# Server\r\nredis_mode:sentinel\r\n');
    }
    if (command === 'sentinel' && sub === 'sentinels') {
      return list(
        others.map((o) => {
          const [ip = '', port = ''] = o.split(':');
          return list(['ip', ip, 'port', port, 'flags', 'sentinel'].map(bulk));
        }),
      );
    }
    if (command === 'sentinel') {
      return list(primary.split(':').map(bulk));
    }
    return command === 'get' ? `-ERR unknown command 'get'\r\n` : undefined;
  };
}
