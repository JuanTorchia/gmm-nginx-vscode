import { env, ExtensionContext, Uri, window, workspace } from 'vscode';
import {
  applyAnswer,
  INITIAL_RATING_PROMPT_STATE,
  RatingPromptAnswer,
  RatingPromptState,
  recordUse,
  REPOSITORY_URL,
  reviewUrl,
  shouldPrompt,
} from './ratingPrompt';

const STATE_KEY = 'nginx.ratingPrompt';

const ANSWERS: Readonly<Record<string, RatingPromptAnswer>> = {
  Rate: 'rate',
  'Star on GitHub': 'star',
  Later: 'later',
  "Don't ask again": 'never',
};

/** Call after an nginx file was validated. */
export type SuccessfulUseListener = () => void;

/**
 * Counts days with a validated nginx file and, after a couple of weeks of use, occasionally asks
 * for a rating or a GitHub star. No network access other than opening the browser on a click.
 */
export function createRatingPrompt(context: ExtensionContext): SuccessfulUseListener {
  const isFirstSession = readState(context).firstUseAt === undefined;
  let promptedThisSession = false;

  const onSuccessfulUse = async (): Promise<void> => {
    const now = new Date();
    const previous = readState(context);
    const state = recordUse(previous, now);
    if (state === previous) return;
    await context.globalState.update(STATE_KEY, state);

    if (!isEnabled() || !shouldPrompt(state, { isFirstSession, promptedThisSession }, now)) return;
    promptedThisSession = true;
    await showPrompt(context);
  };

  return () => {
    onSuccessfulUse().catch(() => undefined);
  };
}

async function showPrompt(context: ExtensionContext): Promise<void> {
  const selected = await window.showInformationMessage(
    'Is NGINX Config useful to you? A rating or a GitHub star helps other developers find it.',
    ...Object.keys(ANSWERS)
  );
  const answer = selected === undefined ? undefined : ANSWERS[selected];
  await context.globalState.update(STATE_KEY, applyAnswer(readState(context), answer, new Date()));

  if (answer === 'rate') {
    const { publisher, name } = context.extension.packageJSON as { publisher: string; name: string };
    await env.openExternal(Uri.parse(reviewUrl(env.appName, publisher, name)));
  } else if (answer === 'star') {
    await env.openExternal(Uri.parse(REPOSITORY_URL));
  }
}

function readState(context: ExtensionContext): RatingPromptState {
  return context.globalState.get<RatingPromptState>(STATE_KEY, INITIAL_RATING_PROMPT_STATE);
}

function isEnabled(): boolean {
  return workspace.getConfiguration('nginx').get<boolean>('ratingPrompt.enabled', true);
}
