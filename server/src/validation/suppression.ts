import { Diagnostic } from 'vscode-languageserver-types';
import { Comment } from '../parser/ast';

/** Shared with gmm-haproxy-vscode (docs/tls-lint.md). */
const DIRECTIVE = /^#\s*gmm-lint-disable-(next-line|line)\b(.*)$/;

interface Suppression {
  readonly line: number;
  /** Empty means every diagnostic on the line. */
  readonly codes: readonly string[];
}

/**
 * Drops diagnostics silenced by `# gmm-lint-disable-next-line [ids]` (on its own
 * line) or a trailing `# gmm-lint-disable-line [ids]`.
 */
export function applySuppressions(diagnostics: readonly Diagnostic[], comments: readonly Comment[]): Diagnostic[] {
  const suppressions = comments.flatMap(parseSuppression);
  if (suppressions.length === 0) return [...diagnostics];
  return diagnostics.filter(
    (d) =>
      !suppressions.some(
        (s) => s.line === d.range.start.line && (s.codes.length === 0 || s.codes.includes(String(d.code)))
      )
  );
}

function parseSuppression(comment: Comment): Suppression[] {
  const match = DIRECTIVE.exec(comment.text.trim());
  if (!match) return [];
  const [, kind, rest] = match;
  const codes = rest.split(/[\s,]+/).filter(Boolean);
  const line = kind === 'next-line' ? comment.range.start.line + 1 : comment.range.start.line;
  return [{ line, codes }];
}
