import { render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  return { useTranslation: () => ({ t }) };
});
vi.mock('../../utils/featureFlags', () => ({ useFeature: () => false }));
vi.mock('../BetaBadge', () => ({ default: () => null }));

const NewRackForm = (await import('./NewRackForm')).default;

function renderForm(type, typeConfig = {}) {
  return render(
    <NewRackForm
      newRack={{ name: '', type, rows: 3, cols: 2, typeConfig }}
      setNewRack={() => {}}
      onTypeChange={() => {}}
      onSubmit={(e) => e.preventDefault()}
      saving={false}
    />
  );
}

test('the form says a rack is a whole piece of furniture that holds many wines, whatever the type', () => {
  for (const type of ['grid', 'shelf', 'cabinet']) {
    const { unmount } = renderForm(type);
    expect(screen.getByText(/A rack is one piece of furniture/)).toBeInTheDocument();
    expect(screen.getByText(/one rack holds many different wines/)).toBeInTheDocument();
    unmount();
  }
});

test('an open shelf explains "bottles per cell" next to the field', () => {
  renderForm('shelf', { bottlesPerCell: 1 });
  const help = screen.getByText(/How many bottles share one place/);
  expect(help.closest('.form-group')).toHaveTextContent('Bottles per cell');
});

test('a type without bottles per cell does not show that help', () => {
  renderForm('grid');
  expect(screen.queryByText(/How many bottles share one place/)).toBeNull();
});
