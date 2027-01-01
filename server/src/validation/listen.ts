import { Directive } from '../parser/ast';

export interface ListenSocket {
  /** Same key, same socket: `80`, `*:80` and `0.0.0.0:80` are one. */
  readonly key: string;
  /** Has a parameter of the socket itself, which nginx takes from a single `listen`. */
  readonly socketOptions: boolean;
  readonly defaultServer: boolean;
}

const SOCKET_OPTION = /^(?:bind|deferred|reuseport|multipath|(?:setfib|fastopen|backlog|rcvbuf|sndbuf|accept_filter|ipv6only|so_keepalive)=.*)$/;

/** The socket a `listen` opens, or undefined for port ranges and addresses nginx would reject. */
export function parseListen(directive: Directive): ListenSocket | undefined {
  const [address, ...parameters] = directive.args.map((arg) => arg.value);
  const socket = address === undefined ? undefined : normalizeAddress(address);
  if (!socket) return undefined;
  const datagram = parameters.includes('udp') || parameters.includes('quic');
  return {
    key: datagram ? `udp ${socket}` : socket,
    socketOptions: parameters.some((parameter) => SOCKET_OPTION.test(parameter)),
    defaultServer: parameters.includes('default_server') || parameters.includes('default'),
  };
}

function normalizeAddress(address: string): string | undefined {
  // The same placeholder gives the same address; what it stands for is unknown.
  if (address.includes('$') || address.startsWith('unix:')) return address;
  const match = /^(?:(\[[^\]]+\]|[^:]+):)?(\d+)$/.exec(address);
  if (match) return `${normalizeHost(match[1] ?? '*')}:${Number(match[2])}`;
  return /^(?:\[[^\]]+\]|[^:-][^:]*)$/.test(address) ? `${normalizeHost(address)}:80` : undefined;
}

function normalizeHost(host: string): string {
  if (host === '0.0.0.0') return '*';
  if (!host.startsWith('[')) return host.toLowerCase();
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return host;
  }
}
