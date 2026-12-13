import { env, Uri, window } from 'vscode';
import { REPOSITORY_URL } from './ratingPrompt';

const LINKS = [
  { label: '$(star) Star on GitHub', detail: 'A star helps other developers find NGINX Config.', url: REPOSITORY_URL },
  { label: '$(issues) Report an issue', detail: 'Bugs, false positives and feature requests.', url: `${REPOSITORY_URL}/issues/new/choose` },
  { label: '$(comment-discussion) Discussions', detail: 'Questions and ideas.', url: `${REPOSITORY_URL}/discussions` },
];

export async function openProjectLinks(): Promise<void> {
  const picked = await window.showQuickPick(LINKS, { placeHolder: 'NGINX Config on GitHub' });
  if (picked) await env.openExternal(Uri.parse(picked.url));
}
