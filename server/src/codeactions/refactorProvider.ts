import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { CodeAction, CodeActionKind, Range, TextEdit } from 'vscode-languageserver-types';
import { Directive, NginxDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { PathResolver } from '../navigation/pathResolver';
import { isInsideWorkspace } from '../navigation/workspaceFiles';
import { readNginxFile } from '../navigation/upstreamIndex';

export interface RefactorContext {
  readonly document: NginxDocument;
  readonly text: string;
  readonly range: Range;
  /** Undefined for documents that are not on disk. */
  readonly paths?: PathResolver;
  /** The client applies `CreateFile` operations in workspace edits. */
  readonly canCreateFiles: boolean;
}

const INDENT = '    ';
const GLOB = /[*?[]/;

/** Refactorings offered at the cursor or selection. */
export function provideRefactorings(context: RefactorContext): CodeAction[] {
  return [
    ...addIpv6Listen(context),
    ...addHttpsRedirect(context),
    ...extractToInclude(context),
    ...inlineInclude(context),
  ];
}

/** `listen 443 ssl;` → also `listen [::]:443 ssl;`, when the server has no IPv6 listen for that port. */
function addIpv6Listen({ document, text, range }: RefactorContext): CodeAction[] {
  const listen = directiveOnLine(document, range.start.line, 'listen');
  const address = listen?.args[0]?.value;
  const port = address && /^(?:(?:\*|0\.0\.0\.0):)?(\d+)$/.exec(address)?.[1];
  if (!listen || !port || !listen.parent) return [];
  const siblings = listen.parent.block?.children ?? [];
  if (siblings.some((d) => d.name === 'listen' && d.args[0]?.value.startsWith('[') && d.args[0].value.endsWith(`]:${port}`))) return [];
  const rest = listen.args.slice(1).filter((arg) => !arg.value.startsWith('ipv6only')).map((arg) => arg.text);
  const line = listen.range.end.line;
  const newLine = `${indentOf(text, listen.range.start.line)}listen ${[`[::]:${port}`, ...rest].join(' ')};`;
  return [action(`Add IPv6 listen [::]:${port}`, CodeActionKind.RefactorRewrite, document.uri, [insertAfterLine(text, line, newLine)])];
}

/** Adds a plain-HTTP server that redirects to this HTTPS server. */
function addHttpsRedirect({ document, text, range }: RefactorContext): CodeAction[] {
  const server = enclosing(document, range, 'server');
  if (!server?.block) return [];
  const children = server.block.children;
  const tls = children.some((d) => d.name === 'listen' && d.args.some((arg) => arg.value === 'ssl' || arg.value === 'quic'));
  const plain = children.some((d) => d.name === 'listen' && !d.args.some((arg) => arg.value === 'ssl' || arg.value === 'quic'));
  const names = children.find((d) => d.name === 'server_name')?.args.map((arg) => arg.text) ?? [];
  if (!tls || plain || names.length === 0) return [];
  const siblings = server.parent?.block?.children ?? document.directives;
  const redirected = siblings.some(
    (other) =>
      other !== server &&
      other.name === 'server' &&
      other.block?.children.some((d) => d.name === 'listen' && /(?:^|:)80$/.test(d.args[0]?.value ?? '')) &&
      other.block.children.some((d) => d.name === 'server_name' && d.args.some((arg) => names.includes(arg.text)))
  );
  if (redirected) return [];
  const indent = indentOf(text, server.range.start.line);
  const block = [
    `${indent}server {`,
    `${indent}${INDENT}listen 80;`,
    `${indent}${INDENT}listen [::]:80;`,
    `${indent}${INDENT}server_name ${names.join(' ')};`,
    `${indent}${INDENT}return 301 https://$host$request_uri;`,
    `${indent}}`,
    '',
    '',
  ].join('\n');
  const start = { line: server.range.start.line, character: 0 };
  return [action('Add HTTP to HTTPS redirect server', CodeActionKind.RefactorRewrite, document.uri, [{ range: { start, end: start }, newText: block }])];
}

/** Moves the selected directives to a new file under `snippets/` and includes it. */
function extractToInclude({ document, text, range, paths, canCreateFiles }: RefactorContext): CodeAction[] {
  if (!paths || !canCreateFiles || range.start.line === range.end.line) return [];
  const selected = selectedSiblings(document, range);
  if (selected.length === 0) return [];
  const first = selected[0].range.start.line;
  const last = selected[selected.length - 1].range.end.line;
  const lines = text.split('\n');
  const indent = indentOf(text, first);
  const body = lines.slice(first, last + 1).map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line.trimStart()));
  const prefix = paths.prefixDirectory();
  const directory = path.join(prefix, 'snippets');
  const target = freeFileName(directory, `${selected[0].parent?.name ?? 'main'}-${first + 1}`);
  const reference = path.relative(prefix, target).split(path.sep).join('/');
  const uri = pathToFileURL(target).toString();
  return [
    {
      title: `Extract ${selected.length} ${selected.length === 1 ? 'directive' : 'directives'} to ${reference}`,
      kind: CodeActionKind.RefactorExtract,
      edit: {
        documentChanges: [
          { kind: 'create', uri, options: { ignoreIfExists: false, overwrite: false } },
          { textDocument: { uri, version: null }, edits: [{ range: zeroRange(), newText: `${body.join('\n').replace(/\s+$/, '')}\n` }] },
          {
            textDocument: { uri: document.uri, version: null },
            edits: [
              {
                range: { start: { line: first, character: 0 }, end: { line: last, character: lines[last].replace(/\r$/, '').length } },
                newText: `${indent}include ${reference};`,
              },
            ],
          },
        ],
      },
    },
  ];
}

