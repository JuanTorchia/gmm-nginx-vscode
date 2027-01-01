import { Diagnostic } from 'vscode-languageserver-types';
import { Catalog } from '../../catalog/catalog';
import { DirectiveContext, variantsForContext } from '../../catalog/context';
import uniqueJson from '../../data/unique-directives.json';
import { Directive } from '../../parser/ast';
import { isJinjaTemplate } from '../../parser/parser';
import { parseListen } from '../listen';
import { parseLocation } from '../location';
import { siblingGroups } from '../siblings';
import { Codes, diagnostic, Rule } from './shared';

const UNIQUE = new Map(Object.entries(uniqueJson.directives).map(([family, names]) => [family, new Set<string>(names)]));

/**
 * Names, sockets and settings nginx refuses to read twice. Only siblings are
 * compared: nginx puts them in the same block wherever the file is included.
 * The two branches of a Jinja `{% if %}` look like siblings, so templates are skipped.
 */
export const duplicateRule: Rule = ({ document, catalog, contexts }) => {
  if (document.errors.length > 0 || isJinjaTemplate(document.uri)) return [];
  return [...siblingGroups(document, contexts)].flatMap(({ directives, where }) => [
    ...repeatedDirectives(directives, where, catalog),
    ...repeatedLocations(directives),
    ...repeatedUpstreams(directives),
    ...repeatedListens(directives, where),
  ]);
};

function repeatedDirectives(directives: readonly Directive[], where: DirectiveContext, catalog: Catalog): Diagnostic[] {
  const first = new Map<string, Directive>();
  return directives.flatMap((directive) => {
    if (!isUnique(directive, where, catalog)) return [];
    // nginx keeps both in the same field.
    const key = directive.name === 'alias' ? 'root' : directive.name;
    const earlier = first.get(key);
    if (!earlier) {
      first.set(key, directive);
      return [];
    }
    const message = earlier.name === directive.name
      ? `"${directive.name}" directive is duplicate: this block already has one on line ${lineOf(earlier)}.`
      : `"${directive.name}" directive is duplicate: "${earlier.name}" was specified earlier in this block, on line ${lineOf(earlier)}.`;
    return [diagnostic(directive.nameToken.range, message, Codes.duplicateDirective)];
  });
}

/** True when every form of the directive that fits here may appear once per block. */
function isUnique(directive: Directive, where: DirectiveContext, catalog: Catalog): boolean {
  const variants = variantsForContext(catalog.get(directive.name), where);
  return variants.length > 0 && variants.every((variant) => UNIQUE.get(variant.family)?.has(variant.name));
}

function repeatedLocations(directives: readonly Directive[]): Diagnostic[] {
  const first = new Map<string, Directive>();
  return directives.flatMap((directive) => {
    const match = directive.name === 'location' ? parseLocation(directive) : undefined;
    // nginx accepts repeated regular expressions and named locations; the first one wins.
    if (!match || match.kind === 'regex' || match.kind === 'named') return [];
    const key = `${match.kind} ${match.name}`;
    const earlier = first.get(key);
    if (!earlier) {
      first.set(key, directive);
      return [];
    }
    return [diagnostic(argumentRange(directive), `Duplicate location "${match.name}": it is already defined on line ${lineOf(earlier)}.`, Codes.duplicateLocation)];
  });
}

function repeatedUpstreams(directives: readonly Directive[]): Diagnostic[] {
  const first = new Map<string, Directive>();
  return directives.flatMap((directive) => {
    const name = directive.name === 'upstream' ? directive.args[0]?.value : undefined;
    if (name === undefined) return [];
    const earlier = first.get(name.toLowerCase());
    if (!earlier) {
      first.set(name.toLowerCase(), directive);
      return [];
    }
    return [diagnostic(directive.args[0].range, `Duplicate upstream "${name}": it is already defined on line ${lineOf(earlier)}.`, Codes.duplicateUpstream)];
  });
}

interface SocketUse {
  readonly servers: Set<Directive>;
  options?: Directive;
  defaultServer?: Directive;
}

function repeatedListens(directives: readonly Directive[], where: DirectiveContext): Diagnostic[] {
  const sockets = new Map<string, SocketUse>();
  const found: Diagnostic[] = [];
  for (const server of directives) {
    if (server.name !== 'server' || !server.block) continue;
    for (const listen of server.block.children) {
      const socket = listen.name === 'listen' ? parseListen(listen) : undefined;
      if (!socket) continue;
      const use = sockets.get(socket.key) ?? { servers: new Set<Directive>() };
      sockets.set(socket.key, use);
      const message = listenProblem(use, server, socket, where);
      if (message) found.push(diagnostic(argumentRange(listen), message, Codes.duplicateListen));
      use.servers.add(server);
      if (socket.socketOptions) use.options ??= listen;
      if (socket.defaultServer) use.defaultServer ??= listen;
    }
  }
  return found;
}

function listenProblem(use: SocketUse, server: Directive, socket: NonNullable<ReturnType<typeof parseListen>>, where: DirectiveContext): string | undefined {
  if (use.servers.has(server)) return 'Duplicate listen: this server already listens on the same address and port.';
  // Mail servers have no name to share a socket by.
  if (where.family === 'mail' && use.servers.size > 0) return 'Duplicate listen: another mail server already uses this address and port.';
  if (socket.socketOptions && use.options) {
    return `Duplicate listen options: the socket parameters of this address and port (backlog, reuseport, ipv6only, so_keepalive, …) are already set on line ${lineOf(use.options)}. Keep them in one "listen" only.`;
  }
  if (socket.defaultServer && use.defaultServer) {
    return `Duplicate default server: "default_server" is already set for this address and port on line ${lineOf(use.defaultServer)}.`;
  }
  return undefined;
}

function argumentRange({ args }: Directive): Diagnostic['range'] {
  return { start: args[0].range.start, end: args[args.length - 1].range.end };
}

function lineOf(directive: Directive): number {
  return directive.range.start.line + 1;
}
