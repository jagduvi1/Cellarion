import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The draft editor's Type: an untyped draft stays untyped (never saved as
// red), "Other (not wine)" files the draft under Other as category "other",
// and a draft in Other opens on Other and goes back to wine with a type.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('./Modal', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../api/wineDrafts', () => ({ updateWineDraft: vi.fn() }));

const { updateWineDraft } = await import('../api/wineDrafts');
const { default: DraftWineEditModal } = await import('./DraftWineEditModal');

const DRAFT = { _id: 'w1', name: 'Traubensaft', producer: 'Hermen', country: { name: 'Germany' }, grapes: [] };

beforeEach(() => {
  vi.clearAllMocks();
  updateWineDraft.mockResolvedValue({ ok: true, json: async () => ({ draft: { _id: 'w1' } }) });
});

const open = (wine) => render(<DraftWineEditModal apiFetch="api" wine={wine} onClose={() => {}} onSaved={() => {}} />);
const typeSelect = () => document.getElementById('dw-type');
const save = async () => {
  fireEvent.click(screen.getByText('common.save'));
  await waitFor(() => expect(updateWineDraft).toHaveBeenCalled());
  return updateWineDraft.mock.calls[0][2];
};

test('an untyped draft opens as Unknown and a name edit does not type it red', async () => {
  open({ ...DRAFT, type: null });
  expect(typeSelect().value).toBe('');
  fireEvent.change(document.getElementById('dw-name'), { target: { value: 'Traubensaft rot' } });
  expect(await save()).toEqual({ name: 'Traubensaft rot' });
});

test('"Other (not wine)" sends category other, without type or colour', async () => {
  open({ ...DRAFT, type: 'sparkling', colour: 'rosé' });
  fireEvent.change(typeSelect(), { target: { value: 'other' } });
  expect(screen.getByText('addBottle.typeOtherHint')).toBeInTheDocument();
  expect(await save()).toEqual({ category: 'other' });
});

test('a draft in Other opens on Other; choosing a wine type sends the type', async () => {
  open({ ...DRAFT, type: null, nonWine: true });
  expect(typeSelect().value).toBe('other');
  // Unknown is only offered to a draft that has no type yet.
  expect(screen.queryByText('common.unknown')).not.toBeInTheDocument();
  fireEvent.change(typeSelect(), { target: { value: 'white' } });
  expect(await save()).toEqual({ type: 'white' });
});
