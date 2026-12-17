import { REQUEST_STATUS_KEYS, IMAGE_STATUS_KEYS, statusLabel } from './statusLabels';
import en from '../locales/en/translation.json';

const lookup = (key) => key.split('.').reduce((o, k) => (o ? o[k] : undefined), en);

describe('statusLabels', () => {
  it('every status key has an English string', () => {
    for (const key of [...Object.values(REQUEST_STATUS_KEYS), ...Object.values(IMAGE_STATUS_KEYS)]) {
      expect(typeof lookup(key)).toBe('string');
    }
  });

  it('names a known status and shows an unknown code as it is', () => {
    const t = (k) => `t:${k}`;
    expect(statusLabel(REQUEST_STATUS_KEYS, 'pending', t)).toBe('t:wineRequests.statusPending');
    expect(statusLabel(IMAGE_STATUS_KEYS, 'archived', t)).toBe('archived');
  });
});
