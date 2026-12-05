/**
 * Detects PCRE patterns with catastrophic backtracking: a repeated group whose
 * body can itself repeat (`(a+)+`, `(\w*)*`, `(.*,)+`), or a repeated
 * alternation whose branches can match the same text (`(a|a)+`, `(\w|\d)*`).
 * Possessive quantifiers and atomic groups never backtrack and are skipped.
 */

type Node =
  | { readonly kind: 'atom'; readonly text: string }
  | { readonly kind: 'group'; readonly branches: readonly Node[][]; readonly atomic: boolean }
  | { readonly kind: 'repeat'; readonly node: Node; readonly unbounded: boolean; readonly possessive: boolean };

export interface RedosFinding {
  /** The offending part of the pattern. */
  readonly fragment: string;
  readonly reason: 'nested' | 'overlap';
}

export function findRedos(pattern: string): RedosFinding | undefined {
  let tree: Node[][];
  try {
    tree = new PatternParser(pattern).parse();
  } catch {
    return undefined;
  }
  return searchBranches(tree);
}

function searchBranches(branches: readonly Node[][]): RedosFinding | undefined {
  for (const branch of branches) {
    for (const node of branch) {
      const finding = search(node);
      if (finding) return finding;
    }
  }
  return undefined;
}

function search(node: Node): RedosFinding | undefined {
  if (node.kind === 'atom') return undefined;
  if (node.kind === 'group') return node.atomic ? undefined : searchBranches(node.branches);
  if (node.unbounded && !node.possessive && node.node.kind === 'group' && !node.node.atomic) {
    const group = node.node;
    if (group.branches.some(isAmbiguousBranch)) return { fragment: render(node), reason: 'nested' };
    if (hasOverlappingBranches(group.branches)) return { fragment: render(node), reason: 'overlap' };
  }
  return search(node.node);
}

/** True when the node contains an unbounded, backtracking quantifier. */
function canRepeat(node: Node): boolean {
  if (node.kind === 'atom') return false;
  if (node.kind === 'group') return !node.atomic && node.branches.some((branch) => branch.some(canRepeat));
  return (node.unbounded && !node.possessive) || canRepeat(node.node);
}

/**
 * A repeated branch backtracks exponentially when an inner unbounded quantifier
 * can also consume every mandatory character around it: `(a+)+`, `(.*a)+` and
 * `(\d+\s?)+` split the same text in many ways, `(\w+\.)+` cannot.
 */
function isAmbiguousBranch(branch: readonly Node[]): boolean {
  const repeats = branch.filter(canRepeat);
  if (repeats.length === 0) return false;
  return repeats.some((repeat) => {
    const inner = repeat.kind === 'repeat' && repeat.node.kind === 'atom' ? repeat.node.text : undefined;
    if (inner === undefined) return true;
    return branch.every((node) => node === repeat || !isMandatoryAtom(node) || covers(inner, (node as { text: string }).text));
  });
}

function isMandatoryAtom(node: Node): boolean {
  return node.kind === 'atom' && node.text !== '';
}

function hasOverlappingBranches(branches: readonly Node[][]): boolean {
  const singles = branches.map((branch) => (branch.length === 1 && branch[0].kind === 'atom' ? branch[0].text : undefined));
  const texts = branches.map((branch) => branch.map(render).join(''));
  for (let i = 0; i < branches.length; i++) {
    for (let j = i + 1; j < branches.length; j++) {
      if (texts[i] === texts[j] && texts[i] !== '') return true;
      const a = singles[i];
      const b = singles[j];
      if (a !== undefined && b !== undefined && (covers(a, b) || covers(b, a))) return true;
    }
  }
  return false;
}

const WORD = /^[A-Za-z0-9_]$/;
const DIGIT = /^[0-9]$/;
const SPACE = new Set(['\\s', ' ', '\\t']);

