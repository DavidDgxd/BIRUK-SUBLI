/*
 * Caption suggestion helpers for staff intake (US-5, #212).
 *
 * The photo to describe is either a newly selected file, or the photo reused
 * from a pending self-report the officer picked (US-10). In both cases the
 * caption is only a starting point for the public Item Name — the private
 * verification notes are never auto-filled.
 */

/**
 * Private verification notes cap (issue 202). The notes are items.description; the
 * counter form, the self-report prefill and the submit_staff_custody RPC all
 * share this limit so a note is never silently accepted at one layer and
 * rejected at another.
 */
export const MAX_VERIFICATION_NOTES_LENGTH = 100;

/** The photo to caption. A newly picked file wins over a reused report URL. */
export function captionSource(photo) {
  if (photo?.file) return { file: photo.file };
  if (photo?.url) return { url: photo.url };
  return null;
}

/**
 * A suggestion may replace the Item Name only when the staffer has not written
 * anything yet: the field is empty, or still holds the last suggestion applied.
 * Prefilled report titles count as the staffer's own words and are kept.
 */
export function shouldApplyCaption(current, autoFilled) {
  const trimmed = String(current ?? '').trim();
  return !trimmed || trimmed === String(autoFilled ?? '');
}

/** Cap text at the last word that fits, never in the middle of a word. */
export function truncateAtWordBoundary(text, maxLength) {
  const clean = String(text ?? '').trim();
  if (maxLength <= 0) return '';
  if (clean.length <= maxLength) return clean;

  const window = clean.slice(0, maxLength + 1);
  const boundary = window.lastIndexOf(' ');
  if (boundary <= 0) return '';

  return window.slice(0, boundary).trimEnd();
}

/**
 * The caption saved with the item. Only an accepted, ready suggestion
 * qualifies; dismissing it, editing a different name over it or removing the
 * photo leaves it null. Callers pass the auto-filled-and-kept case
 * (`suggestionApplied`) as accepted too, so its full text still reaches the
 * announcement draft (#252 review).
 *
 * `fullText` is the untruncated caption, kept separate from `text` (which is
 * capped for the Item Name input) so a long caption still reaches
 * `items.ai_caption` and the announcement draft in full.
 */
export function captionForSubmission(suggestion, accepted) {
  if (!accepted || suggestion?.status !== 'ready') return null;
  return suggestion.fullText || suggestion.text || null;
}

/**
 * The caption outcome carried from intake to the announcement draft (#230).
 *
 * - `accepted`: the suggestion became the Item Name as offered — either the
 *   staffer pressed "Use this description", or the caption auto-filled the
 *   empty name and the staffer kept it unchanged.
 * - `edited`: accepted, then the staffer edited the Item Name. The accepted
 *   caption still reaches the draft; the edited name heads it.
 * - `dismissed`: the staffer dismissed the suggestion, or left a ready one
 *   unused by typing/editing a different name. The draft is built from
 *   staff input only and must not caption the photo again.
 * - `unavailable`: the caption request failed. The draft uses staff input
 *   only, without a second caption request for the same photo.
 * - `pending`: the caption request was still in flight at submit. Same
 *   staff-input-only draft, but no failure warning — it was just slow.
 */
export function captionOutcomeFor({
  suggestion,
  accepted = false,
  dismissed = false,
  title = '',
} = {}) {
  if (dismissed) return 'dismissed';
  if (accepted && suggestion?.status === 'ready') {
    return String(title ?? '').trim() === String(suggestion.text ?? '').trim()
      ? 'accepted'
      : 'edited';
  }
  if (suggestion?.status === 'ready') {
    // Auto-filled and kept unchanged counts as accepted, so the full caption
    // reaches the draft instead of only the shortened Item Name (#252 review).
    return String(title ?? '').trim() === String(suggestion.text ?? '').trim()
      ? 'accepted'
      : 'dismissed';
  }
  if (suggestion?.status === 'loading') return 'pending';
  return 'unavailable';
}
