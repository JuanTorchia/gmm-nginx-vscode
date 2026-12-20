import catalogJson from '../data/directives.json';
import { OPENRESTY_LUA_BLOCK_DIRECTIVES } from './openresty';
import { UNDOCUMENTED_DIRECTIVES, withUndocumentedForms } from './sourceCorrections';
import { Arity, parseSyntax, SyntaxShape } from './syntax';

export type Family = 'main' | 'http' | 'stream' | 'mail';

/** One documented form of a directive. Names such as `server` or `listen` have several. */
export interface DirectiveVariant {
  readonly name: string;
  readonly module: string;
  readonly family: Family;
  readonly syntax: readonly string[];
  readonly default: readonly string[];
  readonly contexts: readonly string[];
  readonly url: string;
  readonly description: string;
  readonly since?: string;
  readonly commercial?: boolean;
  readonly thirdParty?: boolean;
  readonly arity: Arity;
  readonly block: boolean;
  /** Keyword choices when every syntax form takes exactly one of them. */
  readonly choices?: readonly string[];
}

export interface CatalogEntry {
  name: string;
  module: string;
  family: string;
  syntax: string[];
  default: string[];
  contexts: string[];
  url: string;
  description: string;
  since?: string;
  commercial?: boolean;
  thirdParty?: boolean;
}

function toVariant(entry: CatalogEntry): DirectiveVariant {
  const shapes: SyntaxShape[] = entry.syntax.map((line) => parseSyntax(line, entry.name));
  const choices = shapes.length === 1 ? shapes[0].choices : undefined;
  return {
    ...entry,
    family: entry.family as Family,
    arity: {
      min: Math.min(...shapes.map((shape) => shape.arity.min)),
      max: Math.max(...shapes.map((shape) => shape.arity.max)),
    },
    block: shapes.some((shape) => shape.block),
    ...(choices ? { choices } : {}),
  };
}

/** Read-only index over the directive catalog generated from nginx.org. */
export class Catalog {
  private readonly byName = new Map<string, DirectiveVariant[]>();
  /** Every context name a directive can appear in, e.g. `upstream`, `limit_except`. */
  private readonly contextNames = new Set<string>();

  constructor(entries: readonly CatalogEntry[]) {
    for (const entry of entries) {
      const variant = toVariant(entry);
      const list = this.byName.get(variant.name) ?? [];
      list.push(variant);
      this.byName.set(variant.name, list);
      for (const context of variant.contexts) this.contextNames.add(context);
    }
  }

  get(name: string): readonly DirectiveVariant[] {
    return this.byName.get(name) ?? [];
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  /** True when some directive is documented to be valid inside a block of this name. */
  isContainerContext(name: string): boolean {
    return this.contextNames.has(name);
  }

  all(): IterableIterator<[string, DirectiveVariant[]]> {
    return this.byName.entries();
  }
}

let shared: Catalog | undefined;

/** The catalog bundled with the extension, built once on first use. */
export function getCatalog(): Catalog {
  shared ??= new Catalog([
    ...(catalogJson as { directives: CatalogEntry[] }).directives.map(withUndocumentedForms),
    ...UNDOCUMENTED_DIRECTIVES,
    ...OPENRESTY_LUA_BLOCK_DIRECTIVES,
  ]);
  return shared;
}
