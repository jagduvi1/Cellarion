/** One choice in the filter window (BottleFilterModal), with how many bottles it stands for. */
export default function FilterPill({ label, count, selected, dimmed, onClick }) {
  return (
    <button
      type="button"
      className={`filter-pill${selected ? ' filter-pill--selected' : ''}${dimmed ? ' filter-pill--dimmed' : ''}`}
      aria-pressed={!!selected}
      onClick={onClick}
    >
      {label}
      {count != null && <span className="filter-pill-count">{count}</span>}
    </button>
  );
}
