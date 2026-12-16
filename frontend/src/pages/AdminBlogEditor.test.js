/**
 * The admin blog editor could not open ANY existing post.
 *
 * loadPost was a useCallback listing `editor` as a dependency, and TipTap's
 * useEditor hands back a fresh reference on re-render — so every state update
 * the load caused produced a new callback, re-ran the effect and refetched, in
 * a tight loop (221 requests in 1.2 s here) until a call landed on a replaced
 * editor instance and threw. The user saw "Failed to load post." and a
 * spinner that never ended.
 *
 * These tests pin the contract: the post is fetched ONCE, its fields land in
 * the form, and nothing alerts.
 */
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest';
import AdminBlogEditor from './AdminBlogEditor';

const POST = {
  _id: '6aa9257367c260237d47185d',
  title: 'Your wine fridge is not a grid',
  slug: 'wine-cabinets-in-cellarion',
  excerpt: 'A wine fridge is not a rectangle of slots.',
  coverImage: '',
  tags: ['racks', 'wine cabinet'],
  status: 'draft',
  metaTitle: 'Wine cabinets in Cellarion',
  metaDescription: 'Short description.',
  content: '<p><strong>In short:</strong> a cabinet.</p><h2>How it works</h2><ul><li>Shelves.</li></ul>',
  author: { username: 'jagduvi' },
};

const navigate = vi.fn();
// Stable, like the real AuthContext's apiFetch (useCallback with []).
const apiFetch = vi.fn();
const auth = { apiFetch };

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: POST._id }),
  useNavigate: () => navigate,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../utils/apiJson', () => ({ apiJson: vi.fn() }));

describe('AdminBlogEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ post: POST }) });
    vi.spyOn(window, 'alert').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  test('opens an existing post: fetched once, fields populated, no alert', async () => {
    render(<AdminBlogEditor />);

    await waitFor(() => expect(screen.getByDisplayValue(POST.title)).toBeInTheDocument());
    expect(screen.getByDisplayValue(POST.excerpt)).toBeInTheDocument();
    expect(screen.getByDisplayValue('racks, wine cabinet')).toBeInTheDocument();
    expect(screen.getByDisplayValue(POST.metaTitle)).toBeInTheDocument();

    // The regression: one render pass, one request. Allow a little slack for
    // React's double-invoked effects in development mode, but nothing like a loop.
    await new Promise((r) => setTimeout(r, 300));
    expect(apiFetch.mock.calls.length).toBeLessThanOrEqual(2);
    expect(apiFetch).toHaveBeenCalledWith(`/api/blog/admin/posts/${POST._id}`);
    expect(window.alert).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  // StarterKit brings Link and Underline itself; adding them again registered
  // each twice, and TipTap warns that the result is not defined.
  test('every editor extension is registered once, and a link keeps the set-up of this editor', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    apiFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ post: { ...POST, content: '<p>See <a href="https://example.com/x">the source</a> and <u>this</u>.</p>' } }) });
    const { container } = render(<AdminBlogEditor />);

    await waitFor(() => expect(container.querySelector('.ProseMirror a')).not.toBeNull());
    expect(warn.mock.calls.map((c) => String(c[0])).filter((m) => /Duplicate extension names/.test(m))).toEqual([]);
    const link = container.querySelector('.ProseMirror a');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(container.querySelector('.ProseMirror u')).not.toBeNull();
  });

  test('a translation opens with its language and original and saves them back; the originals list waits until asked for', async () => {
    const ORIGINAL = { _id: '6aa9257367c260237d471800', title: 'Drink windows explained', slug: 'drink-windows', language: 'en' };
    apiFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ post: { ...POST, language: 'sv', translationOf: ORIGINAL } }) });
    render(<AdminBlogEditor />);

    await waitFor(() => expect(screen.getByLabelText('blog.editor.language')).toHaveValue('sv'));
    expect(screen.getByLabelText('blog.editor.translationOf')).toHaveValue(ORIGINAL._id);
    // Opening a post is still one request: the list of originals loads when the Language section opens.
    expect(apiFetch.mock.calls.map((c) => c[0])).not.toContain('/api/blog/admin/originals');

    fireEvent.click(screen.getByText('blog.editor.saveDraft'));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(true));
    const body = JSON.parse(apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')[1].body);
    expect(body).toMatchObject({ language: 'sv', translationOf: ORIGINAL._id });
  });

  test('an original saves as one: no translationOf', async () => {
    render(<AdminBlogEditor />);
    await waitFor(() => expect(screen.getByLabelText('blog.editor.language')).toHaveValue('en'));
    fireEvent.click(screen.getByText('blog.editor.saveDraft'));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(true));
    const body = JSON.parse(apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')[1].body);
    expect(body).toMatchObject({ language: 'en', translationOf: null });
  });

  // TipTap 3 does not re-render on each transaction by default, so the toolbar
  // kept the state it had when the page last re-rendered for another reason.
  test('the toolbar follows the editor: link tools follow the cursor, redo turns on after an undo', async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ post: { ...POST, content: '<p>Plain text, then <a href="https://example.com/x">a link</a>.</p>' } }) });
    const { container } = render(<AdminBlogEditor />);
    await waitFor(() => expect(container.querySelector('.ProseMirror a')).not.toBeNull());
    const editor = container.querySelector('.ProseMirror').editor;
    const redo = screen.getByTitle('Redo');
    const linkButton = screen.getByTitle('Add link');

    act(() => { editor.commands.setTextSelection(3); });
    await waitFor(() => expect(linkButton).not.toHaveClass('active'));
    expect(screen.queryByTitle('Remove link')).toBeNull();

    // Document positions start one before the text, at the paragraph.
    act(() => { editor.commands.setTextSelection(editor.getText().indexOf('a link') + 3); });
    await waitFor(() => expect(linkButton).toHaveClass('active'));
    expect(screen.getByTitle('Remove link')).toBeInTheDocument();

    expect(redo).toBeDisabled();
    act(() => { editor.chain().focus('end').insertContent(' More.').run(); });
    act(() => { editor.commands.undo(); });
    await waitFor(() => expect(redo).toBeEnabled());
  });

  test('an error response alerts once and returns to the list, instead of looping', async () => {
    apiFetch.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'Post not found' }) });
    render(<AdminBlogEditor />);

    await waitFor(() => expect(window.alert).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 300));
    expect(apiFetch.mock.calls.length).toBeLessThanOrEqual(2);
    expect(window.alert.mock.calls.length).toBeLessThanOrEqual(2);
    expect(navigate).toHaveBeenCalledWith('/admin/blog');
  });
});
