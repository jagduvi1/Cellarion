import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import TastingProfileCard from './TastingProfileCard';
import WindowNote from './WindowNote';

const auth = { user: null };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const reader = (wineTexts) => { auth.user = { preferences: { wineTexts } }; };
const WINE = {
  _id: 'w1',
  aiProfile: { description: 'Deep and spicy.', flavors: ['plum'], foodPairings: ['lamb'], source: 'curator', localized: { lang: 'fr', description: 'Profond et épicé.' } },
};
const WINDOW = { status: 'reviewed', sommNotes: 'Drink within five years.', localized: { lang: 'fr', sommNotes: 'À boire dans les cinq ans.' } };

beforeEach(() => reader('translated'));

test('a tasting note opens in the reader\'s language, says so, and the original is a tap away and back', () => {
  render(<TastingProfileCard wine={WINE} />);
  expect(screen.getByText('Profond et épicé.').closest('[lang]').getAttribute('lang')).toBe('fr');
  expect(screen.queryByText('Deep and spicy.')).toBeNull();
  expect(screen.getByText(/Translated from English with AI\./)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show original' }));
  expect(screen.getByText('Deep and spicy.')).toBeTruthy();
  expect(screen.getByText(/The original English\./)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show translation' }));
  expect(screen.getByText('Profond et épicé.')).toBeTruthy();
});

test('what the copy does not carry stays as the profile has it', () => {
  render(<TastingProfileCard wine={WINE} />);
  expect(screen.getByText('plum')).toBeTruthy();
  expect(screen.getByText('lamb', { exact: false })).toBeTruthy();
});

test('without a translation there is the English and no line about it', () => {
  render(<><TastingProfileCard wine={{ ...WINE, aiProfile: { ...WINE.aiProfile, localized: undefined } }} /><WindowNote profile={{ ...WINDOW, localized: undefined }} /></>);
  expect(screen.getByText('Deep and spicy.')).toBeTruthy();
  expect(screen.getByText('Drink within five years.')).toBeTruthy();
  expect(screen.queryByText(/Translated from English/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Show/ })).toBeNull();
});

test('a member who chose the original in Settings reads the English first, with the translation a tap away', () => {
  reader('original');
  render(<WindowNote profile={WINDOW} />);
  expect(screen.getByText('Drink within five years.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show translation' }));
  expect(screen.getByText('À boire dans les cinq ans.').getAttribute('lang')).toBe('fr');
});

test('a drink window without a note shows nothing, also when a translation of an older one came along', () => {
  const { container } = render(<WindowNote profile={{ ...WINDOW, sommNotes: '' }} />);
  expect(container.textContent).toBe('');
});
