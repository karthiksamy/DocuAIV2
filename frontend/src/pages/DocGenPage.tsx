import { useState, useRef, useEffect, useCallback } from 'react'
import {
  FileText, Presentation, Table2,
  Wand2, Trash2, Loader2,
  Sparkles, ChevronRight, CheckCircle2, AlertCircle,
  FileDown, Download, History, X, FileUp, Paperclip,
} from 'lucide-react'
import { docGenApi, letterAssistApi, streamDocGen } from '../services/api'
import toast from 'react-hot-toast'
import clsx from 'clsx'

// ── Types ─────────────────────────────────────────────────────────────────────

interface FormatCard {
  key: string
  label: string
  icon: React.ElementType
  description: string
  color: string
  bg: string
  border: string
  examples: string[]
}

interface HistoryItem {
  id: number
  title: string | null
  prompt: string
  format: string
  filename: string | null
  created_at: string
}

type GenState = 'idle' | 'streaming' | 'building' | 'done' | 'error'

// ── Format definitions ────────────────────────────────────────────────────────

const FORMATS: FormatCard[] = [
  {
    key: 'docx',
    label: 'Word Document',
    icon: FileText,
    description: 'Reports, briefs, proposals, memos',
    color: '#2563EB',
    bg: 'rgba(37,99,235,0.08)',
    border: 'rgba(37,99,235,0.25)',
    examples: [
      'Write a project proposal for a new HR system',
      'Draft a company policy on remote work',
      'Create a business analysis report for Q1',
    ],
  },
  {
    key: 'pptx',
    label: 'PowerPoint',
    icon: Presentation,
    description: 'Presentations, slide decks, pitches',
    color: '#D97706',
    bg: 'rgba(217,119,6,0.08)',
    border: 'rgba(217,119,6,0.25)',
    examples: [
      'Prepare a 10-slide presentation on digital transformation',
      'Create slides for a quarterly business review',
      'Make a product launch presentation',
    ],
  },
  {
    key: 'xlsx',
    label: 'Excel Spreadsheet',
    icon: Table2,
    description: 'Data tables, budgets, trackers',
    color: '#059669',
    bg: 'rgba(5,150,105,0.08)',
    border: 'rgba(5,150,105,0.25)',
    examples: [
      'Create a monthly budget spreadsheet with categories',
      'Build a project timeline tracker with milestones',
      'Make an employee performance review template',
    ],
  },
  {
    key: 'pdf',
    label: 'PDF Document',
    icon: FileDown,
    description: 'Polished reports, forms, guides',
    color: '#DC2626',
    bg: 'rgba(220,38,38,0.08)',
    border: 'rgba(220,38,38,0.25)',
    examples: [
      'Generate a comprehensive guide on data privacy',
      'Write an annual report for a non-profit organisation',
      'Create a user manual for an internal tool',
    ],
  },
]

const FORMAT_MAP = Object.fromEntries(FORMATS.map(f => [f.key, f]))

// ── PPTX template definitions ─────────────────────────────────────────────────

interface PptxTemplate {
  key: string
  name: string
  bg: string        // slide background preview color
  accent: string    // accent strip color
  text: string      // text color
}

const PPTX_TEMPLATES: PptxTemplate[] = [
  { key: 'dark_purple',    name: 'Executive Dark',  bg: '#0D0F1A', accent: '#7C6AF5', text: '#E8E9F0' },
  { key: 'corporate_blue', name: 'Corporate Blue',  bg: '#0D1F3C', accent: '#2563EB', text: '#E2E8F0' },
  { key: 'clean_light',    name: 'Clean Light',     bg: '#F4F5F7', accent: '#7C6AF5', text: '#1A1A2E' },
  { key: 'ocean_teal',     name: 'Ocean Teal',      bg: '#0F2537', accent: '#0EA5E9', text: '#E0F2FE' },
  { key: 'forest_green',   name: 'Forest Green',    bg: '#0F2A0F', accent: '#22C55E', text: '#F0FDF4' },
  { key: 'crimson_pro',    name: 'Crimson Pro',     bg: '#1F0F0F', accent: '#EF4444', text: '#FEF2F2' },
]

// ── Helper: trigger browser download from base64 ─────────────────────────────

