import { useState } from 'react'
import { useQuery } from 'react-query'
import {
  Mail, ChevronDown, ChevronUp, Plus, Trash2, Download, Loader2,
  CheckCircle2, AlertCircle, FileText,
} from 'lucide-react'
import { letterAssistApi } from '../services/api'
import toast from 'react-hot-toast'

interface LetterTemplate {
  id: number
  name: string
  category: string
  description: string | null
  body: string
  is_active: boolean
}

interface Variable { name: string; label: string; required: boolean }

interface MergeResult {
  index: number
  variables: Record<string, string>
  content: string
  error: string | null
}

function downloadText(text: string, filename: string) {
  const blob = new Blob([text], { type: 'text/plain' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename; a.click()
  URL.revokeObjectURL(url)
}

export default function MailMergePage() {
  const [templateId, setTemplateId] = useState<number | ''>('')
  const [variables, setVariables]   = useState<Variable[]>([])
  const [rows, setRows]             = useState<Record<string, string>[]>([{}])
  const [results, setResults]       = useState<MergeResult[]>([])
  const [generating, setGenerating] = useState(false)
  const [expanded, setExpanded]     = useState<number | null>(null)

  const { data: templates = [] } = useQuery<LetterTemplate[]>(
    'letter-templates-for-merge',
    () => letterAssistApi.listTemplates().then(r => r.data),
  )

  const { isFetching: fetchingVars } = useQuery(
    ['template-variables', templateId],
    () => letterAssistApi.templateVariables(templateId as number).then(r => r.data),
    {
      enabled: !!templateId,
      onSuccess: (data) => {
        setVariables(data.variables)
        setRows([Object.fromEntries(data.variables.map((v: Variable) => [v.name, '']))])
        setResults([])
      },
    },
  )

  const addRow = () => {
    setRows(r => [...r, Object.fromEntries(variables.map(v => [v.name, '']))])
  }
  const removeRow = (i: number) => setRows(r => r.filter((_, idx) => idx !== i))
  const setCell = (rowIdx: number, varName: string, val: string) => {
    setRows(r => r.map((row, i) => i === rowIdx ? { ...row, [varName]: val } : row))
  }

  const handleGenerate = async () => {
    if (!templateId) return toast.error('Select a template first.')
    if (rows.length === 0) return toast.error('Add at least one row.')

    setGenerating(true)
    setResults([])
    try {
      const resp = await letterAssistApi.mailMerge({
        template_id: templateId as number,
        rows: rows.map(r => ({ variables: r })),
      })
      setResults(resp.data)
      const errors = resp.data.filter((r: MergeResult) => r.error).length
      if (errors) toast.error(`${errors} row(s) failed.`)
      else toast.success(`${resp.data.length} letter(s) generated!`)
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || 'Generation failed.')
    } finally {
      setGenerating(false)
    }
  }

  const downloadAll = () => {
    results.forEach((r, i) => {
      if (!r.error && r.content) {
        const label = Object.values(r.variables).filter(Boolean)[0] || `row_${i + 1}`
        downloadText(r.content, `letter_${label.replace(/\s+/g, '_')}_${i + 1}.txt`)
      }
    })
  }

  return (
    <div className="h-full flex flex-col p-6 gap-5" style={{ background: 'var(--bg-base)' }}>
      <div>
        <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>Mail Merge</h1>
        <p className="text-sm mt-0.5" style={{ color: 'var(--text-muted)' }}>
          Generate bulk personalised letters from a template. Fill one row per recipient.
        </p>
      </div>

      {/* Template picker */}
      <div className="rounded-xl border p-4 space-y-3" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <label className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>1. Choose Template</label>
        <select
          value={templateId}
          onChange={e => setTemplateId(e.target.value ? parseInt(e.target.value) : '')}
          className="w-full px-3 py-2 text-sm rounded-lg border focus:outline-none"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
        >
          <option value="">— Select a template —</option>
          {templates.map(t => (
            <option key={t.id} value={t.id}>{t.category} — {t.name}</option>
          ))}
        </select>
        {fetchingVars && <p className="text-xs flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
          <Loader2 size={11} className="animate-spin" /> Loading variables…
        </p>}
      </div>

      {/* Variable table */}
      {variables.length > 0 && (
        <div className="rounded-xl border p-4 space-y-3 flex-1 overflow-hidden flex flex-col"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between">
            <label className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              2. Fill Variables ({rows.length} row{rows.length !== 1 ? 's' : ''})
            </label>
            <button
              onClick={addRow}
              className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
              style={{ background: 'var(--accent)', color: 'white' }}
            >
              <Plus size={11} /> Add Row
            </button>
          </div>
          <div className="flex-1 overflow-auto">
            <table className="w-full text-xs">
              <thead>
                <tr style={{ background: 'var(--bg-elevated)' }}>
                  <th className="px-2 py-1.5 text-left font-medium w-8" style={{ color: 'var(--text-muted)' }}>#</th>
                  {variables.map(v => (
                    <th key={v.name} className="px-2 py-1.5 text-left font-medium"
                      style={{ color: 'var(--text-muted)' }}>{v.label}</th>
                  ))}
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="px-2 py-1 text-center" style={{ color: 'var(--text-muted)' }}>{ri + 1}</td>
                    {variables.map(v => (
                      <td key={v.name} className="px-1 py-1">
                        <input
                          value={row[v.name] ?? ''}
                          onChange={e => setCell(ri, v.name, e.target.value)}
                          className="w-full px-2 py-1 text-xs rounded border focus:outline-none"
                          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          placeholder={v.label}
                        />
                      </td>
                    ))}
                    <td className="px-1 py-1">
                      <button onClick={() => removeRow(ri)} className="p-1 rounded"
                        style={{ color: 'var(--text-muted)' }}>
                        <Trash2 size={11} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Generate button */}
      {variables.length > 0 && (
        <div className="flex items-center gap-3">
          <button
            onClick={handleGenerate}
            disabled={generating || !templateId || rows.length === 0}
            className="flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium text-white disabled:opacity-50"
            style={{ background: 'var(--accent)' }}
          >
            {generating ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />}
            Generate {rows.length} Letter{rows.length !== 1 ? 's' : ''}
          </button>
          {results.length > 0 && (
            <button onClick={downloadAll}
              className="flex items-center gap-1.5 px-3 py-2.5 text-sm rounded-lg border"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              <Download size={13} /> Download All
            </button>
          )}
        </div>
      )}

      {/* Results */}
      {results.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Generated Letters
          </h3>
          {results.map(r => (
            <div key={r.index}
              className="rounded-xl border overflow-hidden"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
              <div
                className="flex items-center gap-2 px-4 py-3 cursor-pointer"
                onClick={() => setExpanded(expanded === r.index ? null : r.index)}
              >
                {r.error
                  ? <AlertCircle size={14} className="text-red-400" />
                  : <CheckCircle2 size={14} className="text-green-400" />}
                <span className="text-sm font-medium flex-1" style={{ color: 'var(--text-primary)' }}>
                  Row {r.index + 1} — {Object.values(r.variables).filter(Boolean)[0] || '(no label)'}
                </span>
                {!r.error && (
                  <button
                    onClick={e => { e.stopPropagation(); downloadText(r.content, `letter_${r.index + 1}.txt`) }}
                    className="p-1 rounded" style={{ color: 'var(--text-muted)' }}>
                    <Download size={12} />
                  </button>
                )}
                {expanded === r.index ? <ChevronUp size={14} style={{ color: 'var(--text-muted)' }} />
                  : <ChevronDown size={14} style={{ color: 'var(--text-muted)' }} />}
              </div>
              {expanded === r.index && (
                <div className="px-4 pb-4">
                  {r.error
                    ? <p className="text-xs text-red-400">{r.error}</p>
                    : <pre className="text-xs leading-relaxed whitespace-pre-wrap max-h-80 overflow-y-auto"
                        style={{ color: 'var(--text-secondary)', fontFamily: 'inherit' }}>
                        {r.content}
                      </pre>
                  }
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
