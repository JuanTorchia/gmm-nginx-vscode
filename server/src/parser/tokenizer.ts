import { Position, Range } from 'vscode-languageserver-types';

export type LexemeKind = 'word' | 'semicolon' | 'open' | 'close' | 'comment';

export interface Lexeme {
  readonly kind: LexemeKind;
  readonly text: string;
  /** Unquoted, unescaped value for words; same as text otherwise. */
  readonly value: string;
  readonly quoted: boolean;
  readonly range: Range;
  /** Set when a quoted word reaches the end of the file without its closing quote. */
  readonly unterminated?: boolean;
  /** Set when an unquoted word continues past a regex quantifier such as `{2,3}`, which nginx reads as a block. */
  readonly unquotedBrace?: boolean;
}

/** A regex quantifier right after a word character: `{2}`, `{2,}`, `{2,3}`. */
const QUANTIFIER = /^\{\d+(?:,\d*)?\}/;

const SPECIAL: Record<string, LexemeKind> = { ';': 'semicolon', '{': 'open', '}': 'close' };

/**
 * Splits nginx configuration text the way `ngx_conf_read_token` does: words are
 * separated by whitespace, `;`, `{` and `}`; `#` starts a comment only at the
 * start of a word; quotes group words; `${name}` stays inside its word.
 */
export class Tokenizer {
  private offset = 0;
  private line = 0;
  private character = 0;

  constructor(private readonly text: string) {}

  next(): Lexeme | undefined {
    this.skipWhitespace();
    if (this.offset >= this.text.length) return undefined;
    const start = this.position();
    const ch = this.text[this.offset];

    if (ch in SPECIAL) {
      this.advance();
      return { kind: SPECIAL[ch], text: ch, value: ch, quoted: false, range: { start, end: this.position() } };
    }
    if (ch === '#') {
      const begin = this.offset;
      while (this.offset < this.text.length && this.text[this.offset] !== '\n') this.advance();
      const text = this.text.slice(begin, this.offset).replace(/\r$/, '');
      return { kind: 'comment', text, value: text, quoted: false, range: { start, end: this.position() } };
    }
    if (ch === '"' || ch === "'") return this.readQuoted(ch, start);
    return this.readWord(start);
  }

  /**
   * Consumes a block body that is not nginx syntax (Lua code) up to its matching `}`.
   * @returns The closing brace, or undefined when the file ends first.
   */
  skipRawBlock(): Lexeme | undefined {
    let depth = 1;
    while (this.offset < this.text.length) {
      const ch = this.text[this.offset];
      if (ch === '"' || ch === "'") {
        this.skipLuaString(ch);
        continue;
      }
      if (ch === '-' && this.text[this.offset + 1] === '-') {
        this.skipLuaComment();
        continue;
      }
      if (ch === '[') {
        const equals = this.matchLongBracketOpen();
        if (equals >= 0) {
          this.skipLongBracket(equals);
          continue;
        }
      }
      if (ch === '{') depth++;
      if (ch === '}') {
        depth--;
        if (depth === 0) {
          const start = this.position();
          this.advance();
          return { kind: 'close', text: '}', value: '}', quoted: false, range: { start, end: this.position() } };
        }
      }
      this.advance();
    }
    return undefined;
  }

  private readQuoted(quote: string, start: Position): Lexeme {
    const begin = this.offset;
    this.advance();
    let value = '';
    let closed = false;
    while (this.offset < this.text.length) {
      const ch = this.text[this.offset];
      if (ch === '\\' && this.offset + 1 < this.text.length) {
        const escaped = this.text[this.offset + 1];
        value += escaped === quote || escaped === '\\' ? escaped : ch + escaped;
        this.advance();
        this.advance();
        continue;
      }
      this.advance();
      if (ch === quote) {
        closed = true;
        break;
      }
      value += ch;
    }
    const text = this.text.slice(begin, this.offset);
    const lexeme: Lexeme = { kind: 'word', text, value, quoted: true, range: { start, end: this.position() } };
    return closed ? lexeme : { ...lexeme, unterminated: true };
  }

  private readWord(start: Position): Lexeme {
    const begin = this.offset;
    let unquotedBrace = false;
    while (this.offset < this.text.length) {
      const ch = this.text[this.offset];
      if (/\s/.test(ch) || ch === ';' || ch === '{' || ch === '}') {
        // `${var}` keeps its braces inside the word.
        if (ch === '{' && this.text[this.offset - 1] === '$') {
          this.skipVariableBraces();
          continue;
        }
        // `^/a{2,3}$`: nginx would open a block here; keep the regex whole and let the parser report it.
        const quantifier = ch === '{' ? QUANTIFIER.exec(this.text.slice(this.offset, this.offset + 24)) : null;
        if (quantifier) {
          unquotedBrace = true;
          for (let i = 0; i < quantifier[0].length; i++) this.advance();
          continue;
        }
        break;
      }
      if (ch === '\\' && this.offset + 1 < this.text.length) this.advance();
      this.advance();
    }
    const text = this.text.slice(begin, this.offset);
    const lexeme: Lexeme = { kind: 'word', text, value: text, quoted: false, range: { start, end: this.position() } };
    return unquotedBrace ? { ...lexeme, unquotedBrace } : lexeme;
  }

  private skipVariableBraces(): void {
    while (this.offset < this.text.length && this.text[this.offset] !== '}' && this.text[this.offset] !== '\n') {
      this.advance();
    }
    if (this.text[this.offset] === '}') this.advance();
  }

  private skipLuaString(quote: string): void {
    this.advance();
    while (this.offset < this.text.length) {
      const ch = this.text[this.offset];
      if (ch === quote) {
        this.advance();
        return;
      }
      if (ch === '\n') return;
      if (ch === '\\') {
        this.advance();
        if (this.offset >= this.text.length) return;
        const escaped = this.text[this.offset];
        if (escaped === '\r' && this.text[this.offset + 1] === '\n') {
          this.advance();
          this.advance();
        } else if (escaped === 'z') {
          this.advance();
          while (this.offset < this.text.length && /\s/.test(this.text[this.offset])) this.advance();
        } else {
          this.advance();
        }
        continue;
      }
      this.advance();
    }
  }

  private skipLuaComment(): void {
    this.advance();
    this.advance();
    const equals = this.matchLongBracketOpen();
    if (equals >= 0) {
      this.skipLongBracket(equals);
      return;
    }
    while (this.offset < this.text.length && this.text[this.offset] !== '\n') this.advance();
  }

  /** Returns the `=` level when offset sits at a Lua long-bracket opener `[=*[`, or -1. */
  private matchLongBracketOpen(): number {
    if (this.text[this.offset] !== '[') return -1;
    let i = this.offset + 1;
    while (i < this.text.length && this.text[i] === '=') i++;
    return i < this.text.length && this.text[i] === '[' ? i - this.offset - 1 : -1;
  }

  private skipLongBracket(equals: number): void {
    const close = `]${'='.repeat(equals)}]`;
    const end = this.text.indexOf(close, this.offset + equals + 2);
    const target = end === -1 ? this.text.length : end + close.length;
    while (this.offset < target) this.advance();
  }

  private skipWhitespace(): void {
    while (this.offset < this.text.length && /\s/.test(this.text[this.offset])) this.advance();
  }

  private advance(): void {
    if (this.text[this.offset] === '\n') {
      this.line++;
      this.character = 0;
    } else {
      this.character++;
    }
    this.offset++;
  }

  private position(): Position {
    return { line: this.line, character: this.character };
  }
}
