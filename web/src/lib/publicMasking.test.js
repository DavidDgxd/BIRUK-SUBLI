import { describe, expect, it } from 'vitest';
import { isCashQuery } from './publicMasking.js';

describe('isCashQuery (#237)', () => {
  it('recognises English and Filipino money words in any position or case', () => {
    for (const text of ['cash', 'lost money', 'Nawala ang PERA ko', 'barya sa jeep', '500 pesos', 'coin purse', 'Cash!', 'perang papel', 'nawalang salapi', 'kuarta', 'Kwarta ko']) {
      expect(isCashQuery(text)).toBe(true);
    }
  });

  it('ignores other searches and words that only contain a money word', () => {
    for (const text of ['', null, undefined, 'blue umbrella', 'cashmere scarf', 'moneybag keychain']) {
      expect(isCashQuery(text)).toBe(false);
    }
  });
});
