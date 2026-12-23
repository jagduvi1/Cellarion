import { createRequire } from 'node:module';
import en from '../locales/en/translation.json';
import { betaFeatureText } from './betaFeatures';

// Every flag the server knows has its words here: a flag that enters beta is
// announced to the early-access members and listed in Settings by these three
// texts, and a missing one shows the bare key with nothing under it.

// createRequire loads the backend's CommonJS outside Vite's transform pipeline.
const { FEATURE_KEYS } = createRequire(import.meta.url)('../../../backend/src/config/featureFlags.js');

// The English file alone: a key that only exists as an inline fallback gives
// translators nothing to translate.
const t = (key) => key.split('.').reduce((node, part) => node?.[part], en);

test.each(FEATURE_KEYS)('%s has an English name, description and place', (key) => {
  const text = betaFeatureText(t, key);
  expect(text).toEqual({
    name: en.earlyAccess.features[key]?.name,
    description: en.earlyAccess.features[key]?.description,
    where: en.earlyAccess.features[key]?.where,
  });
  for (const part of Object.values(text)) expect(part).toMatch(/\S/);
});
