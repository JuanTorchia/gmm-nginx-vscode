import { Catalog, DirectiveVariant } from './catalog';
import { DirectiveContext, variantsForContext } from './context';

const MINIMUM_NAME_LENGTH = 6;

/** The sole close official directive name valid at this exact position. */
export function suggestDirectiveName(
  catalog: Catalog,
  misspelled: string,
  context: DirectiveContext,
  nginxVersion?: string
): string | undefined {
  if (misspelled.length < MINIMUM_NAME_LENGTH || context.names.length === 0) return undefined;

  const maximumDistance = distanceThreshold(misspelled.length);
  let bestDistance = maximumDistance + 1;
  let best: string | undefined;
  let tied = false;

  for (const [name, variants] of catalog.all()) {
    if (!eligibleVariants(variants, context, nginxVersion).length) continue;
    const distance = damerauLevenshtein(misspelled, name, maximumDistance);
    if (distance > maximumDistance || distance > bestDistance) continue;
    if (distance === bestDistance) {
      tied = true;
      continue;
    }
    best = name;
    bestDistance = distance;
    tied = false;
  }
  return tied ? undefined : best;
}

function eligibleVariants(
  variants: readonly DirectiveVariant[],
  context: DirectiveContext,
  nginxVersion?: string
): DirectiveVariant[] {
  return variantsForContext(variants, context).filter(
    (variant) => !variant.thirdParty && !variant.commercial && availableInVersion(variant, nginxVersion)
  );
}

function availableInVersion(variant: DirectiveVariant, nginxVersion: string | undefined): boolean {
  if (!variant.since || !nginxVersion) return true;
  const current = versionParts(nginxVersion);
  const since = versionParts(variant.since);
  if (!current || !since) return true;
  return current[0] > since[0] || (current[0] === since[0] && (current[1] > since[1] || (current[1] === since[1] && current[2] >= since[2])));
}

function versionParts(value: string): readonly [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function distanceThreshold(length: number): number {
  if (length <= 12) return 1;
  if (length <= 20) return 2;
  return 3;
}

/** Optimal-string-alignment Damerau-Levenshtein distance with an upper bound. */
function damerauLevenshtein(left: string, right: string, limit: number): number {
  if (Math.abs(left.length - right.length) > limit) return limit + 1;
  let beforePrevious: number[] | undefined;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row++) {
    const current = [row];
    for (let column = 1; column <= right.length; column++) {
      let value = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + (left[row - 1] === right[column - 1] ? 0 : 1)
      );
      if (
        beforePrevious &&
        row > 1 &&
        column > 1 &&
        left[row - 1] === right[column - 2] &&
        left[row - 2] === right[column - 1]
      ) {
        value = Math.min(value, beforePrevious[column - 2] + 1);
      }
      current[column] = value;
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[right.length];
}