function triggerDownload(b64: string, mime: string, filename: string) {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
  const blob  = new Blob([bytes], { type: mime })
  const url   = URL.createObjectURL(blob)
  const a     = document.createElement('a')
  a.href      = url
  a.download  = filename
  a.click()
  URL.revokeObjectURL(url)
}

// ── Sub-components ────────────────────────────────────────────────────────────

function FormatSelector({
  selected,
  onSelect,
}: {
  selected: string
  onSelect: (key: string) => void
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {FORMATS.map(fmt => {
        const Icon = fmt.icon
        const active = selected === fmt.key
        return (
          <button
            key={fmt.key}
            onClick={() => onSelect(fmt.key)}
            className="flex flex-col items-center gap-2 p-4 rounded-xl border-2 transition-all duration-150 text-center"
            style={{
              borderColor: active ? fmt.color : 'var(--border-subtle)',
              background: active ? fmt.bg : 'var(--bg-surface)',
            }}
          >
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center"
              style={{ background: active ? fmt.bg : 'var(--bg-base)', border: `1px solid ${active ? fmt.border : 'var(--border-subtle)'}` }}
            >
              <Icon size={20} style={{ color: fmt.color }} />
            </div>
            <div>
              <p className="text-sm font-semibold" style={{ color: active ? fmt.color : 'var(--text-primary)' }}>
                {fmt.label}
              </p>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {fmt.description}
              </p>
            </div>
          </button>
        )
      })}
    </div>
  )
}

function ProgressBar({ state, format }: { state: GenState; format: string }) {
  const fmt = FORMAT_MAP[format]
  const steps = [
    { key: 'streaming', label: 'Generating content' },
    { key: 'building',  label: `Building ${fmt?.label || 'file'}` },
    { key: 'done',      label: 'Complete' },
  ]
  const activeIdx = state === 'streaming' ? 0 : state === 'building' ? 1 : state === 'done' ? 2 : -1

  return (
    <div className="flex items-center gap-2">
      {steps.map((step, idx) => {
        const done    = activeIdx > idx
        const current = activeIdx === idx
        return (
          <div key={step.key} className="flex items-center gap-2">
            <div className={clsx(
              'w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold',
              done    ? 'bg-green-500 text-white' :
              current ? 'border-2 border-blue-500 text-blue-500 bg-transparent' :
                        'border border-gray-400 text-gray-400'
            )}>
              {done ? <CheckCircle2 size={14} /> : idx + 1}
            </div>
            <span className={clsx('text-xs', current ? 'text-blue-400 font-medium' : done ? 'text-green-400' : 'text-gray-500')}>
              {step.label}
            </span>
            {idx < steps.length - 1 && (
              <ChevronRight size={12} className="text-gray-500 flex-shrink-0" />
            )}
          </div>
        )
      })}
    </div>
  )
}

