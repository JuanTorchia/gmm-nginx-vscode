import { Range } from 'vscode-languageserver-types';

/** One word of a directive: its name or an argument, as nginx tokenizes it. */
export interface Token {
  /** Source text, including quotes. */
  readonly text: string;
  /** Text with surrounding quotes removed and escapes resolved. */
  readonly value: string;
  readonly quoted: boolean;
  readonly range: Range;
}

export interface Directive {
  readonly name: string;
  readonly nameToken: Token;
  readonly args: readonly Token[];
  /** From the name to the terminating `;`, or to the closing `}` for blocks. */
  readonly range: Range;
  /** Present when the directive opens a `{ ... }` block. */
  readonly block?: Block;
  /** False when the file ended before `;` or `{`. */
  readonly terminated: boolean;
  /** Enclosing block directive, undefined at the top level. */
  readonly parent?: Directive;
}

export interface Block {
  readonly children: readonly Directive[];
  readonly openRange: Range;
  /** Undefined when the block is never closed. */
  readonly closeRange?: Range;
  /** True for blocks whose body is not nginx syntax (e.g. `content_by_lua_block`). */
  readonly raw: boolean;
}

export interface Comment {
  readonly text: string;
  readonly range: Range;
  /** False for a comment that follows code on the same line. */
  readonly standalone: boolean;
}

export interface ParseError {
  readonly message: string;
  readonly range: Range;
  /** Text that replaces `range` to fix the error. */
  readonly fix?: { readonly title: string; readonly newText: string };
}

export interface NginxDocument {
  readonly uri: string;
  readonly directives: readonly Directive[];
  readonly comments: readonly Comment[];
  readonly errors: readonly ParseError[];
  readonly lineCount: number;
}
