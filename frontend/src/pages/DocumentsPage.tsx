import { useState, useCallback } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import { useDropzone } from 'react-dropzone'
import {
  Upload, FileText, Trash2, RefreshCw, Search,
  CheckCircle2, Clock, X, Plus, MessageSquare, Loader2, Layers, Tag, AlertTriangle,
  Eye, ChevronLeft, ChevronRight, Edit3, Save, RotateCcw, Monitor, Download,
  History, CalendarClock, ShieldCheck, UserPlus, UserMinus, Mail, Heart,
} from 'lucide-react'
import { documentsApi, divisionsApi, adminApi } from '../services/api'
import { useNavigate, Link } from 'react-router-dom'
import { useSettingsStore } from '../store/settingsStore'
import { useAuthStore } from '../store/authStore'
import toast from 'react-hot-toast'
import { format } from 'date-fns'
import type { Document, Division, DocumentCategory, DocumentSubCategory } from '../types'
import clsx from 'clsx'

function FileIcon({ filename, size = 15 }: { filename: string; size?: number }) {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, { color: string; label: string }> = {
    pdf:   { color: '#f87171', label: 'PDF' },
    docx:  { color: '#60a5fa', label: 'DOC' },
    doc:   { color: '#60a5fa', label: 'DOC' },
    txt:   { color: '#9ca3af', label: 'TXT' },
    md:    { color: '#a78bfa', label: 'MD'  },
    csv:   { color: '#34d399', label: 'CSV' },
    xlsx:  { color: '#34d399', label: 'XLS' },
    xls:   { color: '#34d399', label: 'XLS' },
    pptx:  { color: '#fb923c', label: 'PPT' },
    ppt:   { color: '#fb923c', label: 'PPT' },
    png:   { color: '#f472b6', label: 'IMG' },
    jpg:   { color: '#f472b6', label: 'IMG' },
    jpeg:  { color: '#f472b6', label: 'IMG' },
    json:  { color: '#fbbf24', label: 'JSON'},
    html:  { color: '#f97316', label: 'HTML'},
  }
  const meta = map[ext] || { color: 'var(--text-muted)', label: ext.toUpperCase().slice(0,4) || 'FILE' }
  return (
    <div className="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 text-white"
      style={{ background: meta.color + '22', border: `1px solid ${meta.color}44` }}>
      <span className="text-[9px] font-bold" style={{ color: meta.color }}>{meta.label}</span>
    </div>
  )
}