function HistorySidebar({
  items,
  onDownload,
  onDelete,
  loading,
}: {
  items: HistoryItem[]
  onDownload: (id: number) => void
  onDelete: (id: number) => void
  loading: boolean
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center h-24">
        <Loader2 size={16} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <div className="text-center py-8 px-4">
        <History size={28} className="mx-auto mb-2 opacity-30" style={{ color: 'var(--text-muted)' }} />
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>No documents yet</p>
      </div>
    )
  }
  return (
    <div className="space-y-1 p-2">
      {items.map(item => {
        const fmt = FORMAT_MAP[item.format]
        const Icon = fmt?.icon || FileText
        return (
          <div
            key={item.id}
            className="flex items-start gap-2 p-2 rounded-lg group"
            style={{ background: 'var(--bg-base)' }}
          >
            <div
              className="flex-shrink-0 w-7 h-7 rounded-md flex items-center justify-center mt-0.5"
              style={{ background: fmt?.bg || 'var(--bg-surface)', border: `1px solid ${fmt?.border || 'var(--border-subtle)'}` }}
            >
              <Icon size={13} style={{ color: fmt?.color || 'var(--text-muted)' }} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                {item.title || 'Untitled'}
              </p>
              <p className="text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {item.prompt.slice(0, 60)}{item.prompt.length > 60 ? '…' : ''}
              </p>
              <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                {new Date(item.created_at).toLocaleDateString()}
              </p>
            </div>
            <div className="flex-shrink-0 flex flex-col gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                onClick={() => onDownload(item.id)}
                className="p-1 rounded hover:bg-blue-500/10"
                title="Re-download"
              >
                <Download size={12} style={{ color: 'var(--text-muted)' }} />
              </button>
              <button
                onClick={() => onDelete(item.id)}
                className="p-1 rounded hover:bg-red-500/10"
                title="Delete"
              >
                <Trash2 size={12} className="text-red-400" />
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

interface AttachmentFile {
  name: string
  text: string
  truncated: boolean
}

export default function DocGenPage() {
  const [selectedFormat, setSelectedFormat] = useState('docx')
  const [prompt, setPrompt]                 = useState('')
  const [genState, setGenState]             = useState<GenState>('idle')
  const [streamedText, setStreamedText]     = useState('')
  const [detectedFormat, setDetectedFormat] = useState('')
  const [detectedTitle, setDetectedTitle]   = useState('')
  const [lastFile, setLastFile]             = useState<{ filename: string; mime: string; data: string } | null>(null)
  const [errorMsg, setErrorMsg]             = useState('')
  const [history, setHistory]               = useState<HistoryItem[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [showHistory, setShowHistory]       = useState(false)
  const [responseMs, setResponseMs]         = useState(0)
  const [attachment, setAttachment]         = useState<AttachmentFile | null>(null)
  const [uploadingFile, setUploadingFile]   = useState(false)
  const [selectedTemplate, setSelectedTemplate] = useState('dark_purple')

  const abortRef    = useRef<AbortController | null>(null)
  const previewRef  = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Load history on mount
  useEffect(() => {
    docGenApi.history()
      .then(res => setHistory(res.data))
      .catch(() => {})
      .finally(() => setHistoryLoading(false))
  }, [])

  // Auto-scroll preview
  useEffect(() => {
    if (previewRef.current && genState === 'streaming') {
      previewRef.current.scrollTop = previewRef.current.scrollHeight
    }
  }, [streamedText, genState])

  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    setUploadingFile(true)
    try {
      const res = await letterAssistApi.extractText(file)
      const { text, filename, truncated } = res.data
      setAttachment({ name: filename, text, truncated })
      if (truncated) toast('File was truncated to fit the context window.', { icon: '⚠️' })
      else toast.success(`File loaded: ${filename}`)
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to read file')
    } finally {
      setUploadingFile(false)
    }
  }, [])

  const handleGenerate = useCallback(() => {
    if (!prompt.trim() || genState === 'streaming' || genState === 'building') return

    setGenState('streaming')
    setStreamedText('')
    setDetectedFormat(selectedFormat)
    setDetectedTitle('')
    setLastFile(null)
    setErrorMsg('')

    abortRef.current = streamDocGen(
      {
        prompt: prompt.trim(),
        format: selectedFormat,
        attachment_text: attachment?.text,
        attachment_name: attachment?.name,
        pptx_template: selectedFormat === 'pptx' ? selectedTemplate : undefined,
      },
      (data) => {
        setDetectedFormat(data.format)
        setDetectedTitle(data.title)
      },
      (token) => {
        setStreamedText(prev => prev + token)
      },
      (_fmt) => {
        setGenState('building')
      },
      (fileData) => {
        setLastFile({ filename: fileData.filename, mime: fileData.mime, data: fileData.data })
        triggerDownload(fileData.data, fileData.mime, fileData.filename)
      },
      (data) => {
        setResponseMs(data.response_time_ms)
        setGenState('done')
        // Refresh history
        docGenApi.history()
          .then(res => setHistory(res.data))
          .catch(() => {})
      },
      (err) => {
        setErrorMsg(err)
        setGenState('error')
      },
    )
  }, [prompt, selectedFormat, genState, attachment, selectedTemplate])

  const handleStop = () => {
    abortRef.current?.abort()
    setGenState('idle')
  }

  const handleDownloadAgain = () => {
    if (lastFile) {
      triggerDownload(lastFile.data, lastFile.mime, lastFile.filename)
    }
  }

  const handleHistoryDownload = async (id: number) => {
    try {
      const res = await docGenApi.redownload(id)
      const cd  = res.headers['content-disposition'] || ''
      const match = cd.match(/filename="?([^"]+)"?/)
      const fname = match ? match[1] : 'document'
      const url   = URL.createObjectURL(new Blob([res.data]))
      const a     = document.createElement('a')
      a.href      = url
      a.download  = fname
      a.click()
      URL.revokeObjectURL(url)
    } catch {}
  }

  const handleHistoryDelete = async (id: number) => {
    try {
      await docGenApi.deleteHistory(id)
      setHistory(prev => prev.filter(h => h.id !== id))
    } catch {}
  }

  const isRunning = genState === 'streaming' || genState === 'building'
  const fmt = FORMAT_MAP[detectedFormat || selectedFormat]

  return (
    <div className="flex h-full overflow-hidden" style={{ background: 'var(--bg-base)' }}>

      {/* History sidebar (slide-in on mobile, fixed on desktop) */}
      <aside
        className={clsx(
          'w-64 flex-shrink-0 border-r flex flex-col transition-all duration-300',
          'hidden lg:flex'
        )}
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}
      >
        <div className="flex items-center gap-2 px-4 h-14 border-b flex-shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}>
          <History size={15} style={{ color: 'var(--text-muted)' }} />
          <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>History</span>
          <span className="ml-auto text-xs px-1.5 py-0.5 rounded-full"
            style={{ background: 'var(--bg-base)', color: 'var(--text-muted)' }}>
            {history.length}
          </span>
        </div>
        <div className="flex-1 overflow-y-auto">
          <HistorySidebar
            items={history}
            onDownload={handleHistoryDownload}
            onDelete={handleHistoryDelete}
            loading={historyLoading}
          />
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Header */}
        <div className="flex items-center gap-3 px-6 h-14 border-b flex-shrink-0"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
          <div className="w-7 h-7 rounded-lg flex items-center justify-center"
            style={{ background: 'linear-gradient(135deg, #7C6AF5, #9b59f5)' }}>
            <Wand2 size={14} className="text-white" />
          </div>
          <div>
            <h1 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>AI Document Generator</h1>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Describe what you need — get a ready-to-use file</p>
          </div>
          <button
            className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs lg:hidden"
            style={{ background: 'var(--bg-base)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
            onClick={() => setShowHistory(h => !h)}
          >
            <History size={13} />
            History
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-4 py-6 space-y-6">

            {/* Format selector */}
            <section>
              <p className="text-xs font-semibold uppercase tracking-wider mb-3"
                style={{ color: 'var(--text-muted)' }}>
                1. Choose format
              </p>
              <FormatSelector selected={selectedFormat} onSelect={setSelectedFormat} />
            </section>

            {/* PPTX template picker — only visible when PowerPoint is selected */}
            {selectedFormat === 'pptx' && (
              <section>
                <p className="text-xs font-semibold uppercase tracking-wider mb-3"
                  style={{ color: 'var(--text-muted)' }}>
                  2. Choose a slide theme
                </p>
                <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                  {PPTX_TEMPLATES.map(tpl => {
                    const active = selectedTemplate === tpl.key
                    return (
                      <button
                        key={tpl.key}
                        onClick={() => setSelectedTemplate(tpl.key)}
                        className="flex flex-col items-center gap-2 p-2 rounded-xl border-2 transition-all duration-150"
                        style={{
                          borderColor: active ? tpl.accent : 'var(--border-subtle)',
                          background: active ? `${tpl.accent}18` : 'var(--bg-surface)',
                        }}
                        title={tpl.name}
                      >
                        {/* Mini slide preview */}
                        <div
                          className="w-full rounded-md overflow-hidden flex flex-col gap-0"
                          style={{
                            background: tpl.bg,
                            aspectRatio: '16/9',
                            border: `1px solid ${active ? tpl.accent : 'rgba(255,255,255,0.08)'}`,
                          }}
                        >
                          {/* Accent strip */}
                          <div style={{ height: 3, background: tpl.accent, flexShrink: 0 }} />
                          {/* Mock title */}
                          <div className="flex-1 flex flex-col justify-center px-1.5 gap-1">
                            <div style={{ height: 3, width: '70%', background: tpl.text, opacity: 0.9, borderRadius: 2 }} />
                            <div style={{ height: 2, width: '50%', background: tpl.text, opacity: 0.4, borderRadius: 2 }} />
                            <div style={{ height: 2, width: '60%', background: tpl.text, opacity: 0.4, borderRadius: 2 }} />
                          </div>
                        </div>
                        <span className="text-xs leading-tight text-center"
                          style={{ color: active ? tpl.accent : 'var(--text-muted)', fontWeight: active ? 600 : 400 }}>
                          {tpl.name}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {/* File upload */}
            <section>
              <p className="text-xs font-semibold uppercase tracking-wider mb-3"
                style={{ color: 'var(--text-muted)' }}>
                {selectedFormat === 'pptx' ? '3' : '2'}. Upload a reference document <span className="font-normal normal-case">(optional)</span>
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.doc,.docx,.txt,.text,.rtf,.odt,.md,.csv,.xlsx,.xls,.pptx,.ppt"
                className="hidden"
                onChange={handleFileUpload}
              />
              {attachment ? (
                <div className="flex items-center gap-3 px-4 py-3 rounded-xl"
                  style={{ background: 'rgba(124,106,245,0.08)', border: '1px solid rgba(124,106,245,0.3)' }}>
                  <Paperclip size={15} style={{ color: '#7C6AF5', flexShrink: 0 }} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate" style={{ color: '#7C6AF5' }}>{attachment.name}</p>
                    <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {Math.round(attachment.text.length / 1000)}k chars extracted
                      {attachment.truncated && ' · truncated'}
                      {' — '}document will be generated from this content
                    </p>
                  </div>
                  <button onClick={() => setAttachment(null)} style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingFile || isRunning}
                  className="flex items-center gap-3 w-full px-4 py-3 rounded-xl border-2 border-dashed text-sm transition-all hover:border-purple-500/50"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    background: 'var(--bg-surface)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {uploadingFile
                    ? <Loader2 size={16} className="animate-spin" style={{ color: '#7C6AF5' }} />
                    : <FileUp size={16} style={{ color: '#7C6AF5' }} />}
                  <span>
                    {uploadingFile
                      ? 'Reading document…'
                      : 'Upload PDF, DOCX, XLSX, PPTX, TXT… and generate from its content'}
                  </span>
                </button>
              )}
            </section>

            {/* Quick-start examples */}
            {genState === 'idle' && !streamedText && (
              <section>
                <p className="text-xs font-semibold uppercase tracking-wider mb-3"
                  style={{ color: 'var(--text-muted)' }}>
                  {attachment
                    ? `${selectedFormat === 'pptx' ? '4' : '3'}. Describe what to generate from this document`
                    : 'Quick start'}
                </p>
                <div className="grid gap-2 sm:grid-cols-1">
                  {(FORMAT_MAP[selectedFormat]?.examples || []).map((ex, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        setPrompt(ex)
                        textareaRef.current?.focus()
                      }}
                      className="flex items-center gap-3 px-4 py-3 rounded-xl text-left text-sm transition-colors"
                      style={{
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <Sparkles size={14} style={{ color: fmt?.color, flexShrink: 0 }} />
                      {ex}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Prompt input */}
            <section>
              <p className="text-xs font-semibold uppercase tracking-wider mb-3"
                style={{ color: 'var(--text-muted)' }}>
                {attachment
                  ? `${selectedFormat === 'pptx' ? '4' : '3'}. Your instruction`
                  : `${selectedFormat === 'pptx' ? '4' : '3'}. Describe what you want`}
              </p>
              <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)' }}>
                <textarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={e => setPrompt(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !isRunning) handleGenerate()
                  }}
                  placeholder={attachment
                    ? `e.g. "Prepare a ${FORMAT_MAP[selectedFormat]?.label.toLowerCase()} based on this document" or "Summarise the key points as a ${FORMAT_MAP[selectedFormat]?.label.toLowerCase()}"`
                    : `Describe the ${FORMAT_MAP[selectedFormat]?.label.toLowerCase()} you want to generate…`}
                  disabled={isRunning}
                  rows={4}
                  className="w-full p-4 text-sm bg-transparent resize-none focus:outline-none"
                  style={{ color: 'var(--text-primary)' }}
                />
                <div className="flex items-center justify-between px-4 py-2 border-t"
                  style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center gap-2">
                    {attachment && (
                      <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full"
                        style={{ background: 'rgba(124,106,245,0.12)', color: '#7C6AF5', border: '1px solid rgba(124,106,245,0.3)' }}>
                        <Paperclip size={10} /> {attachment.name}
                      </span>
                    )}
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {prompt.length} chars · Ctrl+Enter to generate
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {isRunning && (
                      <button
                        onClick={handleStop}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs"
                        style={{ background: 'var(--bg-base)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}
                      >
                        <X size={12} /> Stop
                      </button>
                    )}
                    <button
                      onClick={handleGenerate}
                      disabled={!prompt.trim() || isRunning}
                      className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white transition-all"
                      style={{
                        background: !prompt.trim() || isRunning
                          ? 'var(--bg-base)'
                          : 'linear-gradient(135deg, #7C6AF5, #9b59f5)',
                        color: !prompt.trim() || isRunning ? 'var(--text-muted)' : 'white',
                        cursor: !prompt.trim() || isRunning ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {isRunning ? (
                        <><Loader2 size={14} className="animate-spin" /> Generating…</>
                      ) : (
                        <><Wand2 size={14} /> Generate</>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* Progress indicator */}
            {(isRunning || genState === 'done') && (
              <div className="flex flex-col gap-3 px-4 py-3 rounded-xl"
                style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                <ProgressBar state={genState} format={detectedFormat || selectedFormat} />
                {detectedTitle && (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Title detected:</span> {detectedTitle}
                  </p>
                )}
              </div>
            )}

            {/* Error */}
            {genState === 'error' && errorMsg && (
              <div className="flex items-start gap-3 px-4 py-3 rounded-xl"
                style={{ background: 'rgba(220,38,38,0.08)', border: '1px solid rgba(220,38,38,0.25)' }}>
                <AlertCircle size={16} className="text-red-400 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-red-400">{errorMsg}</p>
              </div>
            )}

            {/* Done banner + re-download */}
            {genState === 'done' && lastFile && (
              <div className="flex items-center gap-3 px-4 py-3 rounded-xl"
                style={{ background: 'rgba(5,150,105,0.08)', border: '1px solid rgba(5,150,105,0.25)' }}>
                <CheckCircle2 size={18} className="text-green-400 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-green-400">File downloaded successfully</p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {lastFile.filename} · {(lastFile.data.length * 0.75 / 1024).toFixed(1)} KB · {(responseMs / 1000).toFixed(1)}s
                  </p>
                </div>
                <button
                  onClick={handleDownloadAgain}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium"
                  style={{ background: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
                >
                  <FileDown size={13} /> Download again
                </button>
              </div>
            )}

            {/* Live preview of streamed markdown */}
            {(streamedText || isRunning) && (
              <section>
                <div className="flex items-center justify-between mb-3">
                  <p className="text-xs font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-muted)' }}>
                    Content preview
                  </p>
                  {isRunning && (
                    <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                      <Loader2 size={11} className="animate-spin" /> Streaming…
                    </div>
                  )}
                </div>
                <div
                  ref={previewRef}
                  className="rounded-xl p-5 overflow-y-auto text-sm leading-relaxed font-mono whitespace-pre-wrap"
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)',
                    maxHeight: '480px',
                    minHeight: '120px',
                  }}
                >
                  {streamedText}
                  {isRunning && (
                    <span className="inline-block w-2 h-4 ml-0.5 align-middle animate-pulse"
                      style={{ background: 'var(--text-muted)' }} />
                  )}
                </div>
              </section>
            )}

          </div>
        </div>
      </div>

      {/* Mobile history drawer */}
      {showHistory && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowHistory(false)} />
          <div className="absolute right-0 top-0 bottom-0 w-72 flex flex-col"
            style={{ background: 'var(--bg-surface)' }}>
            <div className="flex items-center gap-2 px-4 h-14 border-b"
              style={{ borderColor: 'var(--border-subtle)' }}>
              <History size={15} style={{ color: 'var(--text-muted)' }} />
              <span className="text-sm font-semibold flex-1" style={{ color: 'var(--text-primary)' }}>History</span>
              <button onClick={() => setShowHistory(false)}>
                <X size={18} style={{ color: 'var(--text-muted)' }} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              <HistorySidebar
                items={history}
                onDownload={handleHistoryDownload}
                onDelete={handleHistoryDelete}
                loading={historyLoading}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
