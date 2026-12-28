import { render, screen, fireEvent } from '@testing-library/react';
import Modal from './Modal';

describe('Modal', () => {
  test('renders children', () => {
    render(<Modal onClose={() => {}}>Hello content</Modal>);
    expect(screen.getByText('Hello content')).toBeInTheDocument();
  });

  test('renders title when provided', () => {
    render(<Modal title="Edit Wine" onClose={() => {}}>body</Modal>);
    expect(screen.getByRole('heading', { name: 'Edit Wine' })).toBeInTheDocument();
  });

  test('does not render an h2 when title is omitted', () => {
    render(<Modal onClose={() => {}}>body</Modal>);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  test('calls onClose when overlay is clicked', () => {
    const onClose = vi.fn();
    const { container } = render(<Modal onClose={onClose}>body</Modal>);
    const overlay = container.firstChild;
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('a press that starts inside the box and ends on the overlay does not close it', () => {
    // Selecting text in a field and releasing past the edge: the browser
    // reports that click on the overlay, and it used to throw away what had
    // been typed in the dialog.
    const onClose = vi.fn();
    const { container } = render(<Modal onClose={onClose}><textarea defaultValue="a long note" /></Modal>);
    fireEvent.pointerDown(screen.getByDisplayValue('a long note'));
    fireEvent.click(container.firstChild);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('a press that starts and ends on the overlay still closes it', () => {
    const onClose = vi.fn();
    const { container } = render(<Modal onClose={onClose}>body</Modal>);
    fireEvent.pointerDown(container.firstChild);
    fireEvent.click(container.firstChild);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('does not call onClose when modal box is clicked', () => {
    const onClose = vi.fn();
    render(<Modal onClose={onClose}>body</Modal>);
    fireEvent.click(screen.getByText('body'));
    expect(onClose).not.toHaveBeenCalled();
  });

  test('calls onClose when Escape is pressed', () => {
    const onClose = vi.fn();
    render(<Modal onClose={onClose}>body</Modal>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('Escape closes only the newest of two open dialogs', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const { rerender } = render(
      <Modal onClose={outer}>outer<Modal onClose={inner}>inner</Modal></Modal>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();

    // With the inner one closed, Escape reaches the outer one again.
    rerender(<Modal onClose={outer}>outer</Modal>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  // A click on text gives the focus to the box itself, which is no tab stop.
  test('with trapFocus, Tab goes round inside, also backwards from the box or from a message in it', () => {
    // jsdom has no layout: without this nothing counts as shown.
    const layout = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
    render(<Modal title="T" trapFocus><p tabIndex={-1}>Message</p><button>First</button><button>Last</button></Modal>);
    const tab = (from, shiftKey) => { from.focus(); fireEvent.keyDown(from, { key: 'Tab', shiftKey }); };

    for (const from of [screen.getByRole('dialog'), screen.getByText('Message'), screen.getByText('First')]) {
      tab(from, true);
      expect(screen.getByText('Last')).toHaveFocus();
    }
    tab(screen.getByText('Last'), false);
    expect(screen.getByText('First')).toHaveFocus();
    // Between two stops the browser moves the focus.
    tab(screen.getByText('Last'), true);
    expect(screen.getByText('Last')).toHaveFocus();
    layout.mockRestore();
  });

  test('exposes dialog semantics', () => {
    render(<Modal title="Edit Wine" onClose={() => {}}>body</Modal>);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby');
  });
});
