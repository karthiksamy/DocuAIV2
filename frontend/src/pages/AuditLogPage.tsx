import { useState } from 'react'
import { useQuery } from 'react-query'
import { Shield, Filter, X, ChevronLeft, ChevronRight, Trash2, Loader2 } from 'lucide-react'
import { auditApi } from '../services/api'
import { format } from 'date-fns'
import toast from 'react-hot-toast'

interface AuditEntry {
  id: number
  user_id: number | null
  username: string | null
  action: string
  resource_type: string | null
  resource_id: number | null
  resource_name: string | null
  details: Record<string, any> | null
  ip_address: string | null
  created_at: string
}

const ACTION_COLORS: Record<string, string> = {
  upload: '#60a5fa',
  delete: '#f87171',
  login: '#34d399',
  logout: '#6b7280',
  reindex: '#a78bfa',
  promote: '#f59e0b',
  export: '#fb923c',
  create: '#34d399',
  update: '#60a5fa',
}

function actionColor(action: string) {
  for (const [key, color] of Object.entries(ACTION_COLORS)) {
    if (action.toLowerCase().includes(key)) return color
  }
  return 'var(--text-muted)'
}

export default function AuditLogPage() {
  const [page, setPage]               = useState(1)
  const [actionFilter, setActionFilter] = useState('')
  const [usernameFilter, setUsernameFilter] = useState('')
  const [clearing, setClearing]       = useState(false)
  const pageSize = 50

  const { data: actions = [] } = useQuery<string[]>(
    'audit-actions',
    () => auditApi.actions().then(r => r.data),
  )

  const { data, isFetching, refetch } = useQuery<{ total: number; items: AuditEntry[] }>(
    ['audit-logs', page, actionFilter, usernameFilter],
    () => auditApi.list({ page, page_size: pageSize, action: actionFilter || undefined, username: usernameFilter || undefined }).then(r => r.data),
    { keepPreviousData: true },
  )

  const logs = data?.items ?? []
  const total = data?.total ?? 0
  const pages = Math.ceil(total / pageSize)

  const handleClear = async () => {
    if (!confirm('Delete audit logs older than 90 days?')) return
    setClearing(true)
    try {
      await auditApi.clear(90)
      toast.success('Old audit logs cleared.')
      refetch()
    } catch {
      toast.error('Failed to clear logs.')
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="h-full flex flex-col p-6 gap-4" style={{ background: 'var(--bg-base)' }}>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>Audit Log</h1>
          <p className="text-sm mt-0.5" style={{ color: 'var(--text-muted)' }}>
            All significant user actions across the platform.
          </p>
        </div>
        <button
          onClick={handleClear}
          disabled={clearing}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border transition-colors"
          style={{ borderColor: '#f87171', color: '#f87171' }}
        >
          {clearing ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
          Clear old logs
        </button>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 flex-wrap">
        <Filter size={14} style={{ color: 'var(--text-muted)' }} />
        <select
          value={actionFilter}
          onChange={e => { setActionFilter(e.target.value); setPage(1) }}
          className="text-sm px-2 py-1 rounded-lg border focus:outline-none"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          <option value="">All actions</option>
          {actions.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
        <input
          value={usernameFilter}
          onChange={e => { setUsernameFilter(e.target.value); setPage(1) }}
          placeholder="Filter by user…"
          className="text-sm px-2 py-1 rounded-lg border focus:outline-none"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        />
        {(actionFilter || usernameFilter) && (
          <button onClick={() => { setActionFilter(''); setUsernameFilter(''); setPage(1) }}
            className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
            style={{ color: 'var(--text-muted)', background: 'var(--bg-elevated)' }}>
            <X size={12} /> Clear
          </button>
        )}
        {isFetching && <Loader2 size={14} className="animate-spin" style={{ color: 'var(--accent)' }} />}
        <span className="ml-auto text-xs" style={{ color: 'var(--text-muted)' }}>
          {total.toLocaleString()} total entries
        </span>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto rounded-xl border" style={{ borderColor: 'var(--border-subtle)' }}>
        <table className="w-full text-xs">
          <thead style={{ background: 'var(--bg-elevated)' }}>
            <tr>
              {['Time', 'User', 'Action', 'Resource', 'IP'].map(h => (
                <th key={h} className="text-left px-3 py-2 font-medium"
                  style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-subtle)' }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 && (
              <tr>
                <td colSpan={5} className="text-center py-12" style={{ color: 'var(--text-muted)' }}>
                  <Shield size={24} className="mx-auto mb-2 opacity-30" />
                  No audit entries found.
                </td>
              </tr>
            )}
            {logs.map(log => (
              <tr key={log.id}
                className="border-b transition-colors hover:bg-white/2"
                style={{ borderColor: 'var(--border-subtle)' }}>
                <td className="px-3 py-2 whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                  {format(new Date(log.created_at), 'dd MMM HH:mm:ss')}
                </td>
                <td className="px-3 py-2 font-medium" style={{ color: 'var(--text-primary)' }}>
                  {log.username || <span style={{ color: 'var(--text-muted)' }}>system</span>}
                </td>
                <td className="px-3 py-2">
                  <span className="px-1.5 py-0.5 rounded text-xs font-medium"
                    style={{ background: actionColor(log.action) + '1a', color: actionColor(log.action) }}>
                    {log.action}
                  </span>
                </td>
                <td className="px-3 py-2 max-w-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                  {log.resource_type && <span style={{ color: 'var(--text-muted)' }}>{log.resource_type}: </span>}
                  {log.resource_name || log.resource_id || '—'}
                </td>
                <td className="px-3 py-2 font-mono" style={{ color: 'var(--text-muted)' }}>
                  {log.ip_address || '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {pages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <button
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={page <= 1}
            className="p-1 rounded disabled:opacity-30"
            style={{ color: 'var(--text-secondary)' }}
          >
            <ChevronLeft size={16} />
          </button>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Page {page} of {pages}
          </span>
          <button
            onClick={() => setPage(p => Math.min(pages, p + 1))}
            disabled={page >= pages}
            className="p-1 rounded disabled:opacity-30"
            style={{ color: 'var(--text-secondary)' }}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      )}
    </div>
  )
}
