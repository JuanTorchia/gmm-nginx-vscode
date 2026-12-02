import { Directive, NginxDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { Catalog, DirectiveVariant, Family } from './catalog';

/** Where a directive sits, in the vocabulary of the nginx docs' "Context:" lines. */
export interface DirectiveContext {
  readonly family: Family;
  /**
   * Context names the position satisfies, e.g. `['if in location', 'if']`.
   * Empty means unknown: the top level of a file meant to be included somewhere else.
   */
  readonly names: readonly string[];
  /** Inside a block whose body is not made of directives (`map`, `types`, Lua code, …). */
  readonly opaque: boolean;
}

const TOP_LEVEL_BLOCKS: Record<string, DirectiveContext> = {
  http: { family: 'http', names: ['http'], opaque: false },
  stream: { family: 'stream', names: ['stream'], opaque: false },
  mail: { family: 'mail', names: ['mail'], opaque: false },
  events: { family: 'main', names: ['events'], opaque: false },
};

const OPAQUE: DirectiveContext = { family: 'main', names: [], opaque: true };

/** Resolves directive contexts for one document. */
export class ContextResolver {
  private readonly cache = new Map<Directive | undefined, DirectiveContext>();
  private readonly topLevel: DirectiveContext;

  constructor(
    private readonly catalog: Catalog,
    document: NginxDocument
  ) {
    this.topLevel = isMainConfig(catalog, document)
      ? { family: 'main', names: ['main'], opaque: false }
      : { family: inferFragmentFamily(catalog, document), names: [], opaque: false };
  }

  /** True when the file has no `http`/`events`/main-only directive and is treated as an include fragment. */
  get isFragment(): boolean {
    return this.topLevel.names.length === 0;
  }

  /** Context that a directive is written in. */
  contextOf(directive: Directive): DirectiveContext {
    return this.contextInside(directive.parent);
  }

  /** Context of the body of a block directive (or the top level for undefined). */
  contextInside(block: Directive | undefined): DirectiveContext {
    const cached = this.cache.get(block);
    if (cached) return cached;
    const context = block ? childContext(this.catalog, this.contextInside(block.parent), block) : this.topLevel;
    this.cache.set(block, context);
    return context;
  }
}

function childContext(catalog: Catalog, parent: DirectiveContext, block: Directive): DirectiveContext {
  if (parent.opaque || block.block?.raw) return OPAQUE;
  const fixed = TOP_LEVEL_BLOCKS[block.name];
  if (fixed) return fixed;
  if (block.name === 'if') {
    const names = parent.names.includes('location')
      ? ['if in location', 'if']
      : parent.names.includes('server')
        ? ['if in server', 'if']
        : ['if in location', 'if in server', 'if'];
    return { family: parent.family, names, opaque: false };
  }
  if (catalog.isContainerContext(block.name) && catalog.has(block.name)) {
    return { family: parent.family, names: [block.name], opaque: false };
  }
  return OPAQUE;
}

/** Variants of a directive that nginx accepts in the given context. */
export function variantsForContext(
  variants: readonly DirectiveVariant[],
  context: DirectiveContext
): DirectiveVariant[] {
  return variants.filter((variant) => {
    const familyMatches = variant.family === 'main' || context.family === 'main' || variant.family === context.family;
    if (!familyMatches) return false;
    if (context.names.length === 0) return true;
    return variant.contexts.some((name) => name === 'any' || context.names.includes(name));
  });
}

function isMainConfig(catalog: Catalog, document: NginxDocument): boolean {
  return document.directives.some((directive) => {
    if (directive.name in TOP_LEVEL_BLOCKS) return true;
    const variants = catalog.get(directive.name);
    return variants.length > 0 && variants.every((variant) => variant.contexts.every((name) => name === 'main'));
  });
}

/**
 * An include fragment does not say whether it belongs to `http`, `stream` or
 * `mail`. Pick the family under which the fewest directives are out of place.
 */
function inferFragmentFamily(catalog: Catalog, document: NginxDocument): Family {
  let best: Family = 'http';
  let bestMisplaced = Infinity;
  for (const family of ['http', 'stream', 'mail'] as const) {
    const resolver = new FixedFamilyResolver(catalog, family);
    let misplaced = 0;
    for (const directive of walkDirectives(document.directives)) {
      const variants = catalog.get(directive.name);
      if (variants.length === 0) continue;
      const context = resolver.contextOf(directive);
      if (!context.opaque && variantsForContext(variants, context).length === 0) misplaced++;
    }
    if (misplaced < bestMisplaced) {
      best = family;
      bestMisplaced = misplaced;
    }
  }
  return best;
}

class FixedFamilyResolver {
  constructor(
    private readonly catalog: Catalog,
    private readonly family: Family
  ) {}

  contextOf(directive: Directive): DirectiveContext {
    return this.inside(directive.parent);
  }

  private inside(block: Directive | undefined): DirectiveContext {
    if (!block) return { family: this.family, names: [], opaque: false };
    return childContext(this.catalog, this.inside(block.parent), block);
  }
}
