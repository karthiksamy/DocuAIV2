import { useQuery } from 'react-query'
import { Link } from 'react-router-dom'
import { FileText, MessageSquare, Database, Plus, ArrowRight, Clock, CheckCircle2, AlertCircle, Cpu, Wifi, WifiOff, Settings } from 'lucide-react'
import { documentsApi, chatApi, api } from '../services/api'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore } from '../store/settingsStore'
import { formatDistanceToNow } from 'date-fns'
import type { Document, ChatSession } from '../types'

function StatCard({ icon: Icon, label, value, sub, color }: any) {
  return (
    <div className="rounded-xl p-5 elevated transition-all hover:border-opacity-60"
      style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-medium mb-3" style={{ color: 'var(--text-muted)' }}>{label}</p>
          <p className="text-3xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            {value}
          </p>
          {sub && <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{sub}</p>}
        </div>
        <div className="w-9 h-9 rounded-xl flex items-center justify-center"
          style={{ background: `${color}20` }}>
          <Icon size={18} style={{ color }} />
        </div>
      </div>
    </div>
  )
}

function DocTypeBadge({ type }: { type: string | null }) {
  const map: Record<string, string> = {
    policy: 'badge-policy', lease: 'badge-lease',
    contract: 'badge-contract', invoice: 'badge-invoice', other: 'badge-other'
  }
  return (
    <span className={`badge ${map[type || 'other'] || 'badge-other'}`}>
      {type || 'other'}
    </span>
  )
}

function SystemHealthBar() {
  const user = useAuthStore(s => s.user)
  const { settings } = useSettingsStore()
  const isAdmin = user?.role === 'admin'

  const { data: installed = [], isLoading: loadingModels } = useQuery(
    ['dashboard-installed-models'],
    () => api.get('/models/installed').then(r => r.data.models as { name: string }[]),
    { staleTime: 60000, retry: false },
  )

  const { data: fnAssign } = useQuery(
    ['dashboard-functions'],
    () => api.get('/models/functions').then(r => r.data),
    { staleTime: 60000, retry: false },
  )

  const ollamaOk = installed.length > 0
  const chatModel = fnAssign?.chat?.model || settings.default_model || ''
  const embedModel = fnAssign?.embedding?.model || settings.embedding_model || ''
  const chatBackend = fnAssign?.chat?.backend || settings.chat_backend || 'ollama'
  const embedBackend = fnAssign?.embedding?.backend || settings.embedding_backend || 'ollama'

  const checks = [
    {
      label: 'AI Backend',
      ok: ollamaOk || chatBackend !== 'ollama',
      detail: ollamaOk ? `${installed.length} model${installed.length !== 1 ? 's' : ''} installed` : loadingModels ? 'Checking…' : 'Ollama unreachable',
      icon: ollamaOk ? Wifi : WifiOff,
      link: isAdmin ? '/models' : null,
    },
    {
      label: 'Chat Model',
      ok: !!chatModel,
      detail: chatModel ? `${chatModel} (${chatBackend})` : 'Not configured',
      icon: MessageSquare,
      link: isAdmin ? '/models' : null,
    },
    {
      label: 'Embedding Model',
      ok: !!embedModel,
      detail: embedModel ? `${embedModel} (${embedBackend})` : 'Not configured',
      icon: Database,
      link: isAdmin ? '/models' : null,
    },
  ]

  const allOk = checks.every(c => c.ok)
  const anyIssue = checks.some(c => !c.ok)

  if (!isAdmin && allOk) return null

  return (
    <div className="rounded-xl p-4 border flex flex-col sm:flex-row sm:items-center gap-3"
      style={{
        background: anyIssue ? 'rgba(245,158,11,0.06)' : 'rgba(52,211,153,0.06)',
        borderColor: anyIssue ? 'rgba(245,158,11,0.25)' : 'rgba(52,211,153,0.25)',
      }}>
      <div className="flex items-center gap-2 flex-shrink-0">
        {anyIssue
          ? <AlertCircle size={16} style={{ color: 'var(--warning)' }} />
          : <CheckCircle2 size={16} style={{ color: 'var(--success)' }} />}
        <span className="text-xs font-semibold" style={{ color: anyIssue ? 'var(--warning)' : 'var(--success)' }}>
          {anyIssue ? 'Setup needed' : 'System ready'}
        </span>
      </div>
      <div className="flex flex-wrap gap-3 flex-1">
        {checks.map(c => (
          <div key={c.label} className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full flex-shrink-0"
              style={{ background: c.ok ? 'var(--success)' : 'var(--warning)' }} />
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              <span style={{ color: 'var(--text-secondary)' }}>{c.label}:</span>{' '}
              {c.detail}
            </span>
          </div>
        ))}
      </div>
      {isAdmin && anyIssue && (
        <Link to="/setup"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold flex-shrink-0 transition-all hover:opacity-80"
          style={{ background: 'var(--accent)', color: '#fff' }}>
          <Settings size={12} /> Fix Setup
        </Link>
      )}
      {isAdmin && !anyIssue && (
        <Link to="/models"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium flex-shrink-0 transition-all hover:opacity-80"
          style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}>
          <Cpu size={12} /> Manage Models
        </Link>
      )}
    </div>
  )
}

