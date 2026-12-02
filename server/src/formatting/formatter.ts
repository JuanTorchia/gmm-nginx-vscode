import { TextEdit } from 'vscode-languageserver-types';
import { isRawBlockDirective } from '../parser/parser';
import { Lexeme, Tokenizer } from '../parser/tokenizer';

export interface FormatOptions {
  readonly tabSize: number;
  readonly insertSpaces: boolean;
}

interface LineLayout {
  /** Indentation level, or undefined for lines that carry no token (blank lines). */
  depth?: number;
  /** Lines inside a multi-line string or a Lua block are left exactly as they are. */
  frozen: boolean;
  /** Trailing whitespace belongs to a string that continues on the next line. */
  keepTrailing: boolean;
}

/**
 * Re-indents nginx configuration by block depth. It only ever changes the
 * whitespace at the start and end of a line: it never joins, splits, adds or
 * removes lines, never touches comments' text, multi-line strings or Lua code,
 * so a formatted file always has the same lines and the same tokens.
 */
export function formatText(text: string, options: FormatOptions): string {
  const lines = text.split('\n');
  const layout = analyze(text, lines);
  const unit = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
  return lines.map((line, index) => formatLine(line, layout[index], unit)).join('\n');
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

function formatLine(line: string, layout: LineLayout, unit: string): string {
  if (layout.frozen) return line;
  const carriageReturn = line.endsWith('\r') ? '\r' : '';
  const body = carriageReturn ? line.slice(0, -1) : line;
  const content = layout.keepTrailing ? body.trimStart() : body.trim();
  if (content === '' || layout.depth === undefined) return content + carriageReturn;
  return unit.repeat(layout.depth) + content + carriageReturn;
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
