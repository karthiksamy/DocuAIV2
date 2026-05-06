import { useState } from 'react'
import {
  Download, FileText, Presentation, Table2,
  FileDown, Loader2, ChevronDown, Check
} from 'lucide-react'
import { api } from '../../services/api'
import toast from 'react-hot-toast'
import clsx from 'clsx'

// ─── Format config ────────────────────────────────────────────────────────────
const FORMATS = [
  {
    key: 'pdf',
    label: 'PDF',
    desc: 'Portable Document',
    icon: FileDown,
    color: '#f87171',
    bg: 'rgba(248,113,113,0.12)',
  },
  {
    key: 'docx',
    label: 'Word',
    desc: 'DOCX Document',
    icon: FileText,
    color: '#60a5fa',
    bg: 'rgba(96,165,250,0.12)',
  },
  {
    key: 'pptx',
    label: 'PowerPoint',
    desc: 'PPTX Slides',
    icon: Presentation,
    color: '#fb923c',
    bg: 'rgba(251,146,60,0.12)',
  },
  {
    key: 'xlsx',
    label: 'Excel',
    desc: 'XLSX Spreadsheet',
    icon: Table2,
    color: '#34d399',
    bg: 'rgba(52,211,153,0.12)',
  },
]

// ─── Detect export intent from message ───────────────────────────────────────
const FORMAT_KEYWORDS: Record<string, string[]> = {
  pptx:  ['ppt', 'pptx', 'powerpoint', 'presentation', 'slides', 'slide deck', 'slide show'],
  docx:  ['word', 'docx', 'doc document', 'report', 'letter', 'memo', 'word document'],
  xlsx:  ['excel', 'xlsx', 'spreadsheet', 'sheet', 'xls', 'table format'],
  pdf:   ['pdf', 'portable', 'printable', 'print'],
}

export function detectExportFormat(message: string): string | null {
  const lower = message.toLowerCase()
  for (const [fmt, keywords] of Object.entries(FORMAT_KEYWORDS)) {
    if (keywords.some(kw => lower.includes(kw))) return fmt
  }
  return null
}

export function hasExportIntent(message: string): boolean {
  const intents = ['create', 'generate', 'make', 'prepare', 'export',
                   'download', 'save as', 'convert', 'produce', 'write',
                   'build', 'draft', 'give me', 'prepare a']
  const lower = message.toLowerCase()
  return intents.some(i => lower.includes(i)) && detectExportFormat(message) !== null
}

// ─── Single format button ─────────────────────────────────────────────────────
function FormatButton({
  fmt,
  content,
  title,
  onDone,
}: {
  fmt: typeof FORMATS[0]
  content: string
  title: string
  onDone?: () => void
}) {
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState(false)
  const Icon = fmt.icon

  const handleDownload = async () => {
    if (loading) return
    setLoading(true)
    try {
      const res = await api.post(
        '/export/generate',
        { content, format: fmt.key, title },
        { responseType: 'blob' }
      )

      // Get filename from header
      const disposition = res.headers['content-disposition'] || ''
      const match = disposition.match(/filename="(.+)"/)
      const filename = match ? match[1] : `export.${fmt.key}`

      // Trigger download
      const url = URL.createObjectURL(new Blob([res.data]))
      const a   = document.createElement('a')
      a.href    = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)

      setDone(true)
      toast.success(`${fmt.label} downloaded!`)
      setTimeout(() => setDone(false), 3000)
      onDone?.()
    } catch (err: any) {
      toast.error(`Failed to generate ${fmt.label}`)
    } finally {
      setLoading(false)
    }
  }

  return (
    <button
      onClick={handleDownload}
      disabled={loading}
      className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium transition-all hover:scale-[1.03] active:scale-95"
      style={{ background: fmt.bg, border: `1px solid ${fmt.color}30`, color: fmt.color }}
      title={`Download as ${fmt.desc}`}
    >
      {loading ? (
        <Loader2 size={13} className="animate-spin" />
      ) : done ? (
        <Check size={13} />
      ) : (
        <Icon size={13} />
      )}
      {fmt.label}
    </button>
  )
}

// ─── Export toolbar (inline below a message) ──────────────────────────────────
export function ExportToolbar({
  content,
  title,
  suggestedFormat,
}: {
  content: string
  title: string
  suggestedFormat?: string | null
}) {
  const [expanded, setExpanded] = useState(false)

  // Show suggested format first if detected
  const orderedFormats = suggestedFormat
    ? [
        ...FORMATS.filter(f => f.key === suggestedFormat),
        ...FORMATS.filter(f => f.key !== suggestedFormat),
      ]
    : FORMATS

  return (
    <div className="mt-2">
      {/* Trigger */}
      <button
        onClick={() => setExpanded(e => !e)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-all"
        style={{
          background: 'var(--bg-overlay)',
          border: '1px solid var(--border)',
          color: 'var(--text-muted)',
        }}
      >
        <Download size={11} />
        Export as…
        <ChevronDown size={10} className={clsx('transition-transform', expanded && 'rotate-180')} />
      </button>

      {/* Format buttons */}
      {expanded && (
        <div className="flex flex-wrap gap-2 mt-2 animate-fade-in">
          {orderedFormats.map(fmt => (
            <FormatButton
              key={fmt.key}
              fmt={fmt}
              content={content}
              title={title}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Auto-detected export banner ─────────────────────────────────────────────
export function ExportBanner({
  content,
  format,
  title,
}: {
  content: string
  format: string
  title: string
}) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null

  const fmt = FORMATS.find(f => f.key === format)
  if (!fmt) return null
  const Icon = fmt.icon

  return (
    <div
      className="mt-3 flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs animate-slide-up"
      style={{
        background: fmt.bg,
        border: `1px solid ${fmt.color}30`,
      }}
    >
      <Icon size={14} style={{ color: fmt.color }} />
      <p style={{ color: fmt.color }} className="font-medium flex-1">
        Ready to export as {fmt.desc}
      </p>
      <FormatButton fmt={fmt} content={content} title={title} onDone={() => setDismissed(true)} />
      <button
        onClick={() => setDismissed(true)}
        className="text-xs px-2 py-1 rounded-lg transition-colors"
        style={{ color: 'var(--text-muted)' }}
      >
        ✕
      </button>
    </div>
  )
}
