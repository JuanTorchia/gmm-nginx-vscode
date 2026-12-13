import {
  applyAnswer,
  INITIAL_RATING_PROMPT_STATE,
  MAX_PROMPTS,
  MIN_DAYS_SINCE_FIRST_USE,
  MIN_USE_DAYS,
  RatingPromptState,
  recordUse,
  reviewUrl,
  shouldPrompt,
  SNOOZE_DAYS,
} from '../../client/src/ratingPrompt';

const DAY_MS = 24 * 60 * 60 * 1000;
const START = new Date(2026, 0, 1, 12);
const LATER_SESSION = { isFirstSession: false, promptedThisSession: false };
const day = (n: number): Date => new Date(START.getTime() + n * DAY_MS);

function usedOnDays(days: number[]): RatingPromptState {
  return days.reduce((state, n) => recordUse(state, day(n)), INITIAL_RATING_PROMPT_STATE);
}

const eligible = usedOnDays([0, 1, 2, 3, MIN_DAYS_SINCE_FIRST_USE]);

describe('rating prompt policy', () => {
  it('counts each calendar day once and returns the same state for a repeated day', () => {
    const state = recordUse(INITIAL_RATING_PROMPT_STATE, START);
    expect(recordUse(state, new Date(START.getTime() + 60_000))).toBe(state);
    expect(recordUse(state, day(1)).useDays).toBe(2);
    expect(recordUse(state, day(1)).firstUseAt).toBe(START.getTime());
  });

  it('asks after enough days of use and enough elapsed time', () => {
    expect(eligible.useDays).toBe(MIN_USE_DAYS);
    expect(shouldPrompt(eligible, LATER_SESSION, day(MIN_DAYS_SINCE_FIRST_USE))).toBe(true);
  });

  it('never asks in the first session or twice in one session', () => {
    const now = day(MIN_DAYS_SINCE_FIRST_USE);
    expect(shouldPrompt(eligible, { isFirstSession: true, promptedThisSession: false }, now)).toBe(false);
    expect(shouldPrompt(eligible, { isFirstSession: false, promptedThisSession: true }, now)).toBe(false);
  });

  it('waits for enough days of use', () => {
    const state = usedOnDays([0, 1, 2, MIN_DAYS_SINCE_FIRST_USE]);
    expect(shouldPrompt(state, LATER_SESSION, day(MIN_DAYS_SINCE_FIRST_USE))).toBe(false);
  });

  it('waits until the first use is old enough', () => {
    const state = usedOnDays([0, 1, 2, 3, 4]);
    expect(shouldPrompt(state, LATER_SESSION, day(MIN_DAYS_SINCE_FIRST_USE - 1))).toBe(false);
  });

  it.each(['rate', 'star', 'never'] as const)('stops asking after "%s"', (answer) => {
    const state = applyAnswer(eligible, answer, day(MIN_DAYS_SINCE_FIRST_USE));
    expect(state.done).toBe(true);
    expect(shouldPrompt(state, LATER_SESSION, day(365))).toBe(false);
  });

  it.each(['later', undefined] as const)('snoozes after %s, then asks again until the limit', (answer) => {
    const shownAt = MIN_DAYS_SINCE_FIRST_USE;
    const snoozed = applyAnswer(eligible, answer, day(shownAt));
    expect(snoozed.done).toBe(false);
    expect(shouldPrompt(snoozed, LATER_SESSION, day(shownAt + SNOOZE_DAYS - 1))).toBe(false);
    expect(shouldPrompt(snoozed, LATER_SESSION, day(shownAt + SNOOZE_DAYS))).toBe(true);

    let state = snoozed;
    for (let i = 1; i < MAX_PROMPTS; i += 1) state = applyAnswer(state, answer, day(shownAt + SNOOZE_DAYS * i));
    expect(shouldPrompt(state, LATER_SESSION, day(1000))).toBe(false);
  });

  it('links the rating to the registry the editor installs from', () => {
    expect(reviewUrl('Visual Studio Code', 'gmm', 'gmm-nginx-vscode')).toBe(
      'https://marketplace.visualstudio.com/items?itemName=gmm.gmm-nginx-vscode&ssr=false#review-details'
    );
    expect(reviewUrl('Visual Studio Code - Insiders', 'gmm', 'gmm-nginx-vscode')).toContain('marketplace.visualstudio.com');
    for (const fork of ['VSCodium', 'Cursor', 'Windsurf', 'Eclipse Theia']) {
      expect(reviewUrl(fork, 'gmm', 'gmm-nginx-vscode')).toBe('https://open-vsx.org/extension/gmm/gmm-nginx-vscode/reviews');
    }
  });
});
