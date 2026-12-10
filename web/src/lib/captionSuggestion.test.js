import { describe, expect, it } from 'vitest';
import {
  captionForSubmission,
  captionOutcomeFor,
  captionSource,
  shouldApplyCaption,
  truncateAtWordBoundary,
} from './captionSuggestion.js';

describe('captionSource', () => {
  it('captions a reused report photo by URL when no new file is picked', () => {
    const url = 'https://example.test/found-reports/original.webp';
    expect(captionSource({ file: null, url })).toEqual({ url });
  });

  it('prefers a replacement file over the reused report URL', () => {
    const file = new Blob(['photo'], { type: 'image/webp' });
    const photo = { file, url: 'https://example.test/original.webp' };
    expect(captionSource(photo)).toEqual({ file });
  });

  it('resets when the photo is removed or the selected report changes', () => {
    expect(captionSource(null)).toBeNull();
    expect(captionSource({ file: null, url: '' })).toBeNull();
    expect(
      captionSource({ url: 'https://example.test/first.webp' }),
    ).not.toEqual(captionSource({ url: 'https://example.test/second.webp' }));
  });
});

describe('shouldApplyCaption', () => {
  it('fills an empty or whitespace-only Item Name', () => {
    expect(shouldApplyCaption('', '')).toBe(true);
    expect(shouldApplyCaption('   ', 'A black umbrella.')).toBe(true);
  });

  it('replaces the previous suggestion', () => {
    expect(shouldApplyCaption('A black umbrella.', 'A black umbrella.')).toBe(
      true,
    );
  });

  it('never overwrites an Item Name the staffer typed or the report prefilled', () => {
    expect(shouldApplyCaption('Black wallet with a torn lining', '')).toBe(
      false,
    );
    expect(
      shouldApplyCaption('Black folding umbrella', 'A black umbrella.'),
    ).toBe(false);
  });
});

describe('truncateAtWordBoundary', () => {
  it('leaves text that already fits unchanged', () => {
    expect(truncateAtWordBoundary('A black umbrella.', 100)).toBe(
      'A black umbrella.',
    );
  });

  it('cuts at a space instead of through the next word', () => {
    expect(truncateAtWordBoundary('A black umbrella with a handle', 20)).toBe(
      'A black umbrella',
    );
  });

  it('returns nothing when no complete word fits', () => {
    expect(truncateAtWordBoundary('umbrella', 4)).toBe('');
  });
});

describe('captionForSubmission', () => {
  const ready = { status: 'ready', text: 'A black umbrella.' };

  it('submits an explicitly accepted suggestion', () => {
    expect(captionForSubmission(ready, true)).toBe('A black umbrella.');
  });

  it('submits the full caption, not the Item Name truncation', () => {
    const long = {
      status: 'ready',
      text: 'A long caption cut for the name field',
      fullText: 'A long caption cut for the name field, continuing at length.',
    };

    expect(captionForSubmission(long, true)).toBe(
      'A long caption cut for the name field, continuing at length.',
    );
  });

  it('does not submit a suggestion the staffer ignored', () => {
    expect(captionForSubmission(ready, false)).toBeNull();
  });

  // "Accept, then edit the name" is covered by the staff-intake-reused-caption
  // e2e, which submits the form and asserts p_ai_caption stays the accepted
  // suggestion while p_title carries the edit.

  it('does not submit after the suggestion is dismissed', () => {
    expect(captionForSubmission(null, false)).toBeNull();
  });

  it('does not submit after the photo is removed', () => {
    expect(captionForSubmission(null, false)).toBeNull();
    expect(captionForSubmission({ status: 'loading' }, true)).toBeNull();
  });
});

describe('captionOutcomeFor (#230)', () => {
  const ready = { status: 'ready', text: 'A black umbrella.' };

  it('reports accepted when the name still holds the suggestion', () => {
    expect(
      captionOutcomeFor({ suggestion: ready, accepted: true, title: 'A black umbrella.' }),
    ).toBe('accepted');
  });

  it('reports edited when an accepted name was changed', () => {
    expect(
      captionOutcomeFor({ suggestion: ready, accepted: true, title: 'Black umbrella, torn strap' }),
    ).toBe('edited');
  });

  it('reports dismissed, overriding an accepted flag', () => {
    expect(
      captionOutcomeFor({ suggestion: ready, accepted: true, dismissed: true, title: 'Black umbrella' }),
    ).toBe('dismissed');
    expect(captionOutcomeFor({ suggestion: null, dismissed: true })).toBe('dismissed');
  });

  it('treats a ready suggestion left unused for another name as dismissed', () => {
    expect(
      captionOutcomeFor({ suggestion: ready, accepted: false, title: 'Brown leather wallet' }),
    ).toBe('dismissed');
  });

  it('treats an auto-filled name kept unchanged as accepted (#252 review)', () => {
    expect(
      captionOutcomeFor({ suggestion: ready, accepted: false, title: 'A black umbrella.' }),
    ).toBe('accepted');
  });

  it('reports unavailable when the caption request failed', () => {
    expect(captionOutcomeFor({ suggestion: { status: 'error' } })).toBe('unavailable');
    expect(captionOutcomeFor({ suggestion: null })).toBe('unavailable');
    expect(captionOutcomeFor()).toBe('unavailable');
  });

  it('reports pending while the caption request is still in flight', () => {
    expect(captionOutcomeFor({ suggestion: { status: 'loading' } })).toBe('pending');
  });
});
