import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
const mockApiFetch = vi.fn();
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch: mockApiFetch }) }));
vi.mock('./AuthImage', () => ({ default: ({ alt }) => <img alt={alt} /> }));
// The mock shows whether the dialog can be closed right now.
vi.mock('./Modal', () => ({ default: ({ title, children, onClose }) => <div role="dialog" aria-label={title} data-closable={onClose ? 'yes' : 'no'}>{children}</div> }));

const { default: LabelCropEditor, moveBox, tidyBox } = await import('./LabelCropEditor');

const IMAGE = { _id: 'i1', processedUrl: '/api/uploads/processed/p.webp', label: { box: { x: 0.1, y: 0.5, w: 0.8, h: 0.3 }, url: '/api/uploads/labels/l.webp', source: 'auto' } };
const answer = (label) => ({ ok: true, status: 200, json: async () => ({ label }) });
const sentBody = () => JSON.parse(mockApiFetch.mock.calls[0][1].body);

describe('moveBox', () => {
  const box = { x: 0.2, y: 0.4, w: 0.6, h: 0.3 };
  test('moves the frame and keeps it inside the photo', () => {
    const moved = moveBox(box, 'move', 0.1, -0.1);
    expect(moved.x).toBeCloseTo(0.3);
    expect(moved.y).toBeCloseTo(0.3);
    expect(moveBox(box, 'move', 0.9, 0.9)).toEqual({ x: 0.4, y: 0.7, w: 0.6, h: 0.3 });
  });
  test('a corner resizes from its own edges, never below the smallest frame', () => {
    expect(moveBox(box, 'se', 0.1, 0.1)).toMatchObject({ x: 0.2, y: 0.4 });
    const shrunk = moveBox(box, 'nw', 0.9, 0.9);
    expect(shrunk.w).toBeCloseTo(0.05);
    expect(shrunk.h).toBeCloseTo(0.05);
    const grown = moveBox(box, 'nw', -0.5, -0.5);
    expect(grown).toMatchObject({ x: 0, y: 0 });
    expect(grown.w).toBeCloseTo(0.8);
    expect(grown.h).toBeCloseTo(0.7);
  });
  test('a frame pulled to its smallest from the left or the top is never a hair under it', () => {
    const shrunk = moveBox(box, 'nw', 0.9, 0.9);
    expect(shrunk.w).toBeGreaterThanOrEqual(0.05);
    expect(shrunk.h).toBeGreaterThanOrEqual(0.05);
  });
});

describe('tidyBox', () => {
  test('sends four decimals, inside the photo, each side at least the smallest frame', () => {
    expect(tidyBox({ x: 0.123456, y: 0.5, w: 0.33333333, h: 0.2 })).toEqual({ x: 0.1234, y: 0.5, w: 0.3333, h: 0.2 });
    expect(tidyBox({ x: 0.95, y: 0.95, w: 0.0499999999, h: 0.05000001 })).toEqual({ x: 0.95, y: 0.95, w: 0.05, h: 0.05 });
    const edge = tidyBox({ x: 0.33335, y: 0, w: 0.66665, h: 1 });
    expect(edge.x + edge.w).toBeLessThanOrEqual(1);
  });
});

describe('LabelCropEditor', () => {
  beforeEach(() => mockApiFetch.mockReset());

  test('saves the frame where it was put; arrow keys move it', async () => {
    const onSaved = vi.fn();
    mockApiFetch.mockResolvedValue(answer({ box: { x: 0.11, y: 0.5, w: 0.8, h: 0.3 }, url: '/u', source: 'manual' }));
    render(<LabelCropEditor image={IMAGE} onClose={() => {}} onSaved={onSaved} />);
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight' });
    fireEvent.click(screen.getByRole('button', { name: 'labelCrop.save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mockApiFetch.mock.calls[0][0]).toBe('/api/images/i1/label');
    expect(mockApiFetch.mock.calls[0][1].method).toBe('PUT');
    expect(sentBody().box.x).toBeCloseTo(0.11);
    expect(onSaved).toHaveBeenCalledWith({ box: { x: 0.11, y: 0.5, w: 0.8, h: 0.3 }, url: '/u', source: 'manual' }, 'i1');
  });

  test('says that a change shows for everyone on a published photo, and only there', () => {
    const { rerender } = render(<LabelCropEditor image={{ ...IMAGE, status: 'approved', visibility: 'public' }} onClose={() => {}} onSaved={() => {}} />);
    expect(screen.getByText('labelCrop.forEveryone')).toBeInTheDocument();
    for (const own of [{ status: 'approved', visibility: 'private' }, { status: 'processed', visibility: 'public' }]) {
      rerender(<LabelCropEditor image={{ ...IMAGE, ...own }} onClose={() => {}} onSaved={() => {}} />);
      expect(screen.queryByText('labelCrop.forEveryone')).toBeNull();
    }
  });

  test('the dialog cannot be closed while a save runs', async () => {
    let finish;
    mockApiFetch.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<LabelCropEditor image={IMAGE} onClose={() => {}} onSaved={() => {}} />);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-closable', 'yes');
    fireEvent.click(screen.getByRole('button', { name: 'labelCrop.save' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAttribute('data-closable', 'no'));
    finish(answer({ box: null, url: null, source: 'manual' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAttribute('data-closable', 'yes'));
  });

  test('"whole bottle" and "find it automatically" send their own bodies', async () => {
    mockApiFetch.mockResolvedValue(answer({ box: null, url: null, source: 'manual' }));
    render(<LabelCropEditor image={IMAGE} onClose={() => {}} onSaved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'labelCrop.whole' }));
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).toEqual({ box: null });
    fireEvent.click(screen.getByRole('button', { name: 'labelCrop.auto' }));
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(mockApiFetch.mock.calls[1][1].body)).toEqual({ auto: true });
  });

  test('a refusal is shown and nothing is handed back', async () => {
    const onSaved = vi.fn();
    mockApiFetch.mockResolvedValue({ ok: false, status: 409, headers: { get: () => null }, json: async () => ({ error: 'The photo changed meanwhile — reload it and try again.' }) });
    render(<LabelCropEditor image={IMAGE} onClose={() => {}} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'labelCrop.save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed meanwhile/);
    expect(onSaved).not.toHaveBeenCalled();
  });
});
