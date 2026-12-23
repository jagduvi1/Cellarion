import { render, screen } from '@testing-library/react';

// The real i18n is not initialised in tests: `t(key, fallback)` hands the
// fallback back untouched. Interpolate it here so a fallback with a
// variable ("{{vintage}} label") reads as it would in the app.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback, vars) => {
      const text = typeof fallback === 'string' ? fallback : key;
      const values = vars || (typeof fallback === 'object' && fallback ? fallback : {});
      return text.replace(/\{\{(\w+)\}\}/g, (_, k) => (values[k] != null ? String(values[k]) : `{{${k}}}`));
    },
  }),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ apiFetch: () => {} }),
}));

const { default: ImageCarousel } = await import('./ImageCarousel');

// An admin-rejected photo (files deleted, both URLs nulled) must not throw
// here: `src.startsWith` on null would let the page-level ErrorBoundary
// replace the whole bottle page with "Something went wrong".
describe('ImageCarousel and a row with no URL', () => {
  test('renders an empty frame instead of throwing', () => {
    const images = [{ _id: 'dead', processedUrl: null, originalUrl: null, status: 'rejected' }];
    expect(() => render(<ImageCarousel images={images} />)).not.toThrow();
    expect(document.querySelector('img')).toBeNull();
  });

  test('a real row still renders its image', async () => {
    render(<ImageCarousel images={[{ _id: 'live', processedUrl: '/api/uploads/processed/live.png', originalUrl: null }]} />);
    const img = await screen.findByRole('img');
    expect(img.getAttribute('src')).toContain('/api/uploads/processed/live.png');
  });
});

