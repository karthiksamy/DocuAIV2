import { useState, useRef, useEffect } from 'react'
import { useQuery } from 'react-query'
import {
  Copy, FileText, Loader2, ChevronDown, X, Play, RotateCcw,
} from 'lucide-react'
import { documentsApi } from '../services/api'
import { useAuthStore } from '../store/authStore'
import type { Document } from '../types'

const BASE_URL = import.meta.env.VITE_API_URL || ''

const ASPECTS = [
  'purpose / scope',
  'key differences',
  'similarities',
  'dates / versions',
  'recommendations',
]

function DocPicker({
  label,
  value,
  onChange,
  documents,
  excludeId,
}: {
  label: string
  value: number | ''
  onChange: (id: number) => void
  documents: Document[]
  excludeId?: number
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const selected = documents.find(d => d.id === value)

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  return (
    <div ref={ref} className="relative flex-1 min-w-0">
      <p className="text-xs font-medium mb-1" style={{ color: 'var(--text-muted)' }}>{label}</p>
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg border text-left text-sm transition-colors"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: selected ? 'var(--text-primary)' : 'var(--text-muted)' }}
      >
        {selected
          ? <><FileText size={13} style={{ color: 'var(--accent)' }} /><span className="flex-1 truncate">{selected.original_filename}</span></>
          : <span className="flex-1">Select a document…</span>
        }
        <ChevronDown size={13} style={{ color: 'var(--text-muted)' }} />
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-full mt-1 z-20 rounded-xl border shadow-xl overflow-hidden max-h-64 overflow-y-auto"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          {documents
            .filter(d => d.id !== excludeId && d.is_indexed)
            .map(d => (
              <button
                key={d.id}
                onClick={() => { onChange(d.id); setOpen(false) }}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-white/5"
                style={{ color: 'var(--text-primary)' }}
              >
                <FileText size={12} style={{ color: 'var(--accent)' }} />
                <span className="flex-1 truncate">{d.original_filename}</span>
                {d.doc_type && (
                  <span className="text-xs flex-shrink-0" style={{ color: 'var(--text-muted)' }}>{d.doc_type}</span>
                )}
              </button>
            ))}
          {documents.filter(d => d.id !== excludeId && d.is_indexed).length === 0 && (
            <p className="text-xs px-3 py-3 text-center" style={{ color: 'var(--text-muted)' }}>
              No indexed documents available.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export default function ComparePage() {
  const token = useAuthStore(s => s.accessToken)
  const [docA, setDocA]         = useState<number | ''>('')
  const [docB, setDocB]         = useState<number | ''>('')
  const [aspects, setAspects]   = useState<string[]>(ASPECTS)
  const [customAspect, setCustomAspect] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [content, setContent]   = useState('')
  const [error, setError]       = useState('')
  const [meta, setMeta]         = useState<any>(null)
  const abortRef = useRef<AbortController | null>(null)

  const { data: allDocs = [] } = useQuery<Document[]>(
    'documents-for-compare',
    () => documentsApi.list().then(r => r.data),
  )

  const toggleAspect = (a: string) => {
    setAspects(prev => prev.includes(a) ? prev.filter(x => x !== a) : [...prev, a])
  }

  const addCustomAspect = () => {
    const t = customAspect.trim()
    if (t && !aspects.includes(t)) { setAspects(p => [...p, t]); setCustomAspect('') }
  }

  const handleCompare = async () => {
    if (!docA || !docB) return
    setContent(''); setError(''); setMeta(null); setStreaming(true)

    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      const resp = await fetch(`${BASE_URL}/api/compare`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Internal-Token': (window as any).__INTERNAL_TOKEN__ ?? '',
        },
        body: JSON.stringify({ document_id_a: docA, document_id_b: docB, aspects }),
        signal: ctrl.signal,
      })

      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}))
        setError(body?.detail || `Request failed (${resp.status})`)
        setStreaming(false)
        return
      }

      const reader = resp.body!.getReader()
      const decoder = new TextDecoder()
      let buf = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const raw = line.slice(6).trim()
          if (raw === '[DONE]') break
          try {
            const data = JSON.parse(raw)
            if (data.type === 'meta') setMeta(data)
            else if (data.type === 'token') setContent(c => c + data.content)
            else if (data.type === 'error') { setError(data.content); break }
          } catch {}
        }
      }
    } catch (err: any) {
      if (err.name !== 'AbortError') setError('Stream interrupted.')
    } finally {
      setStreaming(false)
    }
  }

  const handleStop = () => { abortRef.current?.abort(); setStreaming(false) }

  const handleReset = () => {
    handleStop(); setContent(''); setError(''); setMeta(null)
    setDocA(''); setDocB('')
  }

  return (
    <div className="h-full flex flex-col p-6 gap-4" style={{ background: 'var(--bg-base)' }}>
      <div>
        <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>Document Comparison</h1>
        <p className="text-sm mt-0.5" style={{ color: 'var(--text-muted)' }}>
          Compare two indexed documents side-by-side using AI analysis.
        </p>
      </div>

      {/* Doc pickers */}
      <div className="rounded-xl border p-4 space-y-4" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex gap-3 flex-wrap">
          <DocPicker label="Document A" value={docA} onChange={setDocA} documents={allDocs} excludeId={docB as number} />
          <div className="flex items-end pb-2 flex-shrink-0">
            <span className="text-sm font-bold" style={{ color: 'var(--text-muted)' }}>vs</span>
          </div>
          <DocPicker label="Document B" value={docB} onChange={setDocB} documents={allDocs} excludeId={docA as number} />
        </div>

        {/* Aspects */}
        <div>
          <p className="text-xs font-medium mb-2" style={{ color: 'var(--text-muted)' }}>Compare across:</p>
          <div className="flex flex-wrap gap-1.5 mb-2">
            {[...ASPECTS].map(a => (
              <button
                key={a}
                onClick={() => toggleAspect(a)}
                className="text-xs px-2 py-1 rounded-full border transition-colors"
                style={aspects.includes(a)
                  ? { background: 'var(--accent)', color: 'white', borderColor: 'var(--accent)' }
                  : { background: 'var(--bg-elevated)', color: 'var(--text-muted)', borderColor: 'var(--border-subtle)' }}
              >
                {a}
              </button>
            ))}
            {aspects.filter(a => !ASPECTS.includes(a)).map(a => (
              <button key={a} onClick={() => toggleAspect(a)}
                className="text-xs px-2 py-1 rounded-full border flex items-center gap-1"
                style={{ background: 'var(--accent)', color: 'white', borderColor: 'var(--accent)' }}>
                {a} <X size={9} />
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              value={customAspect}
              onChange={e => setCustomAspect(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && addCustomAspect()}
              placeholder="Add custom aspect…"
              className="flex-1 px-2 py-1 text-xs rounded-lg border focus:outline-none"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
            <button onClick={addCustomAspect} className="text-xs px-2 py-1 rounded-lg"
              style={{ background: 'var(--accent)', color: 'white' }}>Add</button>
          </div>
        </div>

        {/* Controls */}
        <div className="flex items-center gap-2">
          <button
            onClick={handleCompare}
            disabled={!docA || !docB || streaming || aspects.length === 0}
            className="flex items-center gap-2 px-4 py-2 text-sm rounded-lg text-white disabled:opacity-40"
            style={{ background: 'var(--accent)' }}
          >
            {streaming ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
            {streaming ? 'Comparing…' : 'Compare Documents'}
          </button>
          {streaming && (
            <button onClick={handleStop}
              className="px-3 py-2 text-sm rounded-lg border"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              Stop
            </button>
          )}
          {(content || error) && !streaming && (
            <button onClick={handleReset}
              className="flex items-center gap-1 px-3 py-2 text-sm rounded-lg border"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              <RotateCcw size={13} /> Reset
            </button>
          )}
        </div>
      </div>

      {/* Result */}
      {(meta || content || error) && (
        <div className="flex-1 overflow-hidden flex flex-col rounded-xl border"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          {meta && (
            <div className="flex items-center gap-3 px-4 py-2.5 border-b flex-shrink-0"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}>
              <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                <FileText size={12} style={{ color: 'var(--accent)' }} />
                <span className="font-medium truncate max-w-xs">{meta.doc_a?.filename}</span>
              </div>
              <Copy size={12} style={{ color: 'var(--text-muted)' }} />
              <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                <FileText size={12} style={{ color: '#60a5fa' }} />
                <span className="font-medium truncate max-w-xs">{meta.doc_b?.filename}</span>
              </div>
            </div>
          )}
          <div className="flex-1 overflow-y-auto p-5">
            {error && (
              <p className="text-sm text-red-400">{error}</p>
            )}
            {content && (
              <div
                className="prose prose-sm max-w-none text-sm leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
                dangerouslySetInnerHTML={{
                  __html: content
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/^### (.+)$/gm, '<h3 class="text-sm font-semibold mt-4 mb-1" style="color:var(--text-primary)">$1</h3>')
                    .replace(/^## (.+)$/gm, '<h2 class="text-base font-bold mt-5 mb-2" style="color:var(--text-primary)">$1</h2>')
                    .replace(/^# (.+)$/gm, '<h1 class="text-lg font-bold mt-4 mb-2" style="color:var(--text-primary)">$1</h1>')
                    .replace(/\*\*(.+?)\*\*/g, '<strong style="color:var(--text-primary)">$1</strong>')
                    .replace(/^- (.+)$/gm, '<li class="ml-4 list-disc">$1</li>')
                    .replace(/\n\n/g, '<br/><br/>')
                    .replace(/\n/g, '<br/>'),
                }}
              />
            )}
            {streaming && !content && !error && (
              <div className="flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
                <Loader2 size={14} className="animate-spin" />
                <span className="text-sm">Analysing documents…</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
