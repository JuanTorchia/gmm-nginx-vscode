import { ContextResolver, DirectiveContext } from '../catalog/context';
import { Directive, NginxDocument } from '../parser/ast';

/** Directives written directly in one block (or at the top level), with the context they sit in. */
export interface SiblingGroup {
  readonly directives: readonly Directive[];
  readonly where: DirectiveContext;
}

/** Every group of sibling directives, without the blocks whose body is not made of directives. */
export function* siblingGroups(document: NginxDocument, contexts: ContextResolver): Generator<SiblingGroup> {
  function* visit(directives: readonly Directive[], parent: Directive | undefined): Generator<SiblingGroup> {
    const where = contexts.contextInside(parent);
    if (where.opaque) return;
    yield { directives, where };
    for (const directive of directives) {
      if (directive.block) yield* visit(directive.block.children, directive);
    }
  }
  yield* visit(document.directives, undefined);
}