export default function DashboardPage() {
  const user = useAuthStore(s => s.user)
  const { data: stats } = useQuery('doc-stats', () => documentsApi.stats().then(r => r.data))
  const { data: docs } = useQuery('recent-docs', () =>
    documentsApi.list({ limit: 5 }).then(r => r.data))
  const { data: sessions } = useQuery('recent-sessions', () =>
    chatApi.sessions().then(r => r.data))

  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            {greeting}, {user?.full_name?.split(' ')[0] || user?.username} 👋
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
            Here's your document intelligence overview
          </p>
        </div>
        <div className="flex gap-2">
          <Link to="/documents" className="btn-ghost flex items-center gap-1.5 text-sm">
            <Plus size={15} /> Upload
          </Link>
          <Link to="/chat" className="btn-primary flex items-center gap-1.5 text-sm">
            <MessageSquare size={15} /> New Chat
          </Link>
        </div>
      </div>

      {/* System health — shown to admins always, to users only when there's an issue */}
      <SystemHealthBar />

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard icon={FileText} label="Total Documents" value={stats?.total ?? '—'}
          sub={`${stats?.total_size_mb ?? 0} MB stored`} color="var(--accent)" />
        <StatCard icon={CheckCircle2} label="Indexed" value={stats?.indexed ?? '—'}
          sub="Ready for search" color="var(--success)" />
        <StatCard icon={Clock} label="Pending Index" value={stats?.pending ?? '—'}
          sub="Processing queue" color="var(--warning)" />
        <StatCard icon={MessageSquare} label="Chat Sessions" value={sessions?.length ?? '—'}
          sub="All time" color="#9b59f5" />
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Recent Documents */}
        <div className="rounded-xl elevated overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b"
            style={{ borderColor: 'var(--border-subtle)' }}>
            <h2 className="text-sm font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              Recent Documents
            </h2>
            <Link to="/documents" className="text-xs flex items-center gap-1 transition-colors"
              style={{ color: 'var(--accent)' }}>
              View all <ArrowRight size={12} />
            </Link>
          </div>
          <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {docs?.length === 0 && (
              <div className="px-5 py-8 text-center">
                <FileText size={32} className="mx-auto mb-2 opacity-20" style={{ color: 'var(--text-muted)' }} />
                <p className="text-sm" style={{ color: 'var(--text-muted)' }}>No documents yet</p>
                <Link to="/documents" className="text-xs mt-2 inline-block" style={{ color: 'var(--accent)' }}>
                  Upload your first document →
                </Link>
              </div>
            )}
            {docs?.slice(0, 5).map((doc: Document) => (
              <div key={doc.id} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-white/[0.02]">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                  style={{ background: 'var(--bg-overlay)' }}>
                  <FileText size={15} style={{ color: 'var(--accent)' }} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {doc.title || doc.original_filename}
                  </p>
                  <div className="flex items-center gap-2 mt-0.5">
                    <DocTypeBadge type={doc.doc_type} />
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {formatDistanceToNow(new Date(doc.created_at), { addSuffix: true })}
                    </span>
                  </div>
                </div>
                <div>
                  {doc.is_indexed
                    ? <CheckCircle2 size={14} style={{ color: 'var(--success)' }} />
                    : <AlertCircle size={14} style={{ color: 'var(--warning)' }} />
                  }
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Recent Chats */}
        <div className="rounded-xl elevated overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b"
            style={{ borderColor: 'var(--border-subtle)' }}>
            <h2 className="text-sm font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              Recent Chats
            </h2>
            <Link to="/chat" className="text-xs flex items-center gap-1" style={{ color: 'var(--accent)' }}>
              New chat <ArrowRight size={12} />
            </Link>
          </div>
          <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {sessions?.length === 0 && (
              <div className="px-5 py-8 text-center">
                <MessageSquare size={32} className="mx-auto mb-2 opacity-20" style={{ color: 'var(--text-muted)' }} />
                <p className="text-sm" style={{ color: 'var(--text-muted)' }}>No conversations yet</p>
                <Link to="/chat" className="text-xs mt-2 inline-block" style={{ color: 'var(--accent)' }}>
                  Start chatting →
                </Link>
              </div>
            )}
            {sessions?.slice(0, 5).map((session: ChatSession) => (
              <Link key={session.id} to={`/chat/${session.id}`}
                className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-white/[0.02] block">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                  style={{ background: 'var(--bg-overlay)' }}>
                  <MessageSquare size={15} style={{ color: '#9b59f5' }} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {session.title || 'Untitled Chat'}
                  </p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {session.model_used} · {formatDistanceToNow(new Date(session.created_at), { addSuffix: true })}
                  </p>
                </div>
              </Link>
            ))}
          </div>
        </div>
      </div>

      {/* Quick actions */}
      <div className="rounded-xl p-5 elevated">
        <h2 className="text-sm font-semibold mb-4" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
          Quick Actions
        </h2>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {[
            { label: 'Upload PDFs', desc: 'Add documents to library', icon: Plus, to: '/documents', color: 'var(--accent)' },
            { label: 'Chat with AI', desc: 'Ask questions about docs', icon: MessageSquare, to: '/chat', color: '#9b59f5' },
            { label: 'Browse Library', desc: 'View all documents', icon: FileText, to: '/documents', color: 'var(--success)' },
            { label: 'Storage Stats', desc: `${stats?.total_size_mb ?? 0} MB used`, icon: Database, to: '/documents', color: 'var(--warning)' },
            { label: 'Manage Models', desc: 'Install or remove AI models', icon: Cpu, to: '/models', color: '#60a5fa' },
          ].map(({ label, desc, icon: Icon, to, color }) => (
            <Link key={label} to={to}
              className="rounded-xl p-4 transition-all hover:scale-[1.02] cursor-pointer"
              style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)' }}>
              <div className="w-8 h-8 rounded-lg flex items-center justify-center mb-3"
                style={{ background: `${color}20` }}>
                <Icon size={16} style={{ color }} />
              </div>
              <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{label}</p>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{desc}</p>
            </Link>
          ))}
        </div>
      </div>
    </div>
  )
}
