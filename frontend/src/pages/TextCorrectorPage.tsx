import { useState, useRef, useCallback, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import {
  Upload, FileText, Trash2, Download, Loader2, CheckCircle2,
  AlertCircle, Clock, RefreshCw, ScanText, FileType, X, Zap,
  FileDown, File, ChevronDown, ChevronUp
} from 'lucide-react'
import { textCorrectorApi } from '../services/api'
import toast from 'react-hot-toast'
import clsx from 'clsx'
import type { TextCorrectionJob } from '../types'

const STATUS_META: Record<string, { label: string; color: string; icon: React.ElementType; pulse?: boolean }> = {
  pending:    { label: 'Queued',      color: '#94a3b8', icon: Clock,         pulse: true  },
  extracting: { label: 'Extracting',  color: '#f59e0b', icon: Loader2,       pulse: true  },
  correcting: { label: 'Correcting',  color: '#a78bfa', icon: Zap,           pulse: true  },
  exporting:  { label: 'Exporting',   color: '#60a5fa', icon: FileDown,      pulse: true  },
  completed:  { label: 'Completed',   color: '#34d399', icon: CheckCircle2,  pulse: false },
  error:      { label: 'Error',       color: '#f87171', icon: AlertCircle,   pulse: false },
}

const FORMAT_META = {
  pdf:  { label: 'Searchable PDF', color: '#ef4444', ext: 'pdf'  },
  docx: { label: 'Word (DOCX)',    color: '#2563eb', ext: 'docx' },
  txt:  { label: 'Plain Text',     color: '#6b7280', ext: 'txt'  },
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function JobCard({ job, onDelete }: { job: TextCorrectionJob; onDelete: (id: number) => void }) {
  const meta = STATUS_META[job.status] ?? STATUS_META.pending
  const Icon = meta.icon
  const [expanded, setExpanded] = useState(false)
  const isActive = ['pending', 'extracting', 'correcting', 'exporting'].includes(job.status)

  const handleDownload = async (format: 'pdf' | 'docx' | 'txt') => {
    try {
      const res = await textCorrectorApi.download(job.id, format)
      const blob = new Blob([res.data], {
        type: {
          pdf:  'application/pdf',
          docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          txt:  'text/plain',
        }[format],
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const base = job.original_filename.replace(/\.[^.]+$/, '')
      a.href = url
      a.download = `${base}_corrected.${format}`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      toast.error(`Failed to download ${format.toUpperCase()}`)
    }
  }

  return (
    <div className="rounded-2xl border transition-all"
      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>

      {/* Header row */}
      <div className="flex items-center gap-3 px-4 py-3">
        {/* File icon */}
        <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{ background: 'var(--bg-overlay)' }}>
          <FileText size={16} style={{ color: 'var(--accent)' }} />
        </div>

        {/* Name + meta */}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
            {job.original_filename}
          </p>
          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {job.file_type?.toUpperCase()}
            </span>
            {job.file_size && (
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                · {humanSize(job.file_size)}
              </span>
            )}
            {job.page_count && (
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                · {job.page_count} page{job.page_count !== 1 ? 's' : ''}
              </span>
            )}
            {job.llm_correction_applied && (
              <span className="text-xs px-1.5 py-0.5 rounded-md"
                style={{ background: 'rgba(167,139,250,0.15)', color: '#a78bfa' }}>
                LLM corrected
              </span>
            )}
          </div>
        </div>

        {/* Status chip */}
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg flex-shrink-0"
          style={{ background: meta.color + '18', border: `1px solid ${meta.color}33` }}>
          <Icon size={12} style={{ color: meta.color }}
            className={meta.pulse ? 'animate-spin' : ''} />
          <span className="text-xs font-medium" style={{ color: meta.color }}>{meta.label}</span>
        </div>

        {/* Expand / delete */}
        <button onClick={() => setExpanded(e => !e)}
          className="p-1.5 rounded-lg transition-colors ml-1"
          style={{ color: 'var(--text-muted)' }}>
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        <button onClick={() => onDelete(job.id)}
          disabled={isActive}
          className="p-1.5 rounded-lg transition-colors disabled:opacity-30"
          style={{ color: 'var(--text-muted)' }}
          title="Delete">
          <Trash2 size={14} />
        </button>
      </div>

      {/* Expanded: download buttons + error */}
      {expanded && (
        <div className="px-4 pb-4 border-t pt-3 space-y-3"
          style={{ borderColor: 'var(--border-subtle)' }}>

          {job.status === 'error' && job.error_message && (
            <div className="rounded-lg px-3 py-2 text-xs"
              style={{ background: 'rgba(248,113,113,0.1)', color: '#f87171', border: '1px solid rgba(248,113,113,0.25)' }}>
              {job.error_message}
            </div>
          )}

          {job.status === 'completed' && (
            <div>
              <p className="text-xs mb-2 font-medium" style={{ color: 'var(--text-muted)' }}>
                Download corrected document as:
              </p>
              <div className="flex flex-wrap gap-2">
                {(['pdf', 'docx', 'txt'] as const).map(fmt => {
                  const available = fmt === 'pdf' ? job.has_pdf : fmt === 'docx' ? job.has_docx : job.has_txt
                  const m = FORMAT_META[fmt]
                  return (
                    <button key={fmt}
                      onClick={() => handleDownload(fmt)}
                      disabled={!available}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition-all disabled:opacity-30"
                      style={{
                        background: available ? m.color + '18' : 'var(--bg-overlay)',
                        color: available ? m.color : 'var(--text-muted)',
                        border: `1px solid ${available ? m.color + '40' : 'var(--border)'}`,
                      }}>
                      <Download size={11} /> {m.label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {isActive && (
            <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <Loader2 size={11} className="animate-spin" />
              Processing… this page auto-refreshes every 5 seconds.
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function TextCorrectorPage() {
  const qc = useQueryClient()
  const dropRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [uploading, setUploading] = useState(false)

  const { data: jobs = [], isLoading } = useQuery<TextCorrectionJob[]>(
    'text-corrector-jobs',
    () => textCorrectorApi.list().then(r => r.data),
    {
      refetchInterval: (data) => {
        const active = data?.some(j =>
          ['pending', 'extracting', 'correcting', 'exporting'].includes(j.status)
        )
        return active ? 5000 : false
      },
    }
  )

  const hasActive = jobs.some(j =>
    ['pending', 'extracting', 'correcting', 'exporting'].includes(j.status)
  )

  const deleteMutation = useMutation(
    (id: number) => textCorrectorApi.delete(id),
    {
      onSuccess: () => {
        qc.invalidateQueries('text-corrector-jobs')
        toast.success('Job deleted')
      },
      onError: () => toast.error('Delete failed'),
    }
  )

  const handleFiles = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return
    setUploading(true)
    let ok = 0, fail = 0
    for (const file of Array.from(files)) {
      try {
        await textCorrectorApi.upload(file)
        ok++
      } catch (e: any) {
        fail++
        toast.error(e.response?.data?.detail || `Failed: ${file.name}`)
      }
    }
    if (ok > 0) {
      toast.success(`${ok} file${ok > 1 ? 's' : ''} queued for processing`)
      qc.invalidateQueries('text-corrector-jobs')
    }
    setUploading(false)
  }, [qc])

  // Drag & drop handlers
  const onDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true) }
  const onDragLeave = () => setIsDragging(false)
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    handleFiles(e.dataTransfer.files)
  }

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-4xl mx-auto w-full">

      {/* Page header */}
      <div className="mb-6">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-8 h-8 rounded-xl flex items-center justify-center"
            style={{ background: 'var(--accent)' }}>
            <ScanText size={16} className="text-white" />
          </div>
          <h1 className="text-xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Text Corrector
          </h1>
          {hasActive && (
            <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full"
              style={{ background: 'rgba(251,191,36,0.15)', color: '#fbbf24' }}>
              <Loader2 size={10} className="animate-spin" /> Processing
            </span>
          )}
        </div>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          Upload scanned PDFs, Word docs, or images. The system extracts text, optionally
          applies LLM correction, and lets you download a clean searchable PDF, DOCX, or TXT.
        </p>
      </div>

      {/* Drop zone */}
      <div
        ref={dropRef}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onClick={() => !uploading && fileInputRef.current?.click()}
        className={clsx(
          'border-2 border-dashed rounded-2xl flex flex-col items-center justify-center gap-3 py-12 px-6 cursor-pointer transition-all mb-6',
          isDragging && 'scale-[1.01]'
        )}
        style={{
          borderColor: isDragging ? 'var(--accent)' : 'var(--border)',
          background: isDragging ? 'var(--accent)08' : 'var(--bg-elevated)',
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.doc,.odt,.rtf,.txt,.md,.csv,.png,.jpg,.jpeg,.tiff,.bmp,.webp"
          className="hidden"
          onChange={e => handleFiles(e.target.files)}
        />
        {uploading ? (
          <Loader2 size={32} className="animate-spin" style={{ color: 'var(--accent)' }} />
        ) : (
          <Upload size={32} style={{ color: isDragging ? 'var(--accent)' : 'var(--text-muted)' }} />
        )}
        <div className="text-center">
          <p className="text-sm font-medium" style={{ color: uploading ? 'var(--accent)' : 'var(--text-primary)' }}>
            {uploading ? 'Uploading…' : 'Drop files here or click to browse'}
          </p>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            PDF (searchable or scanned) · DOCX · TXT · PNG · JPG · TIFF — up to 50 MB each
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-2 mt-1">
          {['PDF', 'DOCX', 'TXT', 'PNG', 'JPG'].map(f => (
            <span key={f} className="text-xs px-2 py-0.5 rounded-full"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
              {f}
            </span>
          ))}
        </div>
      </div>

      {/* Jobs list */}
      <div className="space-y-3">
        {isLoading && (
          <div className="flex items-center gap-2 text-sm py-8 justify-center"
            style={{ color: 'var(--text-muted)' }}>
            <Loader2 size={16} className="animate-spin" /> Loading jobs…
          </div>
        )}

        {!isLoading && jobs.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4"
              style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
              <FileType size={24} style={{ color: 'var(--text-muted)' }} />
            </div>
            <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>No jobs yet</p>
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
              Upload a document above to get started
            </p>
          </div>
        )}

        {jobs.map(job => (
          <JobCard
            key={job.id}
            job={job}
            onDelete={id => deleteMutation.mutate(id)}
          />
        ))}
      </div>
    </div>
  )
}
