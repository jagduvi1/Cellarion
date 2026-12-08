import React from 'react';
import { render } from '@testing-library/react';
import { SquarePen } from 'lucide-react';
import Icon, { ICON_SIZES } from './Icon';

describe('Icon', () => {
  it('draws the icon at the named size, in the text colour, hidden from screen readers', () => {
    const { container } = render(<Icon icon={SquarePen} size="sm" />);
    const svg = container.querySelector('svg');
    expect(svg.getAttribute('width')).toBe(String(ICON_SIZES.sm));
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.getAttribute('stroke-width')).toBe('2');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.classList.contains('icon')).toBe(true);
  });

  it('defaults to md and accepts a number', () => {
    const { container, rerender } = render(<Icon icon={SquarePen} />);
    expect(container.querySelector('svg').getAttribute('width')).toBe(String(ICON_SIZES.md));
    rerender(<Icon icon={SquarePen} size={22} />);
    expect(container.querySelector('svg').getAttribute('width')).toBe('22');
  });

  it('is named for screen readers when given a label', () => {
    const { getByRole } = render(<Icon icon={SquarePen} label="Edit" />);
    const svg = getByRole('img', { name: 'Edit' });
    expect(svg.getAttribute('aria-hidden')).toBeNull();
  });
});
