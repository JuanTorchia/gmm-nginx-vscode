import { pathToFileURL } from 'url';
import { DocumentLink } from 'vscode-languageserver-types';
import { NginxDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { CERTIFICATE_FILE_DIRECTIVES, isLocalFileReference } from '../validation/rules/missingCertificateRule';
import { PathResolver } from './pathResolver';

/** Clickable paths: `include` targets that resolve to one file, and certificate/key files. */
export function provideDocumentLinks(document: NginxDocument, paths: PathResolver | undefined): DocumentLink[] {
  if (!paths) return [];
  const links: DocumentLink[] = [];
  for (const directive of walkDirectives(document.directives)) {
    const isInclude = directive.name === 'include';
    if ((!isInclude && !CERTIFICATE_FILE_DIRECTIVES.has(directive.name)) || directive.args.length !== 1) continue;
    const argument = directive.args[0];
    if (!isLocalFileReference(argument.value)) continue;
    const files = paths.resolve(argument.value);
    if (files.length !== 1) continue;
    links.push({ range: argument.range, target: pathToFileURL(files[0]).toString(), tooltip: files[0] });
  }
  return links;
}
