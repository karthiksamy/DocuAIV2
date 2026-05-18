import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import {
  Globe, Plus, Trash2, RefreshCw, ChevronDown, ChevronUp,
  CheckCircle2, Clock, AlertCircle, Loader2, X, ExternalLink,
  FileText, Link2, Search, Layers, AlertTriangle,
} from 'lucide-react'
import { api } from '../services/api'
import { Link } from 'react-router-dom'
import { useSettingsStore } from '../store/settingsStore'
import toast from 'react-hot-toast'
import { formatDistanceToNow, format } from 'date-fns'
import clsx from 'clsx'

// ─── Types ────────────────────────────────────────────────────────────────────
interface WebSource {
  id: number
  url: string
  domain: string | null
  title: string | null
  description: string | null
  crawl_depth: number
  max_pages: number
  pages_crawled: number
  status: 'pending' | 'crawling' | 'done' | 'error'
  error: string | null
  is_indexed: boolean
  tags: string[]
  created_at: string
  recrawl_interval_hours: number | null
  last_crawled_at: string | null
}

interface WebPage {
  id: number
  url: string
  title: string | null
  word_count: number
  is_indexed: boolean
  http_status: number | null
  crawled_at: string
}

// ─── Add URL Modal ────────────────────────────────────────────────────────────
function AddUrlModal({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({
    url: '',
    crawl_depth: 1,
    max_pages: 20,
    tags: '',
    use_playwright: true,
    respect_robots: true,
  })
  const [loading, setLoading] = useState(false)
  const qc = useQueryClient()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.url.trim()) return
    setLoading(true)
    try {
      await api.post('/web-sources/', {
        url: form.url.trim(),
        crawl_depth: form.crawl_depth,
        max_pages: form.max_pages,
        tags: form.tags ? form.tags.split(',').map(t => t.trim()).filter(Boolean) : [],
        use_playwright: form.use_playwright,
        respect_robots: form.respect_robots,
      })
      toast.success('URL added — crawling started in background')
      qc.invalidateQueries('web-sources')
      onClose()
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to add URL')
    } finally {
      setLoading(false)
    }
  }

  const f = (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm(prev => ({ ...prev, [field]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value }))

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.7)' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-lg rounded-2xl elevated animate-slide-up">
        <div className="flex items-center justify-between px-6 py-4 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2">
            <Globe size={16} style={{ color: 'var(--accent)' }} />
            <h2 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              Add Website URL
            </h2>
          </div>
          <button onClick={onClose} style={{ color: 'var(--text-muted)' }}><X size={18} /></button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {/* URL */}
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Website URL *
            </label>
            <input
              className="input-field"
              placeholder="https://example.com/docs"
              value={form.url}
              onChange={e => setForm(p => ({ ...p, url: e.target.value }))}
              autoFocus required
            />
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
              Can be a full site, specific page, or documentation URL
            </p>
          </div>

          {/* Depth + Max pages */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Crawl Depth
              </label>
              <select className="input-field text-sm" value={form.crawl_depth}
                onChange={e => setForm(p => ({ ...p, crawl_depth: parseInt(e.target.value) }))}>
                <option value={0}>0 — Single page only</option>
                <option value={1}>1 — Page + direct links (default)</option>
                <option value={2}>2 — Two levels deep</option>
                <option value={3}>3 — Three levels deep</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Max Pages
              </label>
              <select className="input-field text-sm" value={form.max_pages}
                onChange={e => setForm(p => ({ ...p, max_pages: parseInt(e.target.value) }))}>
                {[1, 5, 10, 20, 50, 100, 200].map(n => (
                  <option key={n} value={n}>{n} pages</option>
                ))}
              </select>
            </div>
          </div>

          {/* Tags */}
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Tags (comma separated)
            </label>
            <input className="input-field text-sm" placeholder="docs, api, reference"
              value={form.tags} onChange={e => setForm(p => ({ ...p, tags: e.target.value }))} />
          </div>

          {/* Options */}
          <div className="rounded-xl p-4 space-y-3" style={{ background: 'var(--bg-overlay)' }}>
            <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>Options</p>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input type="checkbox" checked={form.use_playwright}
                onChange={e => setForm(p => ({ ...p, use_playwright: e.target.checked }))}
                className="w-3.5 h-3.5 rounded" />
              <div>
                <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                  Use JavaScript rendering (Playwright)
                </p>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Slower but handles SPAs, React/Vue sites, dynamic content
                </p>
              </div>
            </label>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input type="checkbox" checked={form.respect_robots}
                onChange={e => setForm(p => ({ ...p, respect_robots: e.target.checked }))}
                className="w-3.5 h-3.5 rounded" />
              <div>
                <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                  Respect robots.txt
                </p>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Honour site crawl restrictions (recommended)
                </p>
              </div>
            </label>
          </div>
        </form>

        <div className="flex justify-end gap-2 px-6 py-4 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button onClick={onClose} className="btn-ghost text-sm">Cancel</button>
          <button onClick={handleSubmit} disabled={loading || !form.url.trim()}
            className="btn-primary flex items-center gap-2 text-sm">
            {loading ? <Loader2 size={14} className="animate-spin" /> : <Globe size={14} />}
            {loading ? 'Adding…' : 'Start Crawling'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Status badge ─────────────────────────────────────────────────────────────
function StatusBadge({ status }: { status: WebSource['status'] }) {
  const map = {
    pending:  { label: 'Pending',  icon: Clock,         color: 'var(--warning)',  bg: 'rgba(251,191,36,0.12)' },
    crawling: { label: 'Crawling', icon: Loader2,        color: 'var(--accent)',   bg: 'rgba(124,106,245,0.12)' },
    done:     { label: 'Done',     icon: CheckCircle2,   color: 'var(--success)',  bg: 'rgba(52,211,153,0.12)' },
    error:    { label: 'Error',    icon: AlertCircle,    color: 'var(--danger)',   bg: 'rgba(248,113,113,0.12)' },
  }
  const m = map[status] || map.pending
  const Icon = m.icon
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
      style={{ background: m.bg, color: m.color }}>
      <Icon size={10} className={status === 'crawling' ? 'animate-spin' : ''} />
      {m.label}
    </span>
  )
}

// ─── Source card ──────────────────────────────────────────────────────────────
function RecrawlIntervalSelector({ source }: { source: WebSource }) {
  const qc = useQueryClient()
  const [saving, setSaving] = useState(false)

  const handleChange = async (val: string) => {
    setSaving(true)
    try {
      const hours = val ? parseInt(val) : null
      await api.patch(`/web-sources/${source.id}`, { recrawl_interval_hours: hours })
      qc.invalidateQueries('web-sources')
    } catch {}
    finally { setSaving(false) }
  }

  return (
    <span className="flex items-center gap-1 text-xs">
      <RefreshCw size={10} style={{ color: 'var(--text-muted)' }} />
      <select
        value={source.recrawl_interval_hours ?? ''}
        onChange={e => handleChange(e.target.value)}
        disabled={saving}
        className="text-xs px-1 py-0.5 rounded border focus:outline-none"
        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
        title="Auto-recrawl interval"
      >
        <option value="">No auto-recrawl</option>
        <option value="6">Every 6 h</option>
        <option value="12">Every 12 h</option>
        <option value="24">Daily</option>
        <option value="168">Weekly</option>
      </select>
    </span>
  )
}

function SourceCard({
  source,
  onDelete,
  onRecrawl,
}: {
  source: WebSource
  onDelete: (id: number) => void
  onRecrawl: (id: number) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const { data: pages = [], isLoading: pagesLoading } = useQuery(
    ['web-pages', source.id],
    () => api.get(`/web-sources/${source.id}/pages`).then(r => r.data),
    { enabled: expanded, refetchInterval: source.status === 'crawling' ? 3000 : false }
  )

  const progress = source.max_pages > 0
    ? Math.round((source.pages_crawled / source.max_pages) * 100)
    : 0

  return (
    <div className="rounded-xl elevated overflow-hidden transition-all">
      {/* Header */}
      <div className="flex items-start gap-3 p-4">
        <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5"
          style={{ background: 'rgba(124,106,245,0.12)' }}>
          <Globe size={17} style={{ color: 'var(--accent)' }} />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="font-semibold text-sm truncate" style={{ color: 'var(--text-primary)' }}>
              {source.title || source.domain || source.url}
            </p>
            <StatusBadge status={source.status} />
            {source.is_indexed && (
              <span className="text-xs px-2 py-0.5 rounded-md"
                style={{ background: 'rgba(52,211,153,0.1)', color: 'var(--success)' }}>
                Indexed
              </span>
            )}
          </div>

          <a href={source.url} target="_blank" rel="noreferrer"
            className="text-xs flex items-center gap-1 mt-0.5 hover:underline"
            style={{ color: 'var(--text-muted)' }}>
            <ExternalLink size={10} /> {source.url}
          </a>

          {/* Stats row */}
          <div className="flex items-center gap-4 mt-2 flex-wrap">
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              <Layers size={10} className="inline mr-1" />
              Depth {source.crawl_depth} · max {source.max_pages} pages
            </span>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              <FileText size={10} className="inline mr-1" />
              {source.pages_crawled} pages crawled
            </span>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {formatDistanceToNow(new Date(source.created_at), { addSuffix: true })}
            </span>
            {source.last_crawled_at && (
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Last crawled {formatDistanceToNow(new Date(source.last_crawled_at), { addSuffix: true })}
              </span>
            )}
            <RecrawlIntervalSelector source={source} />
          </div>

          {/* Progress bar while crawling */}
          {source.status === 'crawling' && (
            <div className="mt-2">
              <div className="h-1 rounded-full overflow-hidden" style={{ background: 'var(--bg-overlay)' }}>
                <div className="h-full rounded-full transition-all"
                  style={{ width: `${Math.max(progress, 5)}%`, background: 'var(--accent)' }} />
              </div>
              <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                Crawling… {source.pages_crawled}/{source.max_pages} pages
              </p>
            </div>
          )}

          {/* Error */}
          {source.status === 'error' && source.error && (
            <p className="text-xs mt-1 flex items-center gap-1" style={{ color: 'var(--danger)' }}>
              <AlertCircle size={10} /> {source.error}
            </p>
          )}

          {/* Tags */}
          {source.tags?.length > 0 && (
            <div className="flex gap-1 mt-2 flex-wrap">
              {source.tags.map(tag => (
                <span key={tag} className="text-xs px-2 py-0.5 rounded-md"
                  style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button onClick={() => onRecrawl(source.id)}
            disabled={source.status === 'crawling'}
            className="p-1.5 rounded-lg transition-colors hover:bg-blue-500/10"
            style={{ color: 'var(--text-muted)' }} title="Re-crawl">
            <RefreshCw size={14} className={source.status === 'crawling' ? 'animate-spin' : ''} />
          </button>
          <button onClick={() => onDelete(source.id)}
            disabled={source.status === 'crawling'}
            className="p-1.5 rounded-lg transition-colors hover:bg-red-500/10 hover:text-red-400"
            style={{ color: 'var(--text-muted)' }} title="Delete">
            <Trash2 size={14} />
          </button>
          <button onClick={() => setExpanded(e => !e)}
            className="p-1.5 rounded-lg transition-colors hover:bg-white/5"
            style={{ color: 'var(--text-muted)' }}>
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>

      {/* Expanded: pages list */}
      {expanded && (
        <div className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="px-4 py-3 flex items-center justify-between">
            <p className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              CRAWLED PAGES ({(pages as WebPage[]).length})
            </p>
          </div>
          {pagesLoading ? (
            <div className="px-4 pb-4 space-y-2">
              {[...Array(3)].map((_, i) => <div key={i} className="h-8 rounded shimmer" />)}
            </div>
          ) : (pages as WebPage[]).length === 0 ? (
            <p className="px-4 pb-4 text-xs" style={{ color: 'var(--text-muted)' }}>
              {source.status === 'crawling' ? 'Crawling in progress…' : 'No pages crawled yet'}
            </p>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {(pages as WebPage[]).map((page: WebPage) => (
                <div key={page.id} className="flex items-center gap-2 px-4 py-2 hover:bg-white/[0.02]">
                  <div className={clsx('w-1.5 h-1.5 rounded-full flex-shrink-0',
                    page.is_indexed ? 'bg-green-400' : 'bg-yellow-400')} />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                      {page.title || page.url}
                    </p>
                    <p className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                      {page.url}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {page.word_count.toLocaleString()} words
                    </span>
                    <a href={page.url} target="_blank" rel="noreferrer"
                      style={{ color: 'var(--text-muted)' }}>
                      <ExternalLink size={11} />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function WebSourcesPage() {
  const { settings } = useSettingsStore()
  const [showAdd, setShowAdd] = useState(false)
  const [search, setSearch] = useState('')
  const qc = useQueryClient()

  const { data: sources = [], isLoading } = useQuery(
    'web-sources',
    () => api.get('/web-sources/').then(r => r.data),
    { refetchInterval: 5000 }  // poll every 5s to update crawling status
  )
  const { data: stats } = useQuery(
    'web-stats',
    () => api.get('/web-sources/stats').then(r => r.data),
    { refetchInterval: 5000 }
  )




const deleteMutation = useMutation({
  mutationFn: (id: number) => api.delete(`/web-sources/${id}`),
  onSuccess: () => {
    toast.success('Deleted')
    qc.invalidateQueries({ queryKey: ['web-sources'] })
    qc.invalidateQueries({ queryKey: ['web-stats'] })
  },
  onError: () => {
    toast.error('Delete failed')
  },
})

const recrawlMutation = useMutation({
  mutationFn: (id: number) => api.post(`/web-sources/${id}/recrawl`),
  onSuccess: () => {
    toast.success('Recrawl started')
    qc.invalidateQueries({ queryKey: ['web-sources'] })
  },
  onError: () => {
    toast.error('Recrawl failed')
  },
})

  const handleDelete = (id: number) => {
    if (confirm('Delete this web source and all its crawled pages?'))
      deleteMutation.mutate(id)
  }

  const filtered = (sources as WebSource[]).filter(s =>
    !search ||
    s.url.toLowerCase().includes(search.toLowerCase()) ||
    (s.title || '').toLowerCase().includes(search.toLowerCase()) ||
    (s.domain || '').toLowerCase().includes(search.toLowerCase())
  )

  const crawling = (sources as WebSource[]).filter(s => s.status === 'crawling').length

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6 animate-fade-in">
      {showAdd && <AddUrlModal onClose={() => setShowAdd(false)} />}

      {/* Model setup guard */}
      {(!settings.default_model || !settings.embedding_model) && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-xl border"
          style={{ background: 'rgba(245,158,11,0.08)', borderColor: 'rgba(245,158,11,0.3)' }}>
          <AlertTriangle size={16} className="flex-shrink-0 mt-0.5" style={{ color: '#f59e0b' }} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold" style={{ color: '#f59e0b' }}>AI models not configured</p>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              Web pages can be crawled but won't be indexed until a chat model and embedding model are set.{' '}
              <Link to="/models" className="underline font-medium" style={{ color: '#f59e0b' }}>
                Configure models →
              </Link>
            </p>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Web Sources
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
            {stats?.total_sources ?? 0} sites · {stats?.total_pages ?? 0} pages crawled
            {crawling > 0 && (
              <span className="ml-2 inline-flex items-center gap-1" style={{ color: 'var(--accent)' }}>
                <Loader2 size={11} className="animate-spin" /> {crawling} crawling…
              </span>
            )}
          </p>
        </div>
        <button onClick={() => setShowAdd(true)} className="btn-primary flex items-center gap-2 text-sm">
          <Plus size={15} /> Add Website URL
        </button>
      </div>

      {/* Stats cards */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: 'Total Sites',    value: stats?.total_sources ?? 0, color: 'var(--accent)' },
          { label: 'Completed',      value: stats?.completed ?? 0,      color: 'var(--success)' },
          { label: 'Pages Indexed',  value: stats?.total_pages ?? 0,    color: '#9b59f5' },
        ].map(({ label, value, color }) => (
          <div key={label} className="rounded-xl p-4 elevated">
            <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>{label}</p>
            <p className="text-2xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color }}>
              {value.toLocaleString()}
            </p>
          </div>
        ))}
      </div>

      {/* Search */}
      <div className="relative">
        <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
        <input className="input-field pl-9 text-sm" placeholder="Search by URL, domain, or title…"
          value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      {/* Source list */}
      {isLoading ? (
        <div className="space-y-3">
          {[...Array(3)].map((_, i) => <div key={i} className="h-28 rounded-xl shimmer" />)}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl elevated p-16 text-center">
          <Globe size={48} className="mx-auto mb-4 opacity-20" style={{ color: 'var(--text-muted)' }} />
          <p className="text-lg font-semibold mb-2"
            style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            {search ? 'No results found' : 'No websites added yet'}
          </p>
          <p className="text-sm mb-4" style={{ color: 'var(--text-muted)' }}>
            {search ? 'Try a different search term' : 'Add a website URL to crawl and chat with its content'}
          </p>
          {!search && (
            <button onClick={() => setShowAdd(true)} className="btn-primary text-sm">
              Add Your First URL
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((source: WebSource) => (
            <SourceCard
              key={source.id}
              source={source}
              onDelete={handleDelete}
              onRecrawl={id => recrawlMutation.mutate(id)}
            />
          ))}
        </div>
      )}

      {/* Tips */}
      <div className="rounded-xl p-4 text-sm" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-muted)' }}>
        <p className="font-medium mb-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
          <Link2 size={12} className="inline mr-1" /> Tips
        </p>
        <ul className="space-y-1 text-xs list-disc list-inside">
          <li><strong style={{ color: 'var(--text-secondary)' }}>Depth 0</strong> — Single page only (e.g. a specific article)</li>
          <li><strong style={{ color: 'var(--text-secondary)' }}>Depth 1</strong> — Page + all links on that page (best for docs sites)</li>
          <li><strong style={{ color: 'var(--text-secondary)' }}>Depth 2-3</strong> — Deeper crawl (use higher max pages too)</li>
          <li>Crawled pages are automatically indexed and searchable in chat</li>
          <li>Web content is searched alongside your uploaded documents in every chat</li>
        </ul>
      </div>
    </div>
  )
}
