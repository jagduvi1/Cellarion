/**
 * "Remove" on a photo of the add-bottle form. The photo is on the server as
 * soon as it is taken, so removing it from the form also deletes it there:
 * left behind it would wait for review, and could be published.
 */
import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const t = (key) => key;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch }) }));

const BottlePhotoSection = (await import('./BottlePhotoSection')).default;

let deleteAnswer;
beforeEach(() => {
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:local');
  globalThis.URL.revokeObjectURL = vi.fn();
  deleteAnswer = async () => ({ ok: true, status: 200 });
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url, options = {}) => {
    if (options.method === 'DELETE') return deleteAnswer();
    return { ok: true, status: 201, json: async () => ({ image: { _id: 'img1', status: 'processed', processedUrl: '/api/uploads/processed/img1.webp' } }) };
  });
});
afterEach(() => vi.restoreAllMocks());

const deletes = () => apiFetch.mock.calls.filter(([, options]) => options?.method === 'DELETE').map(([url]) => url);

// The page: it holds the photos the form will attach on save.
function Form() {
  const [uploaded, setUploaded] = useState([]);
  return (
    <>
      <BottlePhotoSection t={t} setUploadedImages={setUploaded} setWineImageCounts={() => {}} startBarcodeScan={() => {}} />
      <output>{uploaded.map((img) => img._id).join(',')}</output>
    </>
  );
}

async function takeAndRemove() {
  const { container } = render(<Form />);
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'bottle.jpg', { type: 'image/jpeg' })] } });
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('img1'));
  expect(deletes()).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: 'imageUpload.removeThisImage' }));
}

test('a removed photo leaves the form and is deleted on the server', async () => {
  await takeAndRemove();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  await waitFor(() => expect(deletes()).toEqual(['/api/images/img1']));
});

test('a delete that fails is logged; the photo is out of the form all the same', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  deleteAnswer = async () => ({ ok: false, status: 500 });
  await takeAndRemove();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  await waitFor(() => expect(logged).toHaveBeenCalledWith('Failed to delete a removed photo:', expect.any(Error)));
});

test('a photo already gone from the server is no error', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  deleteAnswer = async () => ({ ok: false, status: 404 });
  await takeAndRemove();
  await waitFor(() => expect(deletes()).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 0));
  expect(logged).not.toHaveBeenCalled();
});
