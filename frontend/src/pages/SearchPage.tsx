import { useState } from 'react'
import { useQuery } from 'react-query'
import { Search, FileText, Globe, Filter, X, Loader2 } from 'lucide-react'
import { searchApi } from '../services/api'
import clsx from 'clsx'

interface SearchResult {
  chunk_id: string
  document_id: number | null
  filename: string
  doc_type: string | null
  content: string
  score: number
  page: number | null
  source_type: 'document' | 'web'
  url: string | null
}

export default function SearchPage() {
  const [query, setQuery]           = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [docTypeFilter, setDocTypeFilter]   = useState('')
  const [limit, setLimit]           = useState(20)

  const { data: docTypes = [] } = useQuery<string[]>(
    'search-doc-types',
    () => searchApi.docTypes().then(r => r.data),
  )

  const { data: results = [], isFetching } = useQuery<SearchResult[]>(
    ['semantic-search', submittedQuery, docTypeFilter, limit],
    () => searchApi.search({ query: submittedQuery, doc_type: docTypeFilter || undefined, limit }).then(r => r.data),
    { enabled: !!submittedQuery, keepPreviousData: true },
  )

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    if (query.trim()) setSubmittedQuery(query.trim())
  }

  const clearFilters = () => {
    setDocTypeFilter('')
    setLimit(20)
  }

  return (
    <div className="h-full flex flex-col p-6 gap-4" style={{ background: 'var(--bg-base)' }}>
      <div>
        <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>Semantic Search</h1>
        <p className="text-sm mt-0.5" style={{ color: 'var(--text-muted)' }}>
          Search across all your indexed documents and web sources using AI.
        </p>
      </div>

      {/* Search bar */}
      <form onSubmit={handleSearch} className="flex gap-2">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search documents, policies, reports…"
            className="w-full pl-9 pr-4 py-2.5 rounded-lg text-sm border focus:outline-none focus:ring-1"
            style={{
              background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)', '--tw-ring-color': 'var(--accent)',
            } as any}
          />
        </div>
        <button
          type="submit"
          className="px-4 py-2.5 rounded-lg text-sm font-medium text-white"
          style={{ background: 'var(--accent)' }}
        >
          Search
        </button>
      </form>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <Filter size={14} style={{ color: 'var(--text-muted)' }} />
        <select
          value={docTypeFilter}
          onChange={e => setDocTypeFilter(e.target.value)}
          className="text-sm px-2 py-1 rounded-lg border focus:outline-none"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          <option value="">All types</option>
          {docTypes.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <select
          value={limit}
          onChange={e => setLimit(parseInt(e.target.value))}
          className="text-sm px-2 py-1 rounded-lg border focus:outline-none"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          {[10, 20, 50].map(n => <option key={n} value={n}>Top {n}</option>)}
        </select>
        {(docTypeFilter) && (
          <button
            onClick={clearFilters}
            className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
            style={{ color: 'var(--text-muted)', background: 'var(--bg-elevated)' }}
          >
            <X size={12} /> Clear
          </button>
        )}
        {isFetching && <Loader2 size={14} className="animate-spin" style={{ color: 'var(--accent)' }} />}
        {submittedQuery && !isFetching && (
          <span className="text-xs ml-auto" style={{ color: 'var(--text-muted)' }}>
            {results.length} result{results.length !== 1 ? 's' : ''} for "{submittedQuery}"
          </span>
        )}
      </div>

      {/* Results */}
      <div className="flex-1 overflow-y-auto space-y-3 pr-1">
        {!submittedQuery && (
          <div className="flex flex-col items-center justify-center h-48 gap-3"
            style={{ color: 'var(--text-muted)' }}>
            <Search size={32} className="opacity-30" />
            <p className="text-sm">Enter a query to search across your knowledge base.</p>
          </div>
        )}

        {submittedQuery && !isFetching && results.length === 0 && (
          <div className="flex flex-col items-center justify-center h-48 gap-2"
            style={{ color: 'var(--text-muted)' }}>
            <X size={28} className="opacity-30" />
            <p className="text-sm">No results found for "{submittedQuery}".</p>
          </div>
        )}

        {results.map(r => (
          <div
            key={r.chunk_id}
            className="rounded-xl border p-4 space-y-2 transition-colors"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-2">
              {r.source_type === 'web'
                ? <Globe size={14} style={{ color: 'var(--accent)' }} />
                : <FileText size={14} style={{ color: 'var(--accent)' }} />
              }
              <span className="text-sm font-medium truncate flex-1" style={{ color: 'var(--text-primary)' }}>
                {r.source_type === 'web' && r.url
                  ? <a href={r.url} target="_blank" rel="noopener noreferrer"
                      className="hover:underline">{r.filename}</a>
                  : r.filename
                }
              </span>
              <div className="flex items-center gap-2 flex-shrink-0">
                {r.doc_type && (
                  <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}>
                    {r.doc_type}
                  </span>
                )}
                {r.page != null && (
                  <span className="text-xs" style={{ color: 'var(--text-muted)' }}>p.{r.page}</span>
                )}
                <span className={clsx(
                  'text-xs font-medium px-1.5 py-0.5 rounded',
                  r.score >= 0.7 ? 'bg-green-500/10 text-green-400'
                    : r.score >= 0.4 ? 'bg-yellow-500/10 text-yellow-400'
                    : 'bg-gray-500/10 text-gray-400'
                )}>
                  {(r.score * 100).toFixed(0)}%
                </span>
              </div>
            </div>
            <p className="text-sm leading-relaxed line-clamp-4" style={{ color: 'var(--text-secondary)' }}>
              {r.content}
            </p>
          </div>
        ))}
      </div>
    </div>
  )
}
