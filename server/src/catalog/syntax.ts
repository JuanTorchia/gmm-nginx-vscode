/** Argument count accepted by one directive, derived from its documented syntax. */
export interface Arity {
  readonly min: number;
  readonly max: number;
}

export interface SyntaxShape {
  readonly arity: Arity;
  /** True when the syntax ends with `{ ... }`. */
  readonly block: boolean;
  /** Literal choices when the directive takes exactly one keyword, e.g. `on | off`. */
  readonly choices?: readonly string[];
}

interface Element {
  readonly min: number;
  readonly max: number;
  readonly literal?: string;
}

/**
 * Derives the argument count from one documented syntax line such as
 * `access_log path [format [buffer=size]];` or `location [ = | ~ ] uri { ... }`.
 * Square brackets are optional, `|` separates alternatives, `...` repeats.
 */
export function parseSyntax(syntax: string, name: string): SyntaxShape {
  let body = syntax.trim();
  const block = /\{\s*\.\.\.\s*\}\s*$/.test(body);
  body = block ? body.replace(/\{\s*\.\.\.\s*\}\s*$/, '') : body.replace(/;\s*$/, '');
  body = body.startsWith(name) ? body.slice(name.length) : body;
  const sequence = parseSequence(splitWords(body));
  const shape: SyntaxShape = { arity: { min: sequence.min, max: sequence.max }, block };
  return sequence.choices ? { ...shape, choices: sequence.choices } : shape;
}

/**
 * Splits on top-level whitespace, keeping `[ ... ]` groups (and words with inner brackets)
 * and quoted examples such as perl's `'sub { ... }'` whole.
 */
function splitWords(text: string): string[] {
  const words: string[] = [];
  let current = '';
  let depth = 0;
  let quote: string | undefined;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = undefined;
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    if (ch === '[') depth++;
    if (ch === ']') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (current) words.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) words.push(current);
  return words;
}

interface Sequence {
  readonly min: number;
  readonly max: number;
  readonly choices?: string[];
}

function parseSequence(words: string[]): Sequence {
  const alternatives: Element[][] = [[]];
  for (const word of words) {
    if (word === '|') {
      alternatives.push([]);
      continue;
    }
    const current = alternatives[alternatives.length - 1];
    if (word === '...' || word === '…') {
      const previous = current.pop();
      current.push({ min: previous?.min ?? 0, max: Infinity });
      continue;
    }
    current.push(parseElement(word));
  }

  const totals = alternatives.map((elements) => ({
    min: elements.reduce((sum, element) => sum + element.min, 0),
    max: elements.reduce((sum, element) => sum + element.max, 0),
  }));
  const result: Sequence = {
    min: Math.min(...totals.map((total) => total.min)),
    max: Math.max(...totals.map((total) => total.max)),
  };
  const literals = alternatives.map((elements) => (elements.length === 1 ? elements[0].literal : undefined));
  if (alternatives.length > 1 && literals.every((literal): literal is string => literal !== undefined)) {
    return { ...result, choices: literals };
  }
  return result;
}

function parseElement(word: string): Element {
  if (word.startsWith('[') && matchingBracket(word) === word.length - 1) {
    const inner = parseSequence(splitWords(word.slice(1, -1)));
    return { min: 0, max: inner.max };
  }
  if (word.startsWith('[') && word.endsWith('...')) {
    return { min: 0, max: Infinity };
  }
  // `parameters` stands for any number of `key=value` words (e.g. upstream `server`).
  if (word === 'parameters') return { min: 1, max: Infinity };
  // Placeholders are lowercase/uppercase words; literals are keywords nginx expects verbatim.
  const literal = /^[a-z][a-z0-9_-]*$/.test(word) && !PLACEHOLDERS.has(word) ? word : undefined;
  return literal ? { min: 1, max: 1, literal } : { min: 1, max: 1 };
}

function matchingBracket(word: string): number {
  let depth = 0;
  for (let i = 0; i < word.length; i++) {
    if (word[i] === '[') depth++;
    if (word[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Lowercase words that the nginx docs use as value placeholders rather than
 * keywords. Only consulted to decide whether `a | b` is a closed set of choices.
 */
const PLACEHOLDERS = new Set([
  'number', 'size', 'time', 'string', 'name', 'path', 'file', 'level', 'value', 'address', 'uri', 'url',
  'code', 'text', 'zone', 'mask', 'method', 'condition', 'format', 'variable', 'timeout', 'rate', 'length',
  'parameters', 'expression', 'host', 'port', 'charset', 'type', 'pool', 'key', 'regex', 'replacement',
  'flag', 'field', 'prefix', 'suffix', 'interval', 'ciphers', 'curves', 'protocols', 'directory', 'secret',
  'filter', 'header', 'id', 'location', 'duration', 'list', 'mime-type', 'signal',
  'priority', 'user', 'group', 'cpumask', 'data', 'entries', 'algorithm', 'pattern', 'command', 'module',
  'shell', 'arguments', 'domain', 'cookie', 'redirect', 'replacement', 'dir', 'temp', 'bytes', 'count',
]);