/** True when every character the single-character atom `inner` matches is also matched by `outer`. */
function covers(outer: string, inner: string): boolean {
  if (outer === inner) return true;
  if (outer === '.') return inner !== '\\n';
  if (outer === '\\w') return inner === '\\d' || WORD.test(unescape(inner));
  if (outer === '\\d') return DIGIT.test(inner);
  if (outer === '\\S') return inner === '\\w' || inner === '\\d' || (!SPACE.has(inner) && unescape(inner).length === 1 && !inner.startsWith('\\'));
  if (outer === '\\s') return SPACE.has(inner);
  return false;
}

function unescape(atom: string): string {
  return atom.startsWith('\\') && atom.length === 2 && !/[a-zA-Z0-9]/.test(atom[1]) ? atom[1] : atom;
}

function render(node: Node): string {
  if (node.kind === 'atom') return node.text;
  if (node.kind === 'group') return `(${node.atomic ? '?>' : ''}${node.branches.map((branch) => branch.map(render).join('')).join('|')})`;
  return `${render(node.node)}${node.unbounded ? '+' : '{…}'}`;
}

/** A small recursive-descent parser for the PCRE subset found in nginx configs. */
class PatternParser {
  private index = 0;

  constructor(private readonly source: string) {}

  parse(): Node[][] {
    const branches = this.branches();
    if (this.index < this.source.length) throw new Error('unbalanced )');
    return branches;
  }

  private branches(): Node[][] {
    const branches: Node[][] = [[]];
    while (this.index < this.source.length) {
      const char = this.source[this.index];
      if (char === ')') break;
      if (char === '|') {
        this.index++;
        branches.push([]);
        continue;
      }
      const atom = this.atom();
      if (atom) branches[branches.length - 1].push(this.quantified(atom));
    }
    return branches;
  }

  private atom(): Node | undefined {
    const char = this.source[this.index];
    if (char === '(') return this.group();
    if (char === '[') return { kind: 'atom', text: this.characterClass() };
    if (char === '\\') {
      const text = this.source.slice(this.index, this.index + 2);
      this.index += 2;
      return { kind: 'atom', text };
    }
    this.index++;
    // Anchors match no characters and cannot be repeated meaningfully.
    if (char === '^' || char === '$') return undefined;
    return { kind: 'atom', text: char };
  }

  private group(): Node {
    this.index++;
    let atomic = false;
    if (this.source[this.index] === '?') {
      const rest = this.source.slice(this.index);
      const prefix = /^\?(?:>|:|=|!|<=|<!|<[A-Za-z_]\w*>|P<[A-Za-z_]\w*>|'[A-Za-z_]\w*'|[imsxU-]+:|[imsxU-]+\))/.exec(rest);
      if (!prefix) throw new Error('unsupported group');
      atomic = prefix[0] === '?>';
      this.index += prefix[0].length;
      // An inline flag group such as (?i) has no body.
      if (prefix[0].endsWith(')')) return { kind: 'atom', text: '' };
    }
    const branches = this.branches();
    if (this.source[this.index] !== ')') throw new Error('unclosed (');
    this.index++;
    return { kind: 'group', branches, atomic };
  }

  private characterClass(): string {
    const start = this.index;
    this.index++;
    if (this.source[this.index] === '^') this.index++;
    if (this.source[this.index] === ']') this.index++;
    while (this.index < this.source.length && this.source[this.index] !== ']') {
      this.index += this.source[this.index] === '\\' ? 2 : 1;
    }
    if (this.index >= this.source.length) throw new Error('unclosed [');
    this.index++;
    return this.source.slice(start, this.index);
  }

  private quantified(node: Node): Node {
    const rest = this.source.slice(this.index);
    // eslint-disable-next-line security/detect-unsafe-regex -- anchored, no nested quantifiers
    const match = /^(?:[*+?]|\{(\d*)(?:,(\d*))?\})([+?]?)/.exec(rest);
    if (!match || (match[0].startsWith('{') && match[1] === '' && match[2] === undefined)) return node;
    this.index += match[0].length;
    const [token, , upper, mode] = match;
    const unbounded = token[0] === '*' || token[0] === '+' || (token.startsWith('{') && token.includes(',') && upper === '');
    return { kind: 'repeat', node, unbounded, possessive: mode === '+' };
  }
}
