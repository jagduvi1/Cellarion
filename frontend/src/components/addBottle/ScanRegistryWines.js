/**
 * Under a label scan on a self-hosted install connected to the shared
 * registry: the registry's wines for the label that was read
 * (`registryWines` in the scan answer, POST /api/wines/scan-label). Picking one
 * copies it in with its tasting profile and drink windows, so the camera never
 * has to make a bare new wine the registry already knows. Nothing renders when
 * the scan found none, or when this install is not connected. `error` is the
 * page's message when a copy failed.
 */
export default function ScanRegistryWines({ items, renderRow, title, error }) {
  if (!items?.length) return null;
  return (
    <div className="wines-list registry-wines scan-registry-wines">
      <p className="registry-wines-title">{title}</p>
      {items.map(item => renderRow(item))}
      {/* A copy that failed: the page's message, shown where it was tried. */}
      {error && <p className="error-text">{error}</p>}
    </div>
  );
}
