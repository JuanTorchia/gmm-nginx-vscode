import { TextEdit } from 'vscode-languageserver-types';
import { isRawBlockDirective, maskJinja, parseNginx, walkDirectives } from '../parser/parser';
import { Lexeme, Tokenizer } from '../parser/tokenizer';

export interface FormatOptions {
  readonly tabSize: number;
  readonly insertSpaces: boolean;
  /** Line up the values of `map`, `geo`, `types` and `split_clients` entries in one column. */
  readonly alignValues?: boolean;
  /** The text is a Jinja template (`*.j2`): its `{{ }}`, `{% %}` and `{# #}` do not count as braces. */
  readonly jinja?: boolean;
}

/** Blocks whose entries are `key value;` pairs. */
const ALIGNED_BLOCKS = new Set(['map', 'geo', 'types', 'split_clients', 'charset_map']);
/** Longer keys do not push the whole column to the right; they keep one space. */
const MAX_ALIGNED_KEY = 40;

/** Where a key ends and its value starts on a line, and the column the value moves to. */
interface Alignment {
  readonly keyStart: number;
  readonly keyEnd: number;
  readonly valueStart: number;
  readonly width: number;
}

interface LineLayout {
  /** Indentation level, or undefined for lines that carry no token (blank lines). */
  depth?: number;
  /** Lines inside a multi-line string or a Lua block are left exactly as they are. */
  frozen: boolean;
  /** For a line that continues a directive: where the directive starts, and whether they line up on purpose. */
  continues?: { readonly line: number; readonly aligned: boolean };
  /** Trailing whitespace belongs to a string that continues on the next line. */
  keepTrailing: boolean;
}

/**
 * Re-indents nginx configuration by block depth. It only ever changes the
 * whitespace at the start and end of a line: it never joins, splits, adds or
 * removes lines, never touches comments' text, multi-line strings or Lua code,
 * so a formatted file always has the same lines and the same tokens. Lines that
 * continue a directive move with it, so columns aligned by hand stay aligned.
 */
export function formatText(text: string, options: FormatOptions): string {
  const lines = text.split('\n');
  const source = options.jinja ? maskJinja(text) : text;
  const layout = analyze(source, lines);
  const unit = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
  const alignments = options.alignValues ? alignmentsOf(source) : new Map<number, Alignment>();
  const formatted: string[] = [];
  lines.forEach((line, index) => {
    const base = layout[index].continues?.line;
    const hanging = base === undefined ? undefined : hangingIndent(line, lines[base], layout[index], options);
    const indent = hanging === undefined ? unit.repeat(layout[index].depth ?? 0) : indentOf(formatted[base!]) + hanging;
    formatted.push(formatLine(alignLine(line, alignments.get(index)), layout[index], indent));
  });
  return formatted.join('\n');
}

/** For each line, whether it is inside a multi-line string or a Lua block, where its indentation is content. */
export function frozenLines(text: string, jinja: boolean): boolean[] {
  return analyze(jinja ? maskJinja(text) : text, text.split('\n')).map((line) => line.frozen);
}

/** The same result as {@link formatText}, as one edit per changed line. */
export function formatEdits(text: string, options: FormatOptions): TextEdit[] {
  const before = text.split('\n');
  const after = formatText(text, options).split('\n');
  const edits: TextEdit[] = [];
  before.forEach((line, index) => {
    if (line === after[index]) return;
    const end = line.endsWith('\r') ? line.length - 1 : line.length;
    edits.push({
      range: { start: { line: index, character: 0 }, end: { line: index, character: end } },
      newText: after[index].replace(/\r$/, ''),
    });
  });
  return edits;
}

/**
 * What a continuation line adds to the indentation of its directive when it is
 * aligned by hand, as in a `log_format`. Undefined when one level is enough.
 */
function hangingIndent(line: string, base: string, layout: LineLayout, options: FormatOptions): string | undefined {
  const own = indentOf(line);
  const baseIndent = indentOf(base);
  const extra = columns(own, options.tabSize) - columns(baseIndent, options.tabSize);
  if (extra <= 0 || (extra <= options.tabSize && !layout.continues?.aligned)) return undefined;
  return !options.insertSpaces && own.startsWith(baseIndent) ? own.slice(baseIndent.length) : ' '.repeat(extra);
}

function columns(indent: string, tabSize: number): number {
  return [...indent].reduce((column, ch) => (ch === '\t' ? column + tabSize - (column % tabSize) : column + 1), 0);
}

function indentOf(line: string): string {
  return /^[ \t]*/.exec(line)![0];
}

function formatLine(line: string, layout: LineLayout, indent: string): string {
  if (layout.frozen) return line;
  const carriageReturn = line.endsWith('\r') ? '\r' : '';
  const body = carriageReturn ? line.slice(0, -1) : line;
  const content = layout.keepTrailing ? body.trimStart() : body.trim();
  if (content === '' || layout.depth === undefined) return content + carriageReturn;
  return indent + content + carriageReturn;
}

