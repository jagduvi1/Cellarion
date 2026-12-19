import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => {
  const t = (key) => key;
  return { useTranslation: () => ({ t }) };
});

// The upload answers 'processed' at once (the "keep the background" path), so
// the photo is ready without polling.
const { apiFetch } = vi.hoisted(() => ({
  apiFetch: vi.fn(async () => ({
    ok: true,
    json: async () => ({ image: { _id: 'img1', status: 'processed', processedUrl: '/api/uploads/processed/img1.webp' } }),
  })),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch }) }));

const ImageUpload = (await import('./ImageUpload')).default;

function choosePhoto(container) {
  const input = container.querySelector('input[type="file"]');
  fireEvent.change(input, { target: { files: [new File(['x'], 'label.jpg', { type: 'image/jpeg' })] } });
}

describe('ImageUpload', () => {
  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:local');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  it('shows the ready hint once a photo is ready, so the member knows the photo is saved with the form', async () => {
    const { container } = render(<ImageUpload readyHint="saved when you add the bottle" />);
    expect(screen.queryByText('saved when you add the bottle')).not.toBeInTheDocument();
    choosePhoto(container);
    expect(await screen.findByText('imageUpload.ready')).toBeInTheDocument();
    expect(screen.getByText('saved when you add the bottle')).toBeInTheDocument();
  });

  it('tells the parent when a photo is removed, so a removed photo is not attached on save', async () => {
    const onRemove = vi.fn();
    const onUploadComplete = vi.fn();
    const { container } = render(<ImageUpload onUploadComplete={onUploadComplete} onRemove={onRemove} />);
    choosePhoto(container);
    await waitFor(() => expect(onUploadComplete).toHaveBeenCalledWith(expect.objectContaining({ _id: 'img1' })));
    fireEvent.click(await screen.findByRole('button', { name: 'imageUpload.removeThisImage' }));
    expect(onRemove).toHaveBeenCalledWith('img1');
    expect(screen.queryByText('imageUpload.ready')).not.toBeInTheDocument();
  });
});
