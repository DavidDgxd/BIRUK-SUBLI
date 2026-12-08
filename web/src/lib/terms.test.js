import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../context/StaffAuthContext.jsx', () => ({
  useStaffAuth: () => ({ status: 'unauthenticated', isAdmin: false }),
}));

import Terms from '../pages/Terms.jsx';
import {
  TERMS_ACKNOWLEDGEMENT_REQUIRED,
  TERMS_UPDATED_LABEL,
  TERMS_VERSION,
  termsAcknowledgementError,
} from './terms.js';

function renderTerms() {
  return renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(Terms)),
  );
}

describe('terms constants', () => {
  it('uses a date-based version', () => {
    expect(TERMS_VERSION).toBe('2026-12-08');
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('shows a readable last-updated date', () => {
    expect(TERMS_UPDATED_LABEL).toBe('8 December 2026');
  });
});

describe('US-39 intake acknowledgement gate', () => {
  it('requires the acknowledgement before an intake can proceed', () => {
    expect(termsAcknowledgementError(false)).toBe(
      TERMS_ACKNOWLEDGEMENT_REQUIRED,
    );
  });

  it('clears the gate once the acknowledgement is checked', () => {
    expect(termsAcknowledgementError(true)).toBe('');
  });
});

describe('terms page copy', () => {
  const html = renderTerms();

  it('names the office that received the item, not one fixed office', () => {
    expect(html).toContain('the office that receives it records');
    expect(html).toContain('the office that holds the item');
    expect(html).not.toContain('Security Office');
  });

  it('records staff at intake and release, with photos in the plural', () => {
    expect(html).toContain(
      'the name of the staff member who received or released the item',
    );
    expect(html).toContain('category and photos');
    expect(html).toContain('category, photos and the office holding it');
  });

  it('states the 30-day and 90-day holding rules', () => {
    expect(html).toContain('Office Circular D_SEC No. 05, s. 2025');
    expect(html).toContain('general items for 30 days');
    expect(html).toContain('wallets for 90 days');
    expect(html).toContain('donated, recycled or disposed of');
    expect(html).toContain('returned to the issuing authority');
    expect(html).toContain('perishables are disposed of right away');
  });

  it('states the cash rules without a ₱500 threshold', () => {
    expect(html).toContain('There is no minimum cash amount');
    expect(html).toContain('₱1,000 or more is flagged as high value');
    expect(html).toContain('six months after the date it was received');
    expect(html).toContain('Civil Code, Art. 719');
    expect(html).toContain('one-tenth (1/10)');
    expect(html).toContain('Civil Code, Art. 720');
    expect(html).not.toContain('₱500');
  });
});
