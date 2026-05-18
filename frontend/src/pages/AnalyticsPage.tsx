import { useQuery } from 'react-query'
import {
  FileText, Users, MessageSquare, Mail, BookOpen, AlertCircle,
  HardDrive, BarChart2, Layers, TrendingUp, Clock, Database,
} from 'lucide-react'
import { analyticsApi } from '../services/api'
import { format } from 'date-fns'

interface Summary {
  total_documents: number
  docs_this_week: number
  total_users: number
  total_chat_sessions: number
  total_queries: number
  total_letter_sessions: number
  total_letters_generated: number
  total_docs_generated: number
  total_kb_articles: number
  open_knowledge_gaps: number
  expiring_soon: number
}

function StatCard({ icon: Icon, label, value, sub, color = 'var(--accent)' }: {
  icon: any; label: string; value: number | string; sub?: string; color?: string
}) {
  return (
    <div className="rounded-xl border p-4 flex items-center gap-3"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
      <div className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
        style={{ background: color + '1a' }}>
        <Icon size={16} style={{ color }} />
      </div>
      <div className="min-w-0">
        <p className="text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{value}</p>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{label}</p>
        {sub && <p className="text-xs mt-0.5 font-medium" style={{ color }}>{sub}</p>}
      </div>
    </div>
  )
}

function ChartCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border p-4" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
      <h3 className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>{title}</h3>
      {children}
    </div>
  )
}

function MiniBarChart({ data, color = 'var(--accent)' }: {
  data: { day: string; count: number }[]
  color?: string
}) {
  const max = Math.max(...data.map(d => d.count), 1)
  // Show at most 30 bars; skip labels for every bar except every 5th
  const visible = data.slice(-30)
  return (
    <div style={{ height: 180, display: 'flex', flexDirection: 'column', gap: 4 }}>
      {/* bar area */}
      <div style={{ flex: 1, display: 'flex', alignItems: 'flex-end', gap: 2 }}>
        {visible.map((d, i) => (
          <div key={i} title={`${d.day}: ${d.count}`}
            style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', height: '100%', justifyContent: 'flex-end' }}>
            <div style={{
              width: '100%', maxWidth: 20,
              height: `${Math.max((d.count / max) * 100, d.count > 0 ? 4 : 0)}%`,
              background: color, borderRadius: '3px 3px 0 0', opacity: 0.85,
            }} />
          </div>
        ))}
      </div>
      {/* x-axis labels — every 5th */}
      <div style={{ display: 'flex', gap: 2 }}>
        {visible.map((d, i) => (
          <div key={i} style={{ flex: 1, minWidth: 0, textAlign: 'center', fontSize: 9, color: 'var(--text-muted)' }}>
            {i % 5 === 0 ? format(new Date(d.day), 'dd') : ''}
          </div>
        ))}
      </div>
    </div>
  )
}

