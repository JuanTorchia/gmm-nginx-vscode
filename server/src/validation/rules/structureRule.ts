import { Codes, diagnostic, QuickFix, Rule } from './shared';

/** Reports tokenizer/parser problems: unbalanced braces, missing `;`, unterminated quotes. */
export const structureRule: Rule = ({ document }) =>
  document.errors.map((error) => {
    const found = diagnostic(error.range, error.message, Codes.syntax);
    if (!error.fix) return found;
    const data: QuickFix = { ...error.fix, range: error.range };
    return { ...found, data };
  });
