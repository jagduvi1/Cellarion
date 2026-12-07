import { describe, it, expect } from 'vitest';
import { grapeColorLabel } from './grapeColor';

const t = (key) => `t:${key}`;

describe('grapeColorLabel', () => {
  it('translates the two stored grape colours', () => {
    expect(grapeColorLabel(t, 'Red')).toBe('t:grapeColor.red');
    expect(grapeColorLabel(t, 'White')).toBe('t:grapeColor.white');
  });

  it('passes any other label through unchanged', () => {
    expect(grapeColorLabel(t, 'Vineyard rank')).toBe('Vineyard rank');
    expect(grapeColorLabel(t, null)).toBe(null);
  });
});
