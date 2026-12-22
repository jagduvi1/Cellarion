import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The sommelier's structure pickers on five steps: where each starts, and
// what a save sends. A picker the curator moved is saved as its step with the
// word beside it (the stored word where the step fits it, else the word the
// step reads as); one left where it started sends its word as it is, so
// saving the prose of a wine does not mark its structure as assessed on five
// steps.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k, a) => (a && typeof a === 'object' ? `${k}:${JSON.stringify(a)}` : k),
    i18n: { language: 'en' },
  }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch: 'apiFetch' }) }));
const updateSommWineProfile = vi.fn();
vi.mock('../api/somm', () => ({ updateSommWineProfile: (...args) => updateSommWineProfile(...args) }));

const { default: SommWineProfilePanel } = await import('./SommWineProfilePanel');

const PROFILE = {
  body: 'full', tannin: 'medium', tanninLevel: 4, acidity: 'medium', sweetness: 'off-dry',
  flavors: ['plum'], foodPairings: [], description: 'Dense.', source: 'ai',
};
const answer = (aiProfile) => ({ ok: true, json: async () => ({ aiProfile }) });
const open = (aiProfile = PROFILE) => {
  render(<SommWineProfilePanel wine={{ _id: 'w1', aiProfile }} />);
  fireEvent.click(screen.getByText('somm.profile.correctBtn'));
};
const picker = (axis) => screen.getByLabelText(`somm.profile.${axis}`);
const save = () => fireEvent.click(screen.getByText('somm.profile.saveBtn'));
const sent = () => updateSommWineProfile.mock.calls.at(-1)[2];

beforeEach(() => updateSommWineProfile.mockReset());

test('each picker offers the five steps and starts on the wine\'s level, or the step named like its word', () => {
  open();
  expect(picker('tannin').value).toBe('4'); // the stored level
  expect(picker('body').value).toBe('5'); // full
  expect(picker('acidity').value).toBe('3'); // medium
  expect(picker('sweetness').value).toBe('2'); // off-dry
  expect([...picker('tannin').options].map((o) => o.textContent)).toEqual([
    'somm.profile.unset',
    'somm.profile.value.low', 'somm.profile.value.mediumMinus', 'somm.profile.value.medium',
    'somm.profile.value.mediumPlus', 'somm.profile.value.high',
  ]);
  expect([...picker('sweetness').options].map((o) => o.value)).toEqual(['', '1', '2', '3', '4', '5']);
});

test('a picker the curator moved is saved as its step with its word; the others send their words', async () => {
  updateSommWineProfile.mockResolvedValue(answer({ ...PROFILE, acidity: 'high', acidityLevel: 5 }));
  open();
  fireEvent.change(picker('acidity'), { target: { value: '5' } });
  save();
  await waitFor(() => expect(updateSommWineProfile).toHaveBeenCalledTimes(1));
  expect(updateSommWineProfile).toHaveBeenCalledWith('apiFetch', 'w1', expect.any(Object));
  // The word travels with the step: the server reads a picked structure as a correction, as it always did.
  expect(sent()).toMatchObject({ acidity: 'high', acidityLevel: 5, body: 'full', tannin: 'medium', sweetness: 'off-dry' });
  // No level is sent for a picker nobody moved.
  expect(sent()).not.toHaveProperty('bodyLevel');
  expect(sent()).not.toHaveProperty('tanninLevel');
  expect(sent()).not.toHaveProperty('sweetnessLevel');
});

test('a step the stored word covers keeps that word; one it does not cover brings its own', async () => {
  updateSommWineProfile.mockResolvedValue(answer({ ...PROFILE, bodyLevel: 4, acidityLevel: 2, tannin: 'high', tanninLevel: 5 }));
  open();
  fireEvent.change(picker('body'), { target: { value: '4' } }); // full covers medium(+)
  fireEvent.change(picker('acidity'), { target: { value: '2' } }); // medium covers medium(-)
  fireEvent.change(picker('tannin'), { target: { value: '5' } }); // medium does not cover high
  fireEvent.change(picker('sweetness'), { target: { value: '1' } }); // off-dry does not cover dry
  save();
  await waitFor(() => expect(updateSommWineProfile).toHaveBeenCalledTimes(1));
  expect(sent()).toMatchObject({
    body: 'full', bodyLevel: 4,
    acidity: 'medium', acidityLevel: 2,
    tannin: 'high', tanninLevel: 5,
    sweetness: 'dry', sweetnessLevel: 1,
  });
});

test('a picker moved away and back is where it started: no level is sent for it', async () => {
  updateSommWineProfile.mockResolvedValue(answer(PROFILE));
  open();
  fireEvent.change(picker('body'), { target: { value: '3' } });
  fireEvent.change(picker('body'), { target: { value: '5' } });
  save();
  await waitFor(() => expect(updateSommWineProfile).toHaveBeenCalledTimes(1));
  expect(sent()).toMatchObject({ body: 'full' });
  expect(sent()).not.toHaveProperty('bodyLevel');
});

test('Cancel puts the form back: a picker moved before it is not sent by a later save', async () => {
  updateSommWineProfile.mockResolvedValue(answer(PROFILE));
  open();
  fireEvent.change(picker('body'), { target: { value: '2' } });
  fireEvent.click(screen.getByText('common.cancel'));
  fireEvent.click(screen.getByText('somm.profile.correctBtn'));
  expect(picker('body').value).toBe('5');
  save();
  await waitFor(() => expect(updateSommWineProfile).toHaveBeenCalledTimes(1));
  expect(sent()).toMatchObject({ body: 'full' });
  expect(sent()).not.toHaveProperty('bodyLevel');
});

test('a picker emptied clears the axis', async () => {
  updateSommWineProfile.mockResolvedValue(answer({ ...PROFILE, tannin: null, tanninLevel: null }));
  open();
  fireEvent.change(picker('tannin'), { target: { value: '' } });
  save();
  await waitFor(() => expect(updateSommWineProfile).toHaveBeenCalledTimes(1));
  expect(sent().tannin).toBeNull();
  expect(sent()).not.toHaveProperty('tanninLevel');
});

test('a wine with no profile sends nothing for an axis left unset', async () => {
  updateSommWineProfile.mockResolvedValue(answer({ body: 'light', bodyLevel: 1, description: 'Crisp.', source: 'curator' }));
  render(<SommWineProfilePanel wine={{ _id: 'w1', aiProfile: null }} />);
  fireEvent.click(screen.getByText('somm.profile.addBtn'));
  expect(picker('body').value).toBe('');
  fireEvent.change(picker('body'), { target: { value: '1' } });
  save();
  await waitFor(() => expect(updateSommWineProfile).toHaveBeenCalledTimes(1));
  expect(sent()).toMatchObject({ body: 'light', bodyLevel: 1, tannin: null, acidity: null, sweetness: null });
});

test('after a save the pickers follow the stored profile, and a second save sends words again', async () => {
  updateSommWineProfile.mockResolvedValue(answer({ ...PROFILE, body: 'full', bodyLevel: 4 }));
  open();
  fireEvent.change(picker('body'), { target: { value: '4' } });
  save();
  await waitFor(() => expect(screen.queryByText('somm.profile.saveBtn')).toBeNull());

  fireEvent.click(screen.getByText('somm.profile.correctBtn'));
  expect(picker('body').value).toBe('4');
  save();
  await waitFor(() => expect(updateSommWineProfile).toHaveBeenCalledTimes(2));
  expect(sent()).toMatchObject({ body: 'full' });
  expect(sent()).not.toHaveProperty('bodyLevel');
});
