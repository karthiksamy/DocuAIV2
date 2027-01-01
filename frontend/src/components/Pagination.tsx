/** Previous / numbered / next buttons. Draws nothing when there is only one page. */
export default function Pagination({ page, pageCount, onChange }: {
  page: number
  pageCount: number
  onChange: (page: number) => void
}) {
  if (pageCount <= 1) return null

  // First, last and the pages around the current one; 0 stands for a gap
  const shown = Array.from({ length: pageCount }, (_, i) => i + 1)
    .filter(n => n === 1 || n === pageCount || Math.abs(n - page) <= 1)
  const items = shown.flatMap((n, i) => (i > 0 && n - shown[i - 1] > 1 ? [0, n] : [n]))

  const button = (label: string, target: number, disabled: boolean) => (
    <button onClick={() => onChange(target)} disabled={disabled}
      className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40"
      style={{ background: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}>
      {label}
    </button>
  )

  return (
    <nav aria-label="Pages" className="flex items-center justify-center gap-1.5 flex-wrap pt-2">
      {button('Previous', page - 1, page <= 1)}
      {items.map((n, i) => n === 0
        ? <span key={`gap${i}`} className="px-1 text-xs" style={{ color: 'var(--text-muted)' }}>…</span>
        : (
          <button key={n} onClick={() => onChange(n)} aria-current={n === page ? 'page' : undefined}
            className="min-w-8 px-2.5 py-1.5 rounded-lg text-xs font-medium"
            style={n === page
              ? { background: 'var(--accent)', color: 'white', border: '1px solid var(--accent)' }
              : { background: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}>
            {n}
          </button>
        ))}
      {button('Next', page + 1, page >= pageCount)}
    </nav>
  )
}
