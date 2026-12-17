import { render, screen, fireEvent } from '@testing-library/react';
import ScanRegistryWines from './ScanRegistryWines';
import RegistryWineRow from './RegistryWineRow';

// Under a label scan on a self-hosted install: the shared registry's wines for
// the read label, each one pick away from being copied in. Nothing shows when
// the scan found none.
const t = (key, fallback) => fallback || key;
const item = { registryId: 'f'.repeat(24), name: 'Salmos', producer: 'Torres', country: 'Spain', region: 'Catalonia', type: 'red', grapes: ['Syrah'] };

const renderBlock = (props = {}) => {
  const onPick = vi.fn();
  const renderRow = (w) => (
    <RegistryWineRow
      key={w.registryId} item={w} onPick={onPick} adopting={false} t={t}
      badgeLabel="shared registry" pickLabel="Select" adoptingLabel="Copying…"
    />
  );
  render(<ScanRegistryWines items={[item]} renderRow={renderRow} title="In the shared registry" {...props} />);
  return onPick;
};

describe('ScanRegistryWines', () => {
  test('lists the registry wines under its title; picking one hands it to the page', () => {
    const onPick = renderBlock();
    expect(screen.getByText('In the shared registry')).toBeInTheDocument();
    expect(screen.getByText('Torres')).toBeInTheDocument();
    expect(screen.getByText('Syrah')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Salmos/ }));
    expect(onPick).toHaveBeenCalledWith(item);
  });

  test('a failed copy is said where it was tried', () => {
    renderBlock({ error: 'The shared registry could not be reached.' });
    expect(screen.getByText('The shared registry could not be reached.')).toBeInTheDocument();
  });

  test('renders nothing when the scan found no registry wine', () => {
    const { container } = render(<ScanRegistryWines items={[]} renderRow={() => null} title="x" />);
    expect(container).toBeEmptyDOMElement();
  });
});
