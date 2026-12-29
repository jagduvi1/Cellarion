import { render, screen } from '@testing-library/react';
import StructureBars from './StructureBars';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));

const steps = () => screen.getAllByRole('listitem').map((li) => [li.firstChild.textContent, li.querySelectorAll('.is-on').length]);

test('the assessed step where there is one, else the step named like the word', () => {
  render(<StructureBars profile={{ body: 'full', bodyLevel: 4, tannin: 'medium', acidity: 'high', acidityLevel: 5, sweetness: 'dry' }} />);
  expect(steps()).toEqual([
    ['somm.profile.structure.body.mediumPlus', 4],
    ['somm.profile.structure.tannin.medium', 3],
    ['somm.profile.structure.acidity.high', 5],
    ['somm.profile.value.dry', 1],
  ]);
  expect(document.querySelectorAll('.wp-bar[aria-hidden="true"]')).toHaveLength(4);
});

test('an axis that is not set, or no scale we know, draws nothing', () => {
  const { container } = render(<StructureBars profile={{ body: 'silky' }} />);
  expect(container).toBeEmptyDOMElement();
});