/** Replaces `include file;` (one file, not a mask) with the file's content. */
function inlineInclude({ document, text, range, paths }: RefactorContext): CodeAction[] {
  const include = directiveOnLine(document, range.start.line, 'include');
  const reference = include?.args[0]?.value;
  if (!include || !paths || !reference || include.args.length !== 1 || GLOB.test(reference)) return [];
  const files = paths.resolve(reference);
  if (files.length !== 1 || !isInsideWorkspace(files[0], paths.workspaceRoots)) return [];
  const content = readNginxFile(files[0]);
  if (content === undefined) return [];
  const indent = indentOf(text, include.range.start.line);
  const inlined = content
    .replace(/\s+$/, '')
    .split('\n')
    .map((line) => (line.trim() === '' ? '' : indent + line.replace(/\r$/, '')))
    .join('\n');
  const lineText = text.split('\n')[include.range.end.line].replace(/\r$/, '');
  return [
    action(`Inline ${reference}`, CodeActionKind.RefactorInline, document.uri, [
      { range: { start: { line: include.range.start.line, character: 0 }, end: { line: include.range.end.line, character: lineText.length } }, newText: inlined },
    ]),
  ];
}

function selectedSiblings(document: NginxDocument, range: Range): Directive[] {
  const within = (line: number): boolean => line >= range.start.line && line <= range.end.line;
  // A block that starts or ends inside the selection but not both is only half selected.
  if ([...walkDirectives(document.directives)].some((d) => within(d.range.start.line) !== within(d.range.end.line))) return [];
  const inside = [...walkDirectives(document.directives)].filter(
    (d) => d.range.start.line >= range.start.line && d.range.end.line <= range.end.line && d.terminated
  );
  if (inside.length === 0) return [];
  const parent = inside[0].parent;
  const top = inside.filter((d) => d.parent === parent);
  // Every directive in the selection must sit at the same level; a half-selected block cannot move.
  const covered = inside.every((d) => top.includes(d) || top.some((t) => isAncestor(t, d)));
  return covered ? top : [];
}

function isAncestor(ancestor: Directive, directive: Directive): boolean {
  for (let level = directive.parent; level; level = level.parent) if (level === ancestor) return true;
  return false;
}

function freeFileName(directory: string, base: string): string {
  for (let i = 0; ; i++) {
    const candidate = path.join(directory, `${base}${i === 0 ? '' : `-${i}`}.conf`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path under the nginx prefix
    if (!fs.existsSync(candidate)) return candidate;
  }
}

function directiveOnLine(document: NginxDocument, line: number, name: string): Directive | undefined {
  return [...walkDirectives(document.directives)].find((d) => d.name === name && d.range.start.line === line);
}

function enclosing(document: NginxDocument, range: Range, name: string): Directive | undefined {
  let found: Directive | undefined;
  for (const d of walkDirectives(document.directives)) {
    if (d.name === name && d.block && d.range.start.line <= range.start.line && d.range.end.line >= range.start.line) found = d;
  }
  return found;
}

function indentOf(text: string, line: number): string {
  return /^[ \t]*/.exec(text.split('\n')[line] ?? '')?.[0] ?? '';
}

function insertAfterLine(text: string, line: number, newLine: string): TextEdit {
  const lineText = (text.split('\n')[line] ?? '').replace(/\r$/, '');
  const end = { line, character: lineText.length };
  return { range: { start: end, end }, newText: `\n${newLine}` };
}

function zeroRange(): Range {
  return { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
}

function action(title: string, kind: string, uri: string, edits: TextEdit[]): CodeAction {
  return { title, kind, edit: { changes: { [uri]: edits } } };
}