function analyze(text: string, lines: readonly string[]): LineLayout[] {
  const lineCount = lines.length;
  const layout: LineLayout[] = Array.from({ length: lineCount }, () => ({ frozen: false, keepTrailing: false }));
  const tokenizer = new Tokenizer(text);
  let depth = 0;
  let pending: Lexeme[] = [];
  let lastLine = -1;

  for (let lexeme = tokenizer.next(); lexeme; lexeme = tokenizer.next()) {
    const line = lexeme.range.start.line;
    if (line !== lastLine && !layout[line].frozen) {
      const continuation = pending.length > 0 && lexeme.kind !== 'open' && lexeme.kind !== 'close';
      const level = lexeme.kind === 'close' ? depth - 1 : depth;
      layout[line].depth = Math.max(0, level + (continuation ? 1 : 0));
      if (continuation) {
        const base = pending[0].range.start.line;
        const aligned = pending.some((word, index) => index > 0 && word.range.start.line === base && word.range.start.character === lexeme.range.start.character);
        layout[line].continues = { line: base, aligned };
      }
    }
    lastLine = lexeme.range.end.line;
    if (lexeme.range.end.line > line) freezeMultiLineWord(layout, lexeme);

    switch (lexeme.kind) {
      case 'word':
        pending.push(lexeme);
        break;
      case 'semicolon':
        pending = [];
        break;
      case 'open': {
        const raw = pending.length > 0 && isRawBlockDirective(pending[0].value);
        pending = [];
        if (!raw) {
          depth++;
          break;
        }
        const close = tokenizer.skipRawBlock();
        const lastBodyLine = close ? close.range.start.line : lineCount - 1;
        if (!close || close.range.start.line > line) {
          const afterOpen = lines[line].slice(lexeme.range.end.character).replace(/\r$/, '');
          if (afterOpen.trim() !== '') layout[line].keepTrailing = true;
        }
        for (let i = line + 1; i < lastBodyLine; i++) layout[i].frozen = true;
        if (close && close.range.start.line > line) {
          const closeLine = lines[close.range.start.line];
          if (closeLine.slice(0, close.range.start.character).trim() === '') {
            layout[close.range.start.line].depth = depth;
          } else {
            layout[close.range.start.line].frozen = true;
          }
        } else if (!close) {
          layout[lastBodyLine].frozen = true;
        }
        lastLine = close ? close.range.end.line : lineCount;
        break;
      }
      case 'close':
        pending = [];
        depth = Math.max(0, depth - 1);
        break;
      case 'comment':
        break;
    }
  }
  return layout;
}

function freezeMultiLineWord(layout: LineLayout[], lexeme: Lexeme): void {
  layout[lexeme.range.start.line].keepTrailing = true;
  for (let i = lexeme.range.start.line + 1; i <= lexeme.range.end.line; i++) layout[i].frozen = true;
}

/**
 * Single-line entries of `map`/`geo`/`types`/`split_clients` blocks. Only the
 * whitespace between a key and its value changes, so tokens stay the same.
 */
function alignmentsOf(text: string): Map<number, Alignment> {
  const alignments = new Map<number, Alignment>();
  for (const block of walkDirectives(parseNginx(text, 'untitled:format').directives)) {
    if (!ALIGNED_BLOCKS.has(block.name) || !block.block || block.block.raw) continue;
    const lines = new Set<number>();
    const entries = block.block.children.filter((entry) => {
      const single = entry.range.start.line === entry.range.end.line && !entry.block && entry.args.length > 0;
      const alone = single && !lines.has(entry.range.start.line);
      lines.add(entry.range.start.line);
      return alone;
    });
    // Two entries on one line cannot both be aligned.
    const aligned = entries.filter((entry) => entries.filter((other) => other.range.start.line === entry.range.start.line).length === 1);
    const keys = aligned.map((entry) => entry.nameToken.text.length).filter((length) => length <= MAX_ALIGNED_KEY);
    if (keys.length < 2) continue;
    const width = Math.max(...keys);
    for (const entry of aligned) {
      alignments.set(entry.range.start.line, {
        keyStart: entry.nameToken.range.start.character,
        keyEnd: entry.nameToken.range.end.character,
        valueStart: entry.args[0].range.start.character,
        width,
      });
    }
  }
  return alignments;
}

function alignLine(line: string, alignment: Alignment | undefined): string {
  if (!alignment) return line;
  const { keyStart, keyEnd, valueStart, width } = alignment;
  const key = line.slice(keyStart, keyEnd);
  const padding = ' '.repeat(Math.max(1, width - key.length + 1));
  return line.slice(0, keyEnd) + padding + line.slice(valueStart);
}