// Discussion #1227: the owner could not tell whether a photo was still
// waiting for review or already published. Their own photo now says so.
describe('ImageCarousel state pill', () => {
  test('the owner sees the review state of their own photo; a published one says so', () => {
    const { rerender } = render(<ImageCarousel images={[{ _id: 'a', processedUrl: '/api/uploads/processed/a.png', status: 'processed', mine: true }]} />);
    expect(screen.getByRole('status').textContent).toBe('Awaiting review');
    rerender(<ImageCarousel images={[{ _id: 'a', processedUrl: '/api/uploads/processed/a.png', status: 'approved', mine: true }]} />);
    expect(screen.getByRole('status').textContent).toBe('Published');
  });

  test("someone else's published photo carries no pill", () => {
    render(<ImageCarousel images={[{ _id: 'b', processedUrl: '/api/uploads/processed/b.png', status: 'approved', mine: false }]} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

// A wine-level photo of ANOTHER vintage names its
// year on the slide, so a 2016 bottle showing the 2015 label says so.
describe('ImageCarousel vintage tag', () => {
  test('a photo of another year is tagged; the bottle\'s own year and untagged photos are not', () => {
    const { rerender } = render(<ImageCarousel vintage="2016" images={[{ _id: 'a', processedUrl: '/api/uploads/processed/a.png', vintage: '2015' }]} />);
    expect(screen.getByRole('note').textContent).toBe('2015 label');
    rerender(<ImageCarousel vintage="2016" images={[{ _id: 'b', processedUrl: '/api/uploads/processed/b.png', vintage: '2016' }]} />);
    expect(screen.queryByRole('note')).toBeNull();
    rerender(<ImageCarousel vintage="2016" images={[{ _id: 'c', processedUrl: '/api/uploads/processed/c.png' }]} />);
    expect(screen.queryByRole('note')).toBeNull();
    rerender(<ImageCarousel images={[{ _id: 'a', processedUrl: '/api/uploads/processed/a.png', vintage: '2015' }]} />);
    expect(screen.queryByRole('note')).toBeNull(); // no bottle vintage to compare with
  });
});

// On the vintage page (no default star) the report flag takes the corner
// itself, rather than keeping the star's room free on top of the "Published" pill.
describe('ImageCarousel report / delete control', () => {
  const photo = [{ _id: 'a', processedUrl: '/api/uploads/processed/a.png', status: 'approved', mine: true, assignedToWine: true }];

  test('takes the corner when there is no default star', () => {
    render(<ImageCarousel images={photo} onReport={() => {}} />);
    expect(screen.getByLabelText('Report this photo')).toHaveClass('carousel-action-btn--corner');
  });

  test('stays left of the default star when there is one', () => {
    render(<ImageCarousel images={photo} onReport={() => {}} onSetDefault={() => {}} />);
    expect(screen.getByLabelText('Report this photo')).not.toHaveClass('carousel-action-btn--corner');
  });
});

// The label close-up a card shows in the label view is adjusted from the photo
// itself: on the viewer's own photos and on every published one, and on any
// photo for a curator.
describe('ImageCarousel label close-up control', () => {
  const photo = (over = {}) => ({ _id: 'p', processedUrl: '/api/uploads/processed/p.webp', originalUrl: null, status: 'approved', ...over });
  const button = () => screen.queryByRole('button', { name: 'imageCarousel.adjustLabel' });

  test('is offered on your own processed photo and opens the editor for it', () => {
    const onAdjustLabel = vi.fn();
    render(<ImageCarousel images={[photo({ mine: true })]} onAdjustLabel={onAdjustLabel} />);
    button().click();
    expect(onAdjustLabel).toHaveBeenCalledWith(expect.objectContaining({ _id: 'p' }));
  });

  test('is offered on anyone\'s published photo, the wine\'s picture included', () => {
    render(<ImageCarousel images={[photo({ mine: false, visibility: 'public', assignedToWine: true })]} onAdjustLabel={() => {}} />);
    expect(button()).not.toBeNull();
  });

  test('not on someone else\'s private photo, a photo still being processed, or a label scan', () => {
    const { rerender } = render(<ImageCarousel images={[photo({ mine: false, visibility: 'private' })]} onAdjustLabel={() => {}} />);
    expect(button()).toBeNull();
    rerender(<ImageCarousel images={[photo({ mine: true, processedUrl: null, originalUrl: '/api/uploads/originals/o.jpg', status: 'uploaded' })]} onAdjustLabel={() => {}} />);
    expect(button()).toBeNull();
    rerender(<ImageCarousel images={[photo({ mine: true, kind: 'label-scan' })]} onAdjustLabel={() => {}} />);
    expect(button()).toBeNull();
  });

  test('a curator gets it on anyone\'s photo', () => {
    render(<ImageCarousel images={[photo({ mine: false })]} onAdjustLabel={() => {}} canCurate />);
    expect(button()).not.toBeNull();
  });
});

// Front / back label: a chip on the viewer's own photo names the side it shows;
// a tap asks for the other one. A back label is never the bottle's picture on
// the cards.
describe('ImageCarousel front / back label chip', () => {
  const photo = (over = {}) => ({ _id: 'p', processedUrl: '/api/uploads/processed/p.webp', originalUrl: null, status: 'approved', ...over });

  test('on your own front photo it reads Front, and a tap asks for the back label', () => {
    const onSetSide = vi.fn();
    render(<ImageCarousel images={[photo({ mine: true, side: 'front' })]} onSetSide={onSetSide} />);
    const chip = screen.getByRole('button', { name: 'imageCarousel.sideFrontAction' });
    expect(chip.textContent).toBe('imageCarousel.sideFront');
    chip.click();
    expect(onSetSide).toHaveBeenCalledWith(expect.objectContaining({ _id: 'p' }), 'back');
  });

  test('a back label reads Back label, and a tap asks for the front', () => {
    const onSetSide = vi.fn();
    render(<ImageCarousel images={[photo({ mine: true, side: 'back' })]} onSetSide={onSetSide} />);
    const chip = screen.getByRole('button', { name: 'imageCarousel.sideBackAction' });
    expect(chip.textContent).toBe('imageCarousel.sideBack');
    chip.click();
    expect(onSetSide).toHaveBeenCalledWith(expect.objectContaining({ _id: 'p' }), 'front');
  });

  test('not on someone else\'s photo or a label scan', () => {
    const chip = () => screen.queryByRole('button', { name: /imageCarousel\.side/ });
    const { rerender } = render(<ImageCarousel images={[photo({ mine: false })]} onSetSide={() => {}} />);
    expect(chip()).toBeNull();
    rerender(<ImageCarousel images={[photo({ mine: true, kind: 'label-scan' })]} onSetSide={() => {}} />);
    expect(chip()).toBeNull();
  });
});