function UploadModal({ onClose }: { onClose: () => void }) {
  const currentUser = useAuthStore(s => s.user)
  const isDivisionAdmin = currentUser?.role === 'division_admin'
  const [files, setFiles] = useState<File[]>([])
  const [fileTags, setFileTags] = useState<string[]>([])
  const [form, setForm] = useState({
    doc_type: '', is_public: false, auto_categorize: true,
    // Pre-select and lock division for division admins
    division_id: isDivisionAdmin && currentUser?.division_id ? String(currentUser.division_id) : '',
    category_id: '', subcategory_id: '',
  })
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const qc = useQueryClient()

  const { data: allDivisions = [] } = useQuery<Division[]>(
    'divisions-list', () => divisionsApi.list().then(r => r.data)
  )
  // Division admins only see their own division
  const divisions = isDivisionAdmin && currentUser?.division_id
    ? (allDivisions as Division[]).filter(d => d.id === currentUser.division_id)
    : allDivisions
  const { data: categories = [] } = useQuery<DocumentCategory[]>(
    ['categories-for-division', form.division_id],
    () => divisionsApi.categories(parseInt(form.division_id)).then(r => r.data),
    { enabled: !!form.division_id }
  )
  const { data: uploadSubcategories = [] } = useQuery<DocumentSubCategory[]>(
    ['subcategories-for-upload', form.category_id],
    () => divisionsApi.subcategories(parseInt(form.category_id)).then(r => r.data),
    { enabled: !!form.category_id }
  )

  const onDrop = useCallback((accepted: File[]) => {
    const ALLOWED = ['.pdf','.docx','.doc','.txt','.md','.csv','.tsv',
      '.json','.jsonl','.xlsx','.xls','.pptx','.ppt','.html','.htm',
      '.xml','.epub','.eml','.msg','.rtf','.odt','.png','.jpg','.jpeg','.tiff']
    const valid = accepted.filter(f => ALLOWED.some(ext => f.name.toLowerCase().endsWith(ext)))
    setFiles((prev: File[]) => [...prev, ...valid])
    setFileTags((prev: string[]) => [...prev, ...valid.map(() => '')])
  }, [])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      'application/pdf': ['.pdf'],
      'application/msword': ['.doc'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
      'text/plain': ['.txt', '.md'],
      'text/csv': ['.csv'],
      'application/json': ['.json'],
      'application/vnd.ms-excel': ['.xls'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
      'application/vnd.ms-powerpoint': ['.ppt'],
      'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['.pptx'],
      'image/*': ['.png', '.jpg', '.jpeg', '.tiff'],
    },
    multiple: true,
  })

  const handleUpload = async () => {
    if (!files.length) return
    setUploading(true)
    let success = 0
    for (let i = 0; i < files.length; i++) {
      const fd = new FormData()
      fd.append('file', files[i])
      if (form.doc_type) fd.append('doc_type', form.doc_type)
      if (form.division_id) fd.append('division_id', form.division_id)
      if (form.category_id) fd.append('category_id', form.category_id)
      if (form.subcategory_id) fd.append('subcategory_id', form.subcategory_id)
      const tags = fileTags[i] || ''
      if (tags.trim()) fd.append('tags', tags)
      fd.append('is_public', String(form.is_public))
      fd.append('auto_categorize', String(form.auto_categorize))
      try {
        await documentsApi.upload(fd)
        success++
      } catch {
        toast.error(`Failed: ${files[i].name}`)
      }
      setProgress(Math.round(((i + 1) / files.length) * 100))
    }
    if (success > 0) {
      toast.success(`${success} document(s) uploaded and queued for indexing`)
      qc.invalidateQueries('docs')
      qc.invalidateQueries('doc-stats')
      onClose()
    }
    setUploading(false)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.7)' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-lg rounded-2xl elevated animate-slide-up">
        <div className="flex items-center justify-between px-6 py-4 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}>
          <h2 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Upload Documents
          </h2>
          <button onClick={onClose} style={{ color: 'var(--text-muted)' }}><X size={18} /></button>
        </div>

        <div className="p-6 space-y-4">
          {/* Drop zone */}
          <div {...getRootProps()} className={clsx(
            'border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all',
            isDragActive ? 'border-purple-500 bg-purple-500/5' : 'hover:border-purple-500/50'
          )} style={{ borderColor: isDragActive ? 'var(--accent)' : 'var(--border)' }}>
            <input {...getInputProps()} />
            <Upload size={28} className="mx-auto mb-3" style={{ color: 'var(--accent)' }} />
            <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              {isDragActive ? 'Drop files here' : 'Drag & drop files, or click to browse'}
            </p>
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>PDF, DOCX, TXT, CSV, XLSX, PPTX, images & more · Max 100MB</p>
          </div>

          {files.length > 0 && (
            <div className="max-h-52 overflow-y-auto space-y-1.5">
              {files.map((f, i) => (
                <div key={i} className="rounded-lg px-3 py-2 space-y-1.5"
                  style={{ background: 'var(--bg-overlay)' }}>
                  <div className="flex items-center gap-2">
                    <FileIcon filename={f.name} size={13} />
                    <span className="text-xs flex-1 truncate" style={{ color: 'var(--text-secondary)' }}>{f.name}</span>
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {(f.size / 1024 / 1024).toFixed(1)}MB
                    </span>
                    <button onClick={() => {
                      setFiles((prev: File[]) => prev.filter((_, j) => j !== i))
                      setFileTags((prev: string[]) => prev.filter((_, j) => j !== i))
                    }} style={{ color: 'var(--text-muted)' }}><X size={12} /></button>
                  </div>
                  <input
                    className="input-field text-xs py-1 w-full"
                    placeholder="Tags for this file (comma separated)"
                    value={fileTags[i] || ''}
                    onChange={e => setFileTags((prev: string[]) => {
                      const next = [...prev]
                      next[i] = e.target.value
                      return next
                    })}
                  />
                </div>
              ))}
            </div>
          )}

          {/* Division + Category */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Division
              </label>
              {isDivisionAdmin ? (
                <div className="input-field text-sm flex items-center gap-1.5"
                  style={{ color: 'var(--text-primary)', cursor: 'not-allowed', opacity: 0.8 }}>
                  {divisions[0]?.name ?? '—'}
                </div>
              ) : (
                <select className="input-field text-sm"
                  value={form.division_id}
                  onChange={e => setForm(f => ({ ...f, division_id: e.target.value, category_id: '', subcategory_id: '' }))}>
                  <option value="">Select division…</option>
                  {(divisions as Division[]).map((d: Division) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Category
              </label>
              <select className="input-field text-sm"
                value={form.category_id}
                onChange={e => setForm(f => ({ ...f, category_id: e.target.value, subcategory_id: '' }))}
                disabled={!form.division_id}>
                <option value="">Select category…</option>
                {categories.map((c: DocumentCategory) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Sub-category — shown when a category is selected */}
          {form.category_id && (
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Sub-category
              </label>
              <select className="input-field text-sm"
                value={form.subcategory_id}
                onChange={e => setForm(f => ({ ...f, subcategory_id: e.target.value }))}>
                <option value="">Select sub-category… (optional)</option>
                {uploadSubcategories.map((s: DocumentSubCategory) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Doc type */}
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Document Type
            </label>
            <select className="input-field text-sm"
              value={form.doc_type}
              onChange={e => setForm({ ...form, doc_type: e.target.value })}>
              <option value="">Auto-detect</option>
              {['policy','lease','contract','invoice','other'].map(t => (
                <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-2 cursor-pointer mt-4">
            <input
              type="checkbox"
              checked={form.auto_categorize}
              onChange={e => setForm({ ...form, auto_categorize: e.target.checked })}
              className="rounded border-gray-600 bg-gray-800 text-purple-600 focus:ring-purple-500"
            />
            <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              Auto-categorize with AI
            </span>
          </label>
          <p className="text-xs ml-6" style={{ color: 'var(--text-muted)' }}>
            Automatically extract tags, summary, and assign categories after OCR is complete.
          </p>

          {uploading && (
            <div>
              <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                <span>Uploading…</span><span>{progress}%</span>
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-overlay)' }}>
                <div className="h-full rounded-full transition-all" style={{ width: `${progress}%`, background: 'var(--accent)' }} />
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-6 py-4 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button onClick={onClose} className="btn-ghost text-sm">Cancel</button>
          <button
            onClick={handleUpload}
            disabled={uploading || files.length === 0}
            className="btn-primary flex items-center gap-2 text-sm">
            {uploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
            {uploading ? 'Uploading…' : `Upload ${files.length > 0 ? `(${files.length})` : ''}`}
          </button>
        </div>
      </div>
    </div>
  )
}

function ChunkViewerModal({ doc, onClose }: { doc: Document; onClose: () => void }) {
  const [page, setPage] = useState(1)
  const [editingChunk, setEditingChunk] = useState<string | null>(null)
  const [editContent, setEditContent] = useState('')
  const limit = 20
  const qc = useQueryClient()

  const { data, isLoading, refetch } = useQuery(
    ['doc-chunks', doc.id, page],
    () => documentsApi.chunks(doc.id, page, limit).then(r => r.data),
    { keepPreviousData: true }
  )

  const updateChunkMutation = useMutation({
    mutationFn: ({ chunkId, content }: { chunkId: string; content: string }) =>
      documentsApi.updateChunk(doc.id, chunkId, content),
    onSuccess: (res) => {
      if (res.data?.llm_corrected) {
        toast.success('Chunk saved with LLM correction applied')
      } else {
        toast.success('Chunk updated successfully')
      }
      refetch()
      setEditingChunk(null)
      setEditContent('')
    },
    onError: () => toast.error('Failed to update chunk'),
  })

  const handleEdit = (chunk: { chunk_id: string; content: string }) => {
    setEditingChunk(chunk.chunk_id)
    setEditContent(chunk.content)
  }

  const handleSave = () => {
    if (editingChunk && editContent.trim()) {
      updateChunkMutation.mutate({ chunkId: editingChunk, content: editContent.trim() })
    }
  }

  const handleCancel = () => {
    setEditingChunk(null)
    setEditContent('')
  }

  const totalPages = data ? Math.ceil(data.total / limit) : 0

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.75)' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-2xl rounded-2xl elevated animate-slide-up flex flex-col"
        style={{ maxHeight: '85vh' }}>
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="min-w-0">
            <h2 className="font-semibold truncate" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              {doc.title || doc.original_filename}
            </h2>
            {data && (
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {data.total} chunk{data.total !== 1 ? 's' : ''}
              </p>
            )}
          </div>
          <button onClick={onClose} style={{ color: 'var(--text-muted)' }}><X size={18} /></button>
        </div>

        {/* Chunk list */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {isLoading ? (
            [...Array(5)].map((_, i) => (
              <div key={i} className="h-20 rounded-xl shimmer" />
            ))
          ) : !data?.chunks.length ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <FileText size={32} className="mb-3 opacity-20" style={{ color: 'var(--text-muted)' }} />
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                {doc.is_indexed ? 'No chunks found' : 'Document not yet indexed'}
              </p>
            </div>
          ) : (
            data.chunks.map((chunk: { chunk_id: string; chunk_index: number; content: string }) => (
              <div key={chunk.chunk_id} className="rounded-xl p-4"
                style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono px-2 py-0.5 rounded-md"
                      style={{ background: 'var(--accent)18', color: 'var(--accent)', border: '1px solid var(--accent)30' }}>
                      #{chunk.chunk_index + 1}
                    </span>
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {chunk.content.length} chars
                    </span>
                  </div>
                  {editingChunk !== chunk.chunk_id && (
                    <button
                      onClick={() => handleEdit(chunk)}
                      className="p-1 rounded-md transition-colors hover:bg-blue-500/10"
                      style={{ color: 'var(--text-muted)' }}
                      title="Edit chunk">
                      <Edit3 size={14} />
                    </button>
                  )}
                </div>
                {editingChunk === chunk.chunk_id ? (
                  <div className="space-y-3">
                    <textarea
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full min-h-24 p-3 rounded-lg text-sm resize-y"
                      style={{
                        background: 'var(--bg-overlay)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-primary)',
                        fontFamily: 'inherit'
                      }}
                      placeholder="Enter chunk content..."
                    />
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleSave}
                        disabled={updateChunkMutation.isLoading || !editContent.trim()}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs transition-colors disabled:opacity-50"
                        style={{ background: 'var(--accent)', color: 'white' }}>
                        {updateChunkMutation.isLoading ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                        Save
                      </button>
                      <button
                        onClick={handleCancel}
                        disabled={updateChunkMutation.isLoading}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs transition-colors"
                        style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)' }}>
                        <RotateCcw size={12} />
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
                    {chunk.content}
                  </p>
                )}
              </div>
            ))
          )}
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-6 py-3 border-t flex-shrink-0"
            style={{ borderColor: 'var(--border-subtle)' }}>
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
              className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg transition-colors disabled:opacity-40"
              style={{ color: 'var(--text-secondary)', background: 'var(--bg-overlay)' }}>
              <ChevronLeft size={13} /> Prev
            </button>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Page {page} of {totalPages}
            </span>
            <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}
              className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg transition-colors disabled:opacity-40"
              style={{ color: 'var(--text-secondary)', background: 'var(--bg-overlay)' }}>
              Next <ChevronRight size={13} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

const DESKTOP_DOWNLOADS = [
  { label: 'Windows Installer',    file: 'DocuAI Uploader Setup 1.0.0.exe',       icon: '🪟', hint: 'Windows 10 / 11 (64-bit)' },
  { label: 'Linux AppImage',       file: 'DocuAI Uploader-1.0.0.AppImage',         icon: '🐧', hint: 'Universal Linux — chmod +x then run' },
  { label: 'Ubuntu / Debian Package', file: 'docuai-uploader_1.0.0_amd64.deb',    icon: '📦', hint: 'sudo dpkg -i docuai-uploader*.deb' },
]

function DesktopDownloadModal({ onClose }: { onClose: () => void }) {
  const base = window.location.origin
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 460 }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2">
            <Monitor size={18} style={{ color: 'var(--accent)' }} />
            <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>Desktop Utility</h2>
          </div>
          <button onClick={onClose} className="btn-ghost p-1"><X size={16} /></button>
        </div>

        <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>
          Upload documents directly from your computer without opening a browser.
          Enter your server URL and credentials on first launch.
        </p>

        <div className="space-y-2">
          {DESKTOP_DOWNLOADS.map(({ label, file, icon, hint }) => (
            <a
              key={file}
              href={`${base}/downloads/${encodeURIComponent(file)}`}
              download={file}
              className="flex items-center gap-3 p-3 rounded-xl border transition-all duration-150 hover:opacity-80"
              style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', textDecoration: 'none' }}
            >
              <span className="text-2xl">{icon}</span>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{label}</p>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{hint}</p>
              </div>
              <Download size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            </a>
          ))}
        </div>

        <p className="text-xs mt-4" style={{ color: 'var(--text-muted)' }}>
          Files are placed on the server by the admin. Contact your admin if a download link returns 404.
        </p>
      </div>
    </div>
  )
}

// ── Version History Modal ────────────────────────────────────────────────────
function VersionHistoryModal({ doc, onClose }: { doc: Document; onClose: () => void }) {
  const qc = useQueryClient()
  const { data: versions = [], isLoading } = useQuery(
    ['doc-versions', doc.id],
    () => documentsApi.versions(doc.id).then(r => r.data)
  )
  const [snapshotting, setSnapshotting] = useState(false)

  const handleSnapshot = async () => {
    setSnapshotting(true)
    try {
      await documentsApi.createVersionSnapshot(doc.id)
      toast.success('Version snapshot saved')
      qc.invalidateQueries(['doc-versions', doc.id])
    } catch {
      toast.error('Failed to save snapshot')
    } finally {
      setSnapshotting(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 500 }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2">
            <History size={18} style={{ color: 'var(--accent)' }} />
            <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
              Version History
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={handleSnapshot} disabled={snapshotting}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg transition-colors"
              style={{ background: 'var(--accent)', color: 'white' }}>
              {snapshotting ? <Loader2 size={12} className="animate-spin" /> : <History size={12} />}
              Save Snapshot
            </button>
            <button onClick={onClose} className="btn-ghost p-1"><X size={16} /></button>
          </div>
        </div>
        <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>
          {doc.title || doc.original_filename}
        </p>
        {isLoading ? (
          <div className="space-y-2">{[...Array(3)].map((_, i) => <div key={i} className="h-10 rounded-lg shimmer" />)}</div>
        ) : versions.length === 0 ? (
          <p className="text-xs text-center py-6" style={{ color: 'var(--text-muted)' }}>
            No version snapshots yet. Click "Save Snapshot" to create one.
          </p>
        ) : (
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {versions.map((v: any) => (
              <div key={v.id} className="flex items-center gap-3 px-3 py-2.5 rounded-xl"
                style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)' }}>
                <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                  style={{ background: 'var(--accent)20', color: 'var(--accent)', fontSize: 11, fontWeight: 700 }}>
                  v{v.version_number}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>{v.filename}</p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {v.page_count ? `${v.page_count} pages · ` : ''}
                    {v.file_size ? `${(v.file_size / 1024).toFixed(0)} KB · ` : ''}
                    {v.created_at ? format(new Date(v.created_at), 'MMM d, yyyy HH:mm') : '—'}
                  </p>
                </div>
                <span className="text-xs px-2 py-0.5 rounded-full"
                  style={{ background: 'rgba(52,211,153,0.1)', color: '#34d399' }}>
                  {v.index_status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Expiry Modal ──────────────────────────────────────────────────────────────
function ExpiryModal({ doc, onClose }: { doc: Document; onClose: () => void }) {
  const qc = useQueryClient()
  const [expiresAt, setExpiresAt] = useState<string>(
    (doc as any).expires_at ? new Date((doc as any).expires_at).toISOString().slice(0, 10) : ''
  )
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      await documentsApi.setExpiry(doc.id, expiresAt || null)
      toast.success(expiresAt ? 'Expiry date set' : 'Expiry cleared')
      qc.invalidateQueries(['docs'])
      onClose()
    } catch {
      toast.error('Failed to update expiry')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 380 }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2">
            <CalendarClock size={18} style={{ color: '#f59e0b' }} />
            <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>Set Expiry Date</h2>
          </div>
          <button onClick={onClose} className="btn-ghost p-1"><X size={16} /></button>
        </div>
        <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>
          {doc.title || doc.original_filename}
        </p>
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Expires on (leave blank to disable)
            </label>
            <input type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)}
              className="input-field text-sm w-full" />
          </div>
          {expiresAt && (
            <p className="text-xs" style={{ color: '#f59e0b' }}>
              Document will be marked expired after this date and hidden from search.
            </p>
          )}
          <div className="flex items-center gap-2 pt-2">
            <button onClick={handleSave} disabled={saving}
              className="btn-primary flex items-center gap-2 text-sm flex-1">
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {expiresAt ? 'Set Expiry' : 'Clear Expiry'}
            </button>
            <button onClick={onClose} className="btn-secondary text-sm px-4">Cancel</button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Access Control Modal ──────────────────────────────────────────────────────
function AccessControlModal({ doc, onClose }: { doc: Document; onClose: () => void }) {
  const qc = useQueryClient()
  const [newUserId, setNewUserId] = useState('')
  const [granting, setGranting] = useState(false)

  const { data: grants = [], isLoading } = useQuery(
    ['doc-access', doc.id],
    () => documentsApi.listAccess(doc.id).then(r => r.data)
  )
  const { data: users = [] } = useQuery('admin-users', () => adminApi.users().then(r => r.data))

  const handleGrant = async () => {
    if (!newUserId) return
    setGranting(true)
    try {
      await documentsApi.grantAccess(doc.id, parseInt(newUserId))
      toast.success('Access granted')
      qc.invalidateQueries(['doc-access', doc.id])
      setNewUserId('')
    } catch {
      toast.error('Failed to grant access')
    } finally {
      setGranting(false)
    }
  }

  const handleRevoke = async (userId: number) => {
    try {
      await documentsApi.revokeAccess(doc.id, userId)
      toast.success('Access revoked')
      qc.invalidateQueries(['doc-access', doc.id])
    } catch {
      toast.error('Failed to revoke access')
    }
  }

  const grantedUserIds = new Set((grants as any[]).map((g: any) => g.user_id))
  const availableUsers = (users as any[]).filter((u: any) => !grantedUserIds.has(u.id))

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2">
            <ShieldCheck size={18} style={{ color: '#818cf8' }} />
            <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>Document Access</h2>
          </div>
          <button onClick={onClose} className="btn-ghost p-1"><X size={16} /></button>
        </div>
        <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>
          {doc.title || doc.original_filename}
        </p>

        {/* Grant access */}
        <div className="flex items-center gap-2 mb-4">
          <select className="input-field text-sm flex-1"
            value={newUserId} onChange={e => setNewUserId(e.target.value)}>
            <option value="">Select user to grant access…</option>
            {availableUsers.map((u: any) => (
              <option key={u.id} value={u.id}>{u.full_name || u.username} ({u.email})</option>
            ))}
          </select>
          <button onClick={handleGrant} disabled={!newUserId || granting}
            className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg transition-colors disabled:opacity-50"
            style={{ background: 'var(--accent)', color: 'white' }}>
            {granting ? <Loader2 size={12} className="animate-spin" /> : <UserPlus size={12} />}
            Grant
          </button>
        </div>

        {/* Current grants */}
        {isLoading ? (
          <div className="space-y-2">{[...Array(2)].map((_, i) => <div key={i} className="h-10 rounded-lg shimmer" />)}</div>
        ) : (grants as any[]).length === 0 ? (
          <p className="text-xs text-center py-4" style={{ color: 'var(--text-muted)' }}>
            No per-user access grants. Document uses division/public visibility.
          </p>
        ) : (
          <div className="space-y-2 max-h-56 overflow-y-auto">
            {(grants as any[]).map((g: any) => {
              const u = (users as any[]).find((u: any) => u.id === g.user_id)
              return (
                <div key={g.id} className="flex items-center gap-3 px-3 py-2 rounded-xl"
                  style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)' }}>
                  <div className="w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0"
                    style={{ background: '#818cf820', color: '#818cf8', fontSize: 11, fontWeight: 700 }}>
                    {(u?.full_name || u?.username || '?').charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                      {u?.full_name || u?.username || `User #${g.user_id}`}
                    </p>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {g.can_read ? 'Read' : ''}
                      {g.can_read && g.can_chat ? ' · ' : ''}
                      {g.can_chat ? 'Chat' : ''}
                    </p>
                  </div>
                  <button onClick={() => handleRevoke(g.user_id)}
                    className="p-1 rounded-md transition-colors hover:bg-red-500/10"
                    style={{ color: 'var(--text-muted)' }} title="Revoke access">
                    <UserMinus size={13} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Email Import Modal ────────────────────────────────────────────────────────
function EmailImportModal({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const qc = useQueryClient()

  const handleImport = async () => {
    if (!file) return
    setUploading(true)
    try {
      const form = new FormData()
      form.append('file', file)
      await import('../services/api').then(({ api }) =>
        api.post('/documents/import-email', form, { headers: { 'Content-Type': 'multipart/form-data' } })
      )
      toast.success('Email imported and queued for indexing.')
      qc.invalidateQueries('documents')
      onClose()
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || 'Import failed.')
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-2xl border p-6 space-y-4"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between">
          <h2 className="font-semibold" style={{ color: 'var(--text-primary)' }}>Import Email</h2>
          <button onClick={onClose} style={{ color: 'var(--text-muted)' }}><X size={16} /></button>
        </div>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Upload a <strong>.eml</strong> or <strong>.msg</strong> email file to index it alongside your documents.
        </p>
        <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed rounded-xl p-6 cursor-pointer transition-colors"
          style={{ borderColor: file ? 'var(--accent)' : 'var(--border-subtle)' }}>
          <input type="file" accept=".eml,.msg" className="hidden"
            onChange={e => setFile(e.target.files?.[0] ?? null)} />
          <Mail size={24} style={{ color: file ? 'var(--accent)' : 'var(--text-muted)' }} />
          <span className="text-sm" style={{ color: file ? 'var(--text-primary)' : 'var(--text-muted)' }}>
            {file ? file.name : 'Click to select .eml or .msg file'}
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
            Cancel
          </button>
          <button onClick={handleImport} disabled={!file || uploading}
            className="flex items-center gap-1.5 px-4 py-2 text-sm rounded-lg text-white disabled:opacity-50"
            style={{ background: 'var(--accent)' }}>
            {uploading ? <Loader2 size={13} className="animate-spin" /> : <Mail size={13} />}
            Import
          </button>
        </div>
      </div>
    </div>
  )
}

const hasDocsInProgress = (docs?: Document[]) =>
  (docs ?? []).some(d => !d.is_indexed && d.index_status !== 'failed')

export default function DocumentsPage() {
  const { settings } = useSettingsStore()
  const currentUser = useAuthStore(s => s.user)
  const isDivisionAdmin = currentUser?.role === 'division_admin'
  const isAdminLike = currentUser?.role === 'admin' || currentUser?.role === 'division_admin'
  const [showUpload, setShowUpload] = useState(false)
  const [showDesktopDownload, setShowDesktopDownload] = useState(false)
  const [showEmailImport, setShowEmailImport] = useState(false)
  const [chunkViewDoc, setChunkViewDoc] = useState<Document | null>(null)
  const [versionsDoc, setVersionsDoc] = useState<Document | null>(null)
  const [expiryDoc, setExpiryDoc] = useState<Document | null>(null)
  const [accessDoc, setAccessDoc] = useState<Document | null>(null)
  const [search, setSearch] = useState('')
  // Division admins are locked to their own division
  const [divisionFilter, setDivisionFilter] = useState<number | null>(
    isDivisionAdmin && currentUser?.division_id ? currentUser.division_id : null
  )
  const [categoryFilter, setCategoryFilter] = useState<number | null>(null)
  const [subcategoryFilter, setSubcategoryFilter] = useState<number | null>(null)
  const qc = useQueryClient()
  const navigate = useNavigate()

  const { data: allDivisions = [] } = useQuery<Division[]>(
    'divisions-list', () => divisionsApi.list().then(r => r.data)
  )
  // Division admins only see their own division in the filter bar
  const divisions = isDivisionAdmin && currentUser?.division_id
    ? (allDivisions as Division[]).filter(d => d.id === currentUser.division_id)
    : allDivisions
  const { data: filterCategories = [] } = useQuery<DocumentCategory[]>(
    ['filter-categories', divisionFilter],
    () => divisionsApi.categories(divisionFilter!).then(r => r.data),
    { enabled: !!divisionFilter }
  )
  const { data: filterSubcategories = [] } = useQuery<DocumentSubCategory[]>(
    ['filter-subcategories', categoryFilter],
    () => divisionsApi.subcategories(categoryFilter!).then((r: { data: DocumentSubCategory[] }) => r.data),
    { enabled: !!categoryFilter, staleTime: 0 }
  )

  const { data: docs = [], isLoading } = useQuery(
    ['docs', search, divisionFilter, categoryFilter, subcategoryFilter],
    () => documentsApi.list({
      search: search || undefined,
      division_id: divisionFilter || undefined,
      category_id: categoryFilter || undefined,
      subcategory_id: subcategoryFilter || undefined,
      limit: 100,
    }).then(r => r.data),
    {
      keepPreviousData: true,
      // Follow the indexing status live while any document is still processing
      refetchInterval: (data) => hasDocsInProgress(data) ? 5000 : false,
    }
  )
  const { data: stats } = useQuery(
    'doc-stats',
    () => documentsApi.stats().then(r => r.data),
    { refetchInterval: hasDocsInProgress(docs) ? 5000 : false }
  )

  const deleteMutation = useMutation({
    mutationFn: (id: number) => documentsApi.delete(id),
    onSuccess: () => {
      toast.success('Document deleted')
      qc.invalidateQueries({ queryKey: ['docs'] })
      qc.invalidateQueries({ queryKey: ['doc-stats'] })
    },
    onError: () => toast.error('Delete failed'),
  })

  const reindexMutation = useMutation({
    mutationFn: (id: number) => documentsApi.reindex(id),
    onSuccess: () => {
      toast.success('Reindexing started')
      setTimeout(() => qc.invalidateQueries({ queryKey: ['docs'] }), 2000)
    },
  })

  const handleDelete = (doc: Document) => {
    if (confirm(`Delete "${doc.title || doc.original_filename}"? This cannot be undone.`)) {
      deleteMutation.mutate(doc.id)
    }
  }

  const divisionMap = Object.fromEntries(divisions.map((d: Division) => [d.id, d]))
  const categoryMap = Object.fromEntries(filterCategories.map((c: DocumentCategory) => [c.id, c]))

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 animate-fade-in">
      {showUpload && <UploadModal onClose={() => setShowUpload(false)} />}
      {showEmailImport && <EmailImportModal onClose={() => setShowEmailImport(false)} />}
      {chunkViewDoc && <ChunkViewerModal doc={chunkViewDoc} onClose={() => setChunkViewDoc(null)} />}
      {showDesktopDownload && <DesktopDownloadModal onClose={() => setShowDesktopDownload(false)} />}
      {versionsDoc && <VersionHistoryModal doc={versionsDoc} onClose={() => setVersionsDoc(null)} />}
      {expiryDoc && <ExpiryModal doc={expiryDoc} onClose={() => setExpiryDoc(null)} />}
      {accessDoc && <AccessControlModal doc={accessDoc} onClose={() => setAccessDoc(null)} />}

      {/* Model setup guard */}
      {(!settings.default_model || !settings.embedding_model) && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-xl border"
          style={{ background: 'rgba(245,158,11,0.08)', borderColor: 'rgba(245,158,11,0.3)' }}>
          <AlertTriangle size={16} className="flex-shrink-0 mt-0.5" style={{ color: '#f59e0b' }} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold" style={{ color: '#f59e0b' }}>AI models not configured</p>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              Documents can be uploaded but won't be indexed until a chat model and embedding model are set.{' '}
              <Link to="/models" className="underline font-medium" style={{ color: '#f59e0b' }}>
                Configure models →
              </Link>
            </p>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Document Library
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
            {stats?.total ?? 0} documents · {stats?.indexed ?? 0} indexed · {stats?.total_size_mb ?? 0} MB
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setShowDesktopDownload(true)} className="btn-secondary flex items-center gap-2 text-sm">
            <Monitor size={15} /> Desktop Utility
          </button>
          {isAdminLike && (
            <button onClick={() => setShowEmailImport(true)} className="btn-secondary flex items-center gap-2 text-sm">
              <Mail size={15} /> Import Email
            </button>
          )}
          <button onClick={() => setShowUpload(true)} className="btn-primary flex items-center gap-2 text-sm">
            <Plus size={15} /> Upload Documents
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 items-center">
        <div className="relative flex-1 min-w-48">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
          <input className="input-field pl-9 text-sm" placeholder="Search documents…"
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>

        {/* Division filter — hidden for division_admin (locked to their division) */}
        {!isDivisionAdmin && (
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
            <Layers size={12} style={{ color: 'var(--accent)' }} />
            <select className="bg-transparent outline-none text-xs"
              style={{ color: 'var(--text-secondary)' }}
              value={divisionFilter || ''}
              onChange={e => {
                setDivisionFilter(e.target.value ? parseInt(e.target.value) : null)
                setCategoryFilter(null)
              }}>
              <option value="">All Divisions</option>
              {(divisions as Division[]).map((d: Division) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>
        )}

        {/* Category filter — shown only when a division is selected */}
        {divisionFilter && (
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
            <Tag size={12} style={{ color: 'var(--accent)' }} />
            <select className="bg-transparent outline-none text-xs"
              style={{ color: 'var(--text-secondary)' }}
              value={categoryFilter || ''}
              onChange={e => { setCategoryFilter(e.target.value ? parseInt(e.target.value) : null); setSubcategoryFilter(null) }}>
              <option value="">All Categories</option>
              {filterCategories.map((c: DocumentCategory) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
        )}

        {/* Sub-category filter — shown only when a category is selected */}
        {categoryFilter && filterSubcategories.length > 0 && (
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
            <Tag size={12} style={{ color: '#60A5FA' }} />
            <select className="bg-transparent outline-none text-xs"
              style={{ color: 'var(--text-secondary)' }}
              value={subcategoryFilter || ''}
              onChange={e => setSubcategoryFilter(e.target.value ? parseInt(e.target.value) : null)}>
              <option value="">All Sub-categories</option>
              {filterSubcategories.map((s: DocumentSubCategory) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Document Grid */}
      {isLoading ? (
        <div className="grid gap-3">
          {[...Array(6)].map((_, i) => <div key={i} className="h-20 rounded-xl shimmer" />)}
        </div>
      ) : docs.length === 0 ? (
        <div className="rounded-xl elevated p-16 text-center">
          <FileText size={48} className="mx-auto mb-4 opacity-20" style={{ color: 'var(--text-muted)' }} />
          <p className="text-lg font-semibold mb-2" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            {search ? 'No results found' : 'No documents yet'}
          </p>
          <p className="text-sm mb-4" style={{ color: 'var(--text-muted)' }}>
            {search ? 'Try a different search term' : 'Upload your documents to get started'}
          </p>
          {!search && (
            <button onClick={() => setShowUpload(true)} className="btn-primary text-sm">
              Upload Documents
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-xl elevated overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                {['Document', 'Division / Category', 'Type', 'Pages', 'Size', 'Status', 'Uploaded', 'Actions'].map(h => (
                  <th key={h} className="px-4 py-3 text-left text-xs font-semibold"
                    style={{ color: 'var(--text-muted)', background: 'var(--bg-overlay)' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {docs.map((doc: Document) => {
                const div = doc.division_id ? divisionMap[doc.division_id] : null
                const cat = doc.category_id ? categoryMap[doc.category_id] : null
                return (
                  <tr key={doc.id} className="transition-colors hover:bg-white/[0.015] group">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <FileIcon filename={doc.original_filename} />
                        <div className="min-w-0">
                          <p className="font-medium truncate max-w-xs" style={{ color: 'var(--text-primary)' }}>
                            {doc.title || doc.original_filename}
                          </p>
                          {doc.tags?.length > 0 && (
                            <div className="flex gap-1 mt-0.5">
                              {doc.tags.slice(0, 2).map(tag => (
                                <span key={tag} className="text-xs px-1.5 py-0.5 rounded"
                                  style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
                                  {tag}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Division / Category */}
                    <td className="px-4 py-3">
                      <div className="space-y-1">
                        {div ? (
                          <div className="flex items-center gap-1">
                            <span className="text-xs px-2 py-0.5 rounded-full font-medium"
                              style={{ background: (div.color || '#7C6AF5') + '22', color: div.color || '#7C6AF5', border: `1px solid ${div.color || '#7C6AF5'}44` }}>
                              {div.name}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>—</span>
                        )}
                        {cat && (
                          <span className="text-xs px-1.5 py-0.5 rounded"
                            style={{ background: (cat.color || '#34D399') + '18', color: cat.color || '#34D399' }}>
                            {cat.name}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3">
                      <span className="text-xs px-2 py-0.5 rounded-full"
                        style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                        {doc.doc_type || 'other'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {doc.page_count ?? '—'}
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {doc.file_size ? `${(doc.file_size / 1024 / 1024).toFixed(1)} MB` : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col gap-1">
                        {doc.is_indexed ? (
                          <span className="flex items-center gap-1 text-xs" style={{ color: 'var(--success)' }}>
                            <CheckCircle2 size={12} /> Indexed
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 text-xs" style={{ color: 'var(--warning)' }}>
                            <Clock size={12} /> {doc.index_status || 'Pending'}
                          </span>
                        )}
                        {doc.is_indexed && doc.unclear_pages && (
                          <span className="flex items-start gap-1 text-xs" style={{ color: 'var(--warning)', maxWidth: '14rem' }}
                            title={`These pages were hard to read. Check important figures against the original.\nPages: ${doc.unclear_pages}`}>
                            <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
                            <span className="line-clamp-2">Check pages {doc.unclear_pages}</span>
                          </span>
                        )}
                        {(doc as any).health_score != null && (
                          <span className="flex items-center gap-1 text-xs"
                            style={{ color: (doc as any).health_score >= 70 ? 'var(--success)' : (doc as any).health_score >= 40 ? '#f59e0b' : '#f87171' }}>
                            <Heart size={11} /> {(doc as any).health_score}%
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                      {format(new Date(doc.created_at), 'MMM d, yyyy')}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        <button onClick={() => navigate(`/chat?doc=${doc.id}`)}
                          className="p-1.5 rounded-md transition-colors hover:bg-purple-500/10"
                          style={{ color: 'var(--text-muted)' }} title="Chat with document">
                          <MessageSquare size={14} />
                        </button>
                        <button onClick={() => setChunkViewDoc(doc)}
                          className="p-1.5 rounded-md transition-colors hover:bg-cyan-500/10"
                          style={{ color: 'var(--text-muted)' }} title="View chunks">
                          <Eye size={14} />
                        </button>
                        <button onClick={() => setVersionsDoc(doc)}
                          className="p-1.5 rounded-md transition-colors hover:bg-indigo-500/10"
                          style={{ color: 'var(--text-muted)' }} title="Version history">
                          <History size={14} />
                        </button>
                        <button onClick={() => setExpiryDoc(doc)}
                          className="p-1.5 rounded-md transition-colors hover:bg-amber-500/10"
                          style={{ color: (doc as any).expires_at ? '#f59e0b' : 'var(--text-muted)' }} title="Set expiry">
                          <CalendarClock size={14} />
                        </button>
                        <button onClick={() => setAccessDoc(doc)}
                          className="p-1.5 rounded-md transition-colors hover:bg-violet-500/10"
                          style={{ color: 'var(--text-muted)' }} title="Access control">
                          <ShieldCheck size={14} />
                        </button>
                        <button onClick={() => reindexMutation.mutate(doc.id)}
                          disabled={reindexMutation.isLoading}
                          className="p-1.5 rounded-md transition-colors hover:bg-blue-500/10"
                          style={{ color: 'var(--text-muted)' }} title="Re-index">
                          <RefreshCw size={14} className={reindexMutation.isLoading ? 'animate-spin' : ''} />
                        </button>
                        <button onClick={() => handleDelete(doc)}
                          disabled={deleteMutation.isLoading}
                          className="p-1.5 rounded-md transition-colors hover:bg-red-500/10 hover:text-red-400"
                          style={{ color: 'var(--text-muted)' }} title="Delete">
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