export default function AnalyticsPage() {
  const { data: summary } = useQuery<Summary>('analytics-summary',
    () => analyticsApi.summary().then(r => r.data))

  const { data: docsOverTime = [] } = useQuery<{ day: string; count: number }[]>(
    'analytics-docs-over-time',
    () => analyticsApi.documentsOverTime(30).then(r => r.data),
  )

  const { data: chatsOverTime = [] } = useQuery<{ day: string; count: number }[]>(
    'analytics-chats-over-time',
    () => analyticsApi.chatsOverTime(30).then(r => r.data),
  )

  const { data: topDocs = [] } = useQuery<{ id: number; filename: string; doc_type: string; session_count: number }[]>(
    'analytics-top-docs',
    () => analyticsApi.topDocuments(10).then(r => r.data),
  )

  const { data: topUsers = [] } = useQuery<{ id: number; username: string; full_name: string; chat_sessions: number; letter_sessions: number }[]>(
    'analytics-top-users',
    () => analyticsApi.topUsers(10).then(r => r.data),
  )

  const { data: storage } = useQuery<{ total_files: number; total_bytes: number; total_pages: number; total_chunks: number }>(
    'analytics-storage',
    () => analyticsApi.storage().then(r => r.data),
  )

  const { data: docTypes = [] } = useQuery<{ doc_type: string; count: number }[]>(
    'analytics-doc-types',
    () => analyticsApi.docTypes().then(r => r.data),
  )

  const { data: gaps = [] } = useQuery<{ query: string; max_score: number; result_count: number; is_resolved: boolean; created_at: string }[]>(
    'analytics-gaps',
    () => analyticsApi.knowledgeGaps(10).then(r => r.data),
  )

  const formatBytes = (b: number) => {
    if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`
    if (b >= 1e6) return `${(b / 1e6).toFixed(1)} MB`
    return `${(b / 1e3).toFixed(0)} KB`
  }

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6" style={{ background: 'var(--bg-base)' }}>
      <div>
        <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>Usage Analytics</h1>
        <p className="text-sm mt-0.5" style={{ color: 'var(--text-muted)' }}>Platform-wide usage statistics (admin view)</p>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
        <StatCard icon={FileText}      label="Documents"         value={summary?.total_documents ?? '—'} sub={`+${summary?.docs_this_week ?? 0} this week`} />
        <StatCard icon={Users}         label="Active Users"      value={summary?.total_users ?? '—'} color="#22c55e" />
        <StatCard icon={MessageSquare} label="Chat Sessions"     value={summary?.total_chat_sessions ?? '—'} color="#60a5fa" />
        <StatCard icon={TrendingUp}    label="Total Queries"     value={summary?.total_queries ?? '—'} color="#a78bfa" />
        <StatCard icon={Mail}          label="Letters Generated" value={summary?.total_letters_generated ?? '—'} color="#f59e0b" />
        <StatCard icon={BookOpen}      label="KB Articles"       value={summary?.total_kb_articles ?? '—'} color="#34d399" />
        <StatCard icon={AlertCircle}   label="Knowledge Gaps"    value={summary?.open_knowledge_gaps ?? '—'} color="#f87171" />
        <StatCard icon={Clock}         label="Expiring Soon"     value={summary?.expiring_soon ?? '—'} color="#fb923c" />
        {storage && <>
          <StatCard icon={HardDrive}   label="Storage Used"      value={formatBytes(storage.total_bytes)} color="#94a3b8" />
          <StatCard icon={Layers}      label="Total Pages"       value={storage.total_pages.toLocaleString()} color="#94a3b8" />
          <StatCard icon={Database}    label="Total Chunks"      value={storage.total_chunks.toLocaleString()} color="#94a3b8" />
        </>}
      </div>

      {/* Charts row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard title="Documents Uploaded (Last 30 Days)">
          <MiniBarChart data={docsOverTime} color="var(--accent)" />
        </ChartCard>

        <ChartCard title="Chat Queries (Last 30 Days)">
          <MiniBarChart data={chatsOverTime} color="#60a5fa" />
        </ChartCard>
      </div>

      {/* Tables row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Top Documents */}
        <ChartCard title="Most Used Documents">
          <div className="space-y-2">
            {topDocs.length === 0 && <p className="text-xs text-center py-4" style={{ color: 'var(--text-muted)' }}>No data yet.</p>}
            {topDocs.map((d, i) => (
              <div key={d.id} className="flex items-center gap-2">
                <span className="w-5 text-xs font-bold text-right flex-shrink-0" style={{ color: 'var(--text-muted)' }}>{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>{d.filename}</p>
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{d.doc_type || 'unknown'}</p>
                </div>
                <span className="text-xs font-semibold flex-shrink-0" style={{ color: 'var(--accent)' }}>
                  {d.session_count} sessions
                </span>
              </div>
            ))}
          </div>
        </ChartCard>

        {/* Top Users */}
        <ChartCard title="Most Active Users">
          <div className="space-y-2">
            {topUsers.length === 0 && <p className="text-xs text-center py-4" style={{ color: 'var(--text-muted)' }}>No data yet.</p>}
            {topUsers.map((u, i) => (
              <div key={u.id} className="flex items-center gap-2">
                <span className="w-5 text-xs font-bold text-right flex-shrink-0" style={{ color: 'var(--text-muted)' }}>{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>{u.full_name || u.username}</p>
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{u.username}</p>
                </div>
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {u.chat_sessions}C / {u.letter_sessions}L
                </span>
              </div>
            ))}
          </div>
        </ChartCard>

        {/* Doc Types */}
        <ChartCard title="Document Type Breakdown">
          <div className="space-y-2">
            {docTypes.length === 0 && <p className="text-xs text-center py-4" style={{ color: 'var(--text-muted)' }}>No data yet.</p>}
            {docTypes.slice(0, 8).map(dt => (
              <div key={dt.doc_type} className="flex items-center gap-2">
                <span className="flex-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{dt.doc_type}</span>
                <div className="w-24 h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-elevated)' }}>
                  <div
                    className="h-full rounded-full"
                    style={{
                      background: 'var(--accent)',
                      width: `${(dt.count / (docTypes[0]?.count || 1)) * 100}%`,
                    }}
                  />
                </div>
                <span className="text-xs w-6 text-right" style={{ color: 'var(--text-muted)' }}>{dt.count}</span>
              </div>
            ))}
          </div>
        </ChartCard>

        {/* Knowledge Gaps */}
        <ChartCard title="Top Knowledge Gaps">
          <div className="space-y-2">
            {gaps.length === 0 && <p className="text-xs text-center py-4" style={{ color: 'var(--text-muted)' }}>No gaps recorded.</p>}
            {gaps.map((g, i) => (
              <div key={i} className="flex items-start gap-2">
                <AlertCircle size={12} className="mt-0.5 flex-shrink-0" style={{ color: g.is_resolved ? 'var(--text-muted)' : '#f87171' }} />
                <p className="text-xs flex-1 truncate" style={{ color: 'var(--text-secondary)' }}>{g.query}</p>
                <span className="text-xs flex-shrink-0" style={{ color: 'var(--text-muted)' }}>
                  {(g.max_score * 100).toFixed(0)}%
                </span>
              </div>
            ))}
          </div>
        </ChartCard>
      </div>
    </div>
  )
}
