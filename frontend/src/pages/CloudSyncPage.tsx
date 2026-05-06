import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import {
  Cloud, Plus, Trash2, RefreshCw, AlertCircle, Loader2, X, ExternalLink,
  Layers, HardDrive
} from 'lucide-react'
import { api } from '../services/api'
import toast from 'react-hot-toast'
import { formatDistanceToNow } from 'date-fns'

interface CloudSource {
  id: number
  provider: string
  name: string
  connection_uri: string
  sync_frequency: string
  status: 'pending' | 'syncing' | 'idle' | 'error'
  files_synced: number
  created_at: string
  last_sync_at: string | null
}

function AddSourceModal({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({
    provider: 'gdrive',
    name: '',
    connection_uri: '',
    sync_frequency: 'manual'
  })
  const [loading, setLoading] = useState(false)
  const qc = useQueryClient()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.name.trim() || !form.connection_uri.trim()) return
    setLoading(true)
    try {
      await api.post('/cloud-sources/', form)
      toast.success('Cloud source added')
      qc.invalidateQueries('cloud-sources')
      onClose()
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to add source')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.7)' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-lg rounded-2xl elevated animate-slide-up">
        <div className="flex items-center justify-between px-6 py-4 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2">
            <Cloud size={16} style={{ color: 'var(--accent)' }} />
            <h2 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              Add Cloud Source
            </h2>
          </div>
          <button onClick={onClose} style={{ color: 'var(--text-muted)' }}><X size={18} /></button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Provider
            </label>
            <select className="input-field" value={form.provider}
              onChange={e => setForm(p => ({ ...p, provider: e.target.value }))}>
              <option value="gdrive">Google Drive</option>
              <option value="s3">AWS S3</option>
              <option value="dropbox">Dropbox</option>
              <option value="onedrive">OneDrive</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Name
            </label>
            <input className="input-field" placeholder="e.g. Marketing Drive"
              value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} required />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Connection URI (Folder ID or S3 URL)
            </label>
            <input className="input-field" placeholder="e.g. s3://my-bucket/docs"
              value={form.connection_uri} onChange={e => setForm(p => ({ ...p, connection_uri: e.target.value }))} required />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Sync Frequency
            </label>
            <select className="input-field" value={form.sync_frequency}
              onChange={e => setForm(p => ({ ...p, sync_frequency: e.target.value }))}>
              <option value="manual">Manual</option>
              <option value="hourly">Hourly</option>
              <option value="daily">Daily</option>
            </select>
          </div>
        </form>

        <div className="flex justify-end gap-2 px-6 py-4 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button onClick={onClose} className="btn-ghost text-sm">Cancel</button>
          <button onClick={handleSubmit} disabled={loading || !form.name.trim()}
            className="btn-primary flex items-center gap-2 text-sm">
            {loading ? <Loader2 size={14} className="animate-spin" /> : <Cloud size={14} />}
            {loading ? 'Adding…' : 'Add Source'}
          </button>
        </div>
      </div>
    </div>
  )
}

function SourceCard({
  source,
  onDelete,
  onSync,
}: {
  source: CloudSource
  onDelete: (id: number) => void
  onSync: (id: number) => void
}) {
  return (
    <div className="rounded-xl elevated overflow-hidden transition-all">
      <div className="flex items-start gap-3 p-4">
        <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5"
          style={{ background: 'rgba(124,106,245,0.12)' }}>
          <HardDrive size={17} style={{ color: 'var(--accent)' }} />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="font-semibold text-sm truncate" style={{ color: 'var(--text-primary)' }}>
              {source.name}
            </p>
            <span className="text-xs px-2 py-0.5 rounded-md font-medium uppercase" style={{ background: 'rgba(52,211,153,0.1)', color: 'var(--success)' }}>
              {source.provider}
            </span>
          </div>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            URI: {source.connection_uri}
          </p>
          <div className="flex items-center gap-4 mt-2 flex-wrap">
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              <Layers size={10} className="inline mr-1" />
              {source.files_synced} files synced
            </span>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Sync: {source.sync_frequency}
            </span>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Last sync: {source.last_sync_at ? formatDistanceToNow(new Date(source.last_sync_at), { addSuffix: true }) : 'Never'}
            </span>
            {source.status === 'syncing' && (
              <span className="text-xs flex items-center gap-1" style={{ color: 'var(--accent)' }}>
                <Loader2 size={10} className="animate-spin" /> Syncing...
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button onClick={() => onSync(source.id)}
            disabled={source.status === 'syncing'}
            className="p-1.5 rounded-lg transition-colors hover:bg-blue-500/10"
            style={{ color: 'var(--text-muted)' }} title="Sync Now">
            <RefreshCw size={14} className={source.status === 'syncing' ? 'animate-spin' : ''} />
          </button>
          <button onClick={() => onDelete(source.id)}
            disabled={source.status === 'syncing'}
            className="p-1.5 rounded-lg transition-colors hover:bg-red-500/10 hover:text-red-400"
            style={{ color: 'var(--text-muted)' }} title="Delete">
            <Trash2 size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}

export default function CloudSyncPage() {
  const [showAdd, setShowAdd] = useState(false)
  const qc = useQueryClient()

  const { data: sources = [], isLoading } = useQuery(
    'cloud-sources',
    () => api.get('/cloud-sources/').then(r => r.data),
    { refetchInterval: 5000 }
  )

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.delete(`/cloud-sources/${id}`),
    onSuccess: () => {
      toast.success('Deleted')
      qc.invalidateQueries({ queryKey: ['cloud-sources'] })
    },
    onError: () => {
      toast.error('Delete failed')
    },
  })

  const syncMutation = useMutation({
    mutationFn: (id: number) => api.post(`/cloud-sources/${id}/sync`),
    onSuccess: () => {
      toast.success('Sync started')
      qc.invalidateQueries({ queryKey: ['cloud-sources'] })
    },
    onError: () => {
      toast.error('Sync failed')
    },
  })

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6 animate-fade-in">
      {showAdd && <AddSourceModal onClose={() => setShowAdd(false)} />}

      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Cloud Sync
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
            Connect cloud storage providers to automatically sync documents into DocuAIV2.
          </p>
        </div>
        <button onClick={() => setShowAdd(true)} className="btn-primary flex items-center gap-2 text-sm">
          <Plus size={15} /> Add Cloud Source
        </button>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[...Array(3)].map((_, i) => <div key={i} className="h-28 rounded-xl shimmer" />)}
        </div>
      ) : sources.length === 0 ? (
        <div className="rounded-xl elevated p-16 text-center">
          <Cloud size={48} className="mx-auto mb-4 opacity-20" style={{ color: 'var(--text-muted)' }} />
          <p className="text-lg font-semibold mb-2"
            style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            No cloud sources configured
          </p>
          <p className="text-sm mb-4" style={{ color: 'var(--text-muted)' }}>
            Connect Google Drive, S3, or OneDrive to automatically ingest documents.
          </p>
          <button onClick={() => setShowAdd(true)} className="btn-primary text-sm">
            Add Your First Source
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {sources.map((source: CloudSource) => (
            <SourceCard
              key={source.id}
              source={source}
              onDelete={id => { if (confirm('Delete this source?')) deleteMutation.mutate(id) }}
              onSync={id => syncMutation.mutate(id)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
