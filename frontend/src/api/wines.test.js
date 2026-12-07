import { scanLabel, scanLabelBack } from './wines';
import { UPLOAD_TIMEOUT_MS } from '../utils/apiFetch';

describe('label scans', () => {
  test('both scan calls ask for the long header wait', () => {
    const apiFetch = vi.fn();

    scanLabel(apiFetch, 'aGVsbG8=');
    scanLabelBack(apiFetch, { image: 'aGVsbG8=' });

    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(apiFetch.mock.calls[0][0]).toBe('/api/wines/scan-label');
    expect(apiFetch.mock.calls[0][1].timeoutMs).toBe(UPLOAD_TIMEOUT_MS);
    expect(apiFetch.mock.calls[1][1].timeoutMs).toBe(UPLOAD_TIMEOUT_MS);
  });
});
