import { Range } from 'vscode-languageserver-types';
import { Comment, Directive, NginxDocument, ParseError, Token } from './ast';
import { Lexeme, Tokenizer } from './tokenizer';

/** Blocks whose body is Lua code (lua-nginx-module / OpenResty), skipped verbatim. */
export function isRawBlockDirective(name: string): boolean {
  return name.endsWith('_block') && name.includes('lua');
}

interface MutableDirective {
  name: string;
  nameToken: Token;
  args: Token[];
  range: Range;
  block?: MutableBlock;
  terminated: boolean;
  parent?: MutableDirective;
}

interface MutableBlock {
  children: MutableDirective[];
  openRange: Range;
  closeRange?: Range;
  raw: boolean;
}

/**
 * Builds a fault-tolerant AST from nginx configuration text. Structural problems
 * (unexpected `}`, unclosed blocks, missing `;` at end of file) are collected as
 * parse errors and the rest of the file is still parsed.
 */
export function parseNginx(text: string, uri: string): NginxDocument {
  const jinja = isJinjaTemplate(uri);
  const lines = jinja ? text.split('\n') : [];
  const tokenizer = new Tokenizer(jinja ? maskJinja(text) : text);
  // Tokens show the template's own text; their value keeps the `${...}` placeholder.
  const toToken = (lexeme: Lexeme): Token => {
    const { start, end } = lexeme.range;
    const source = jinja && start.line === end.line ? lines[start.line].slice(start.character, end.character) : lexeme.text;
    return { text: source, value: lexeme.value, quoted: lexeme.quoted, range: lexeme.range };
  };
  const root: MutableDirective[] = [];
  const comments: Comment[] = [];
  const errors: ParseError[] = [];
  const stack: MutableDirective[] = [];
  let pending: Lexeme[] = [];
  let lastCodeLine = -1;

  const children = (): MutableDirective[] => stack[stack.length - 1]?.block?.children ?? root;

  const makeDirective = (words: Lexeme[], end: Range['end'], terminated: boolean): MutableDirective => {
    const [first, ...rest] = words.map(toToken);
    return {
      name: first.value,
      nameToken: first,
      args: rest,
      range: { start: first.range.start, end },
      terminated,
      parent: stack[stack.length - 1],
    };
  };

  for (let lexeme = tokenizer.next(); lexeme; lexeme = tokenizer.next()) {
    if (lexeme.kind !== 'comment') lastCodeLine = lexeme.range.end.line;
    switch (lexeme.kind) {
      case 'comment':
        comments.push({ text: lexeme.text, range: lexeme.range, standalone: lexeme.range.start.line !== lastCodeLine });
        break;
      case 'word':
        if (lexeme.unterminated) errors.push({ message: 'Unterminated quoted string.', range: lexeme.range });
        if (lexeme.unquotedBrace) errors.push(unquotedRegexError(lexeme));
        pending.push(lexeme);
        break;
      case 'semicolon':
        if (pending.length === 0) {
          errors.push({ message: 'Unexpected ";".', range: lexeme.range });
          break;
        }
        children().push(makeDirective(pending, lexeme.range.end, true));
        pending = [];
        break;
      case 'open': {
        if (pending.length === 0) {
          errors.push({ message: 'Unexpected "{" without a block directive.', range: lexeme.range });
          // Parse the anonymous block's content so its closing brace still balances.
          pending = [{ ...lexeme, kind: 'word', text: '{', value: '{' }];
        }
        const directive = makeDirective(pending, lexeme.range.end, true);
        pending = [];
        const raw = isRawBlockDirective(directive.name);
        directive.block = { children: [], openRange: lexeme.range, raw };
        children().push(directive);
        if (raw) {
          const close = tokenizer.skipRawBlock();
          if (close) {
            lastCodeLine = close.range.end.line;
            directive.block.closeRange = close.range;
            directive.range = { start: directive.range.start, end: close.range.end };
          } else {
            directive.range = { start: directive.range.start, end: endPosition(text) };
            errors.push({ message: `Block "${directive.name}" is never closed: missing "}".`, range: directive.nameToken.range });
          }
        } else {
          stack.push(directive);
        }
        break;
      }
      case 'close': {
        if (pending.length > 0) {
          const last = pending[pending.length - 1];
          errors.push({ message: 'Missing ";" before "}".', range: last.range });
          children().push(makeDirective(pending, last.range.end, false));
          pending = [];
        }
        const open = stack.pop();
        if (!open) {
          errors.push({ message: 'Unexpected "}" with no open block.', range: lexeme.range });
          break;
        }
        open.block!.closeRange = lexeme.range;
        open.range = { start: open.range.start, end: lexeme.range.end };
        break;
      }
    }
  }

  if (pending.length > 0) {
    const last = pending[pending.length - 1];
    errors.push({ message: 'Unexpected end of file, expecting ";" or "}".', range: last.range });
    children().push(makeDirective(pending, last.range.end, false));
  }
  const endOfFile = endPosition(text);
  for (const open of stack) {
    errors.push({ message: `Block "${open.name}" is never closed: missing "}".`, range: open.nameToken.range });
    open.range = { start: open.range.start, end: endOfFile };
  }

  return { uri, directives: root, comments, errors, lineCount: text.split('\n').length };
}

function unquotedRegexError(lexeme: Lexeme): ParseError {
  const quote = lexeme.text.includes('"') ? "'" : '"';
  const quoted = `${quote}${lexeme.text}${quote}`;
  return {
    message: `Regular expression "${lexeme.text}" contains "{" or "}": enclose it in quotes (${quoted}), otherwise nginx reads the brace as a block.`,
    range: lexeme.range,
    fix: { title: 'Enclose the regular expression in quotes', newText: quoted },
  };
}

/** Ansible and other Jinja templates: `site.conf.j2`, `nginx.conf.j2`, `app.nginx.j2`. */
export function isJinjaTemplate(uri: string): boolean {
  return /\.j2$/i.test(uri);
}

/**
 * Hides Jinja syntax without moving any character: `{{ expr }}` becomes a
 * `${expr}` placeholder that rules already skip like an envsubst variable, and
 * `{% tag %}` / `{# comment #}` become blanks. Line breaks stay where they are.
 */
export function maskJinja(text: string): string {
  return text
    .replace(/\{%[\s\S]*?%\}|\{#[\s\S]*?#\}/g, (tag) => tag.replace(/[^\r\n]/g, ' '))
    .replace(/\{\{[^\r\n]*?\}\}/g, (expression) => {
      const name = expression.slice(2, -2).trim().replace(/\W/g, '_');
      return `\${${name.padEnd(expression.length - 3, '_').slice(0, expression.length - 3)}}`;
    });
}

function endPosition(text: string): Range['end'] {
  const lines = text.split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

/** Depth-first walk over every directive of a document, parents before children. */
export function* walkDirectives(directives: readonly Directive[]): Generator<Directive> {
  for (const directive of directives) {
    yield directive;
    if (directive.block) yield* walkDirectives(directive.block.children);
  }
}

/** The innermost directive (block or simple) whose range contains the position. */
export function directiveAt(directives: readonly Directive[], line: number, character: number): Directive | undefined {
  for (const directive of directives) {
    if (!contains(directive.range, line, character)) continue;
    if (directive.block) {
      const inner = directiveAt(directive.block.children, line, character);
      if (inner) return inner;
    }
    return directive;
  }
  return undefined;
}

export function contains(range: Range, line: number, character: number): boolean {
  if (line < range.start.line || line > range.end.line) return false;
  if (line === range.start.line && character < range.start.character) return false;
  if (line === range.end.line && character > range.end.character) return false;
  return true;
}

