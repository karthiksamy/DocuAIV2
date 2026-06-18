import { useState, useRef, useCallback, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import {
  UploadCloud, FileSpreadsheet, Trash2, Brain, Search,
  X, AlertCircle, TrendingUp, Hash, Type, Calendar, Layers,
  ArrowUpDown, CheckCircle2, XCircle, Loader2, Send, Filter,
  Table, BarChart2, Terminal, Database, LineChart as LineChartIcon,
  Play, Sparkles, Copy, ChevronDown,
} from 'lucide-react'
import { useDropzone } from 'react-dropzone'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import toast from 'react-hot-toast'
import clsx from 'clsx'
import { format } from 'date-fns'
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell, Legend,
  LineChart, Line,
} from 'recharts'
import { dataAnalysisApi, streamDataAnalysis } from '../services/api'
import { divisionsApi } from '../services/api'

// ── Types ─────────────────────────────────────────────────────────────────────

interface ColHeader { name: string; dtype: string }
interface SheetSummary {
  id: number; sheet_name: string; row_count: number; col_count: number
  headers: ColHeader[]; parse_error?: string
}
interface Dataset {
  id: number; original_filename: string; file_size: number; sheet_count: number
  division_id: number | null; description: string | null; tags: string[]; created_at: string
}
interface DatasetDetail extends Dataset { sheets: SheetSummary[] }
interface ColStats {
  total: number; null_count: number; null_pct: number; unique_count: number
  mean?: number; std?: number; min?: number; max?: number
  q25?: number; median?: number; q75?: number; sum?: number
  top_values?: Record<string, number>; min_date?: string; max_date?: string
}
interface SheetStats {
  sheet_name: string; row_count: number; col_count: number
  headers: ColHeader[]; stats: Record<string, ColStats>
}
interface SheetData {
  total: number; page: number; page_size: number
  rows: Record<string, any>[]; headers: ColHeader[]
}
interface QueryResult {
  columns: string[]; rows: Record<string, any>[]; row_count: number
  truncated?: boolean; error: string | null; generated_sql?: string | null
}
interface ExecResult {
  output: string; charts: string[]; error: string | null; code: string
}

// ── Palette ───────────────────────────────────────────────────────────────────

const CHART_COLORS = ['#7c6af5', '#10b981', '#f59e0b', '#ef4444', '#3b82f6', '#ec4899', '#14b8a6', '#f97316']

const DTYPE_ICON: Record<string, React.ReactNode> = {
  integer: <Hash size={12} />, decimal: <TrendingUp size={12} />, numeric: <TrendingUp size={12} />,
  categorical: <Layers size={12} />, date: <Calendar size={12} />, text: <Type size={12} />,
  boolean: <CheckCircle2 size={12} />,
}
const DTYPE_COLOR: Record<string, string> = {
  integer: '#6366f1', decimal: '#8b5cf6', numeric: '#8b5cf6',
  categorical: '#f59e0b', date: '#10b981', text: '#64748b', boolean: '#ef4444',
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const fmtBytes = (b: number) =>
  b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`

// ── Stat fill-rate ring ───────────────────────────────────────────────────────

function FillRing({ pct, color }: { pct: number; color: string }) {
  const r = 16; const c = 2 * Math.PI * r; const fill = c * (pct / 100)
  return (
    <svg width={40} height={40}>
      <circle cx={20} cy={20} r={r} fill="none" stroke="var(--border-subtle)" strokeWidth={4} />
      <circle cx={20} cy={20} r={r} fill="none" stroke={color} strokeWidth={4}
        strokeDasharray={`${fill} ${c}`} strokeDashoffset={c / 4} strokeLinecap="round" />
      <text x={20} y={24} textAnchor="middle" fontSize={9} fill="var(--text-muted)" fontWeight={600}>{pct}%</text>
    </svg>
  )
}

// ── Column stat card (Stats tab) ──────────────────────────────────────────────

function ColStatCard({ header, stats }: { header: ColHeader; stats: ColStats }) {
  const fill = stats.total > 0 ? Math.round(((stats.total - stats.null_count) / stats.total) * 100) : 0
  const color = DTYPE_COLOR[header.dtype] ?? '#64748b'
  const topEntries = stats.top_values ? Object.entries(stats.top_values).slice(0, 8) : []
  const barData = topEntries.map(([name, value]) => ({ name: String(name).slice(0, 16), value }))

  return (
    <div className="rounded-xl border p-4 flex flex-col gap-3"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
      <div className="flex items-start gap-2">
        <div className="w-7 h-7 rounded-md flex items-center justify-center flex-shrink-0"
          style={{ background: color + '20', color }}>
          {DTYPE_ICON[header.dtype] ?? <Hash size={12} />}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}
            title={header.name}>{header.name}</p>
          <p className="text-[11px]" style={{ color }}>{header.dtype}</p>
        </div>
        <FillRing pct={fill} color={color} />
      </div>

      {stats.mean !== undefined && (
        <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {([['Min', stats.min], ['Max', stats.max], ['Mean', stats.mean], ['Std', stats.std],
            ['Median', stats.median], ['Sum', stats.sum?.toLocaleString()]] as [string, any][]).map(([k, v]) => (
            <span key={k}>{k} <b style={{ color: 'var(--text-primary)' }}>{v ?? '—'}</b></span>
          ))}
        </div>
      )}

      {stats.min_date && (
        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {stats.min_date} → {stats.max_date}
        </p>
      )}

      {barData.length > 0 && (
        <ResponsiveContainer width="100%" height={80}>
          <BarChart data={barData} margin={{ top: 0, right: 0, left: -28, bottom: 0 }}>
            <XAxis dataKey="name" tick={{ fontSize: 9, fill: 'var(--text-muted)' }} tickLine={false} axisLine={false} interval={0} />
            <YAxis tick={{ fontSize: 9, fill: 'var(--text-muted)' }} tickLine={false} axisLine={false} />
            <Tooltip contentStyle={{ fontSize: 11, background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }} />
            <Bar dataKey="value" fill={color} radius={[2, 2, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      )}

      <div className="flex gap-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>
        <span>{stats.null_count} nulls ({stats.null_pct}%)</span>
        <span>{stats.unique_count} unique</span>
      </div>
    </div>
  )
}

// ── Charts tab ────────────────────────────────────────────────────────────────

function ChartsTab({ sheetStats }: { sheetStats: SheetStats }) {
  const numericCols = sheetStats.headers.filter(h =>
    ['integer', 'decimal', 'numeric'].includes(h.dtype)
  )
  const categoricalCols = sheetStats.headers.filter(h => h.dtype === 'categorical')

  // Completeness chart data
  const completenessData = sheetStats.headers.map(h => ({
    name: h.name.slice(0, 20),
    fill: sheetStats.stats[h.name]?.null_count === undefined ? 100
      : Math.round(((sheetStats.stats[h.name].total - sheetStats.stats[h.name].null_count) /
        Math.max(sheetStats.stats[h.name].total, 1)) * 100),
  }))

  // Numeric means comparison
  const numericMeans = numericCols
    .map(h => ({ name: h.name.slice(0, 20), mean: sheetStats.stats[h.name]?.mean ?? 0 }))
    .filter(d => d.mean !== 0)

  // Sum comparison
  const numericSums = numericCols
    .map(h => ({ name: h.name.slice(0, 20), sum: sheetStats.stats[h.name]?.sum ?? 0 }))
    .filter(d => d.sum !== 0)

  const tooltipStyle = {
    fontSize: 11, background: 'var(--bg-surface)',
    border: '1px solid var(--border-subtle)', color: 'var(--text-primary)',
  }
  const axisStyle = { fontSize: 10, fill: 'var(--text-muted)' }

  return (
    <div className="space-y-6">
      {/* Data completeness */}
      <div className="rounded-xl border p-4" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <h3 className="text-sm font-semibold mb-3" style={{ color: 'var(--text-primary)' }}>
          Data Completeness (% filled per column)
        </h3>
        <ResponsiveContainer width="100%" height={180}>
          <BarChart data={completenessData} margin={{ top: 0, right: 10, left: -20, bottom: 40 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
            <XAxis dataKey="name" tick={{ ...axisStyle }} angle={-35} textAnchor="end" interval={0} tickLine={false} />
            <YAxis tick={axisStyle} domain={[0, 100]} tickFormatter={v => `${v}%`} tickLine={false} axisLine={false} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => [`${v}%`, 'Fill Rate']} />
            <Bar dataKey="fill" radius={[3, 3, 0, 0]}>
              {completenessData.map((d, i) => (
                <Cell key={i} fill={d.fill >= 90 ? '#10b981' : d.fill >= 70 ? '#f59e0b' : '#ef4444'} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Numeric means */}
      {numericMeans.length > 0 && (
        <div className="rounded-xl border p-4" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <h3 className="text-sm font-semibold mb-3" style={{ color: 'var(--text-primary)' }}>
            Numeric Column Means
          </h3>
          <ResponsiveContainer width="100%" height={160}>
            <BarChart data={numericMeans} margin={{ top: 0, right: 10, left: -20, bottom: 40 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
              <XAxis dataKey="name" tick={axisStyle} angle={-35} textAnchor="end" interval={0} tickLine={false} />
              <YAxis tick={axisStyle} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Bar dataKey="mean" fill="#7c6af5" radius={[3, 3, 0, 0]}>
                {numericMeans.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Numeric sums */}
      {numericSums.length > 0 && (
        <div className="rounded-xl border p-4" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <h3 className="text-sm font-semibold mb-3" style={{ color: 'var(--text-primary)' }}>
            Numeric Column Totals (Sum)
          </h3>
          <ResponsiveContainer width="100%" height={160}>
            <BarChart data={numericSums} margin={{ top: 0, right: 10, left: -20, bottom: 40 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
              <XAxis dataKey="name" tick={axisStyle} angle={-35} textAnchor="end" interval={0} tickLine={false} />
              <YAxis tick={axisStyle} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Bar dataKey="sum" fill="#10b981" radius={[3, 3, 0, 0]}>
                {numericSums.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Categorical distributions */}
      {categoricalCols.map(h => {
        const topVals = sheetStats.stats[h.name]?.top_values
        if (!topVals) return null
        const pieData = Object.entries(topVals).slice(0, 6).map(([name, value]) => ({ name, value }))
        return (
          <div key={h.name} className="rounded-xl border p-4" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
            <h3 className="text-sm font-semibold mb-3" style={{ color: 'var(--text-primary)' }}>
              {h.name} — Distribution
            </h3>
            <div className="flex gap-6 items-center flex-wrap">
              <PieChart width={180} height={160}>
                <Pie data={pieData} cx={85} cy={75} innerRadius={40} outerRadius={70} dataKey="value" paddingAngle={3}>
                  {pieData.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                </Pie>
                <Tooltip contentStyle={tooltipStyle} />
              </PieChart>
              <div className="space-y-1.5">
                {pieData.map((d, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                    <div className="w-3 h-3 rounded-sm flex-shrink-0" style={{ background: CHART_COLORS[i % CHART_COLORS.length] }} />
                    <span className="truncate max-w-[140px]">{d.name}</span>
                    <span className="font-semibold tabular-nums ml-auto" style={{ color: 'var(--text-primary)' }}>{d.value}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )
      })}

      {numericCols.length === 0 && categoricalCols.length === 0 && (
        <div className="text-center py-12" style={{ color: 'var(--text-muted)' }}>
          <BarChart2 size={32} className="mx-auto mb-3 opacity-30" />
          <p className="text-sm">No numeric or categorical columns detected to chart.</p>
        </div>
      )}
    </div>
  )
}

// ── Query tab (DuckDB SQL) ────────────────────────────────────────────────────

function QueryTab({ datasetId, sheetName, headers }: {
  datasetId: number; sheetName: string; headers: ColHeader[]
}) {
  const [question, setQuestion] = useState('')
  const [sql, setSql] = useState('')
  const [result, setResult] = useState<QueryResult | null>(null)
  const [generatingSQL, setGeneratingSQL] = useState(false)
  const [runningQuery, setRunningQuery] = useState(false)

  const generateSQL = async () => {
    if (!question.trim()) return
    setGeneratingSQL(true)
    try {
      const res = await dataAnalysisApi.query(datasetId, {
        sheet_name: sheetName, question: question.trim(),
      })
      if (res.data.generated_sql) setSql(res.data.generated_sql)
      setResult(res.data)
    } catch (e: any) {
      toast.error(e.response?.data?.detail || 'Failed to generate SQL')
    } finally { setGeneratingSQL(false) }
  }

  const runSQL = async () => {
    if (!sql.trim()) return
    setRunningQuery(true)
    try {
      const res = await dataAnalysisApi.query(datasetId, { sheet_name: sheetName, sql: sql.trim() })
      setResult(res.data)
    } catch (e: any) {
      toast.error(e.response?.data?.detail || 'Query failed')
    } finally { setRunningQuery(false) }
  }

  const SAMPLE_QUERIES = [
    `SELECT COUNT(*) as total_rows FROM data`,
    `SELECT * FROM data LIMIT 10`,
    `SELECT *, ROW_NUMBER() OVER () as rn FROM data ORDER BY rn DESC LIMIT 20`,
  ]

  return (
    <div className="space-y-4">
      {/* NL → SQL */}
      <div className="rounded-xl border p-4 space-y-3"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
          Ask in plain English — AI generates the SQL
        </p>
        <div className="flex gap-2">
          <input
            value={question} onChange={e => setQuestion(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && !generatingSQL && generateSQL()}
            placeholder='e.g. "Which field office has the highest total land area?"'
            className="flex-1 px-3 py-2 text-xs rounded-lg border outline-none"
            style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
          <button onClick={generateSQL} disabled={generatingSQL || !question.trim()}
            className="px-3 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
            style={{ background: 'var(--accent)' }}>
            {generatingSQL ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            Generate SQL
          </button>
        </div>

        {/* Quick NL prompts */}
        <div className="flex flex-wrap gap-2">
          {[
            'Total and average by each category',
            'Top 10 rows by highest value',
            'Count of non-null values per column',
            'Group by division and sum all numeric columns',
          ].map(q => (
            <button key={q} onClick={() => { setQuestion(q); }}
              className="px-2 py-1 rounded-full text-[11px] border transition-all hover:border-[var(--accent)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', background: 'var(--bg-base)' }}>
              {q}
            </button>
          ))}
        </div>
      </div>

      {/* SQL editor */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            SQL (DuckDB) — edit and run directly
          </p>
          <div className="flex gap-2">
            <select onChange={e => setSql(e.target.value)} defaultValue=""
              className="text-xs rounded border px-2 py-1 outline-none"
              style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
              <option value="" disabled>Sample queries…</option>
              {SAMPLE_QUERIES.map((q, i) => <option key={i} value={q}>{q.slice(0, 50)}…</option>)}
            </select>
            <button onClick={() => { setSql(''); setResult(null) }}
              className="text-xs px-2 py-1 rounded border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
              Clear
            </button>
          </div>
        </div>
        <div className="relative">
          <textarea
            value={sql} onChange={e => setSql(e.target.value)}
            rows={5}
            placeholder="SELECT * FROM data LIMIT 50"
            className="w-full px-3 py-2.5 text-xs font-mono rounded-xl border outline-none resize-y"
            style={{ background: '#0d1117', borderColor: 'var(--border-subtle)', color: '#e6edf3', lineHeight: 1.6, minHeight: 100 }}
          />
        </div>
        <button onClick={runSQL} disabled={runningQuery || !sql.trim()}
          className="px-4 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
          style={{ background: '#10b981' }}>
          {runningQuery ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
          Run Query
        </button>
      </div>

      {/* Results */}
      {result && (
        <div className="space-y-2">
          {result.error ? (
            <div className="flex items-start gap-2 p-3 rounded-xl border border-red-500/30 bg-red-500/5 text-xs text-red-400">
              <AlertCircle size={14} className="flex-shrink-0 mt-0.5" />
              <pre className="whitespace-pre-wrap font-mono">{result.error}</pre>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {result.row_count.toLocaleString()} rows{result.truncated ? ` (showing first 500)` : ''}
                </p>
              </div>
              {result.rows.length > 0 && (
                <div className="overflow-auto rounded-xl border" style={{ borderColor: 'var(--border-subtle)', maxHeight: 380 }}>
                  <table className="w-full text-xs border-collapse" style={{ minWidth: result.columns.length * 100 }}>
                    <thead>
                      <tr style={{ background: 'var(--bg-surface)' }}>
                        {result.columns.map(c => (
                          <th key={c} className="px-3 py-2 text-left font-medium border-b whitespace-nowrap"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row, i) => (
                        <tr key={i} className="border-b hover:bg-white/5"
                          style={{ borderColor: 'var(--border-subtle)' }}>
                          {result.columns.map(c => (
                            <td key={c} className="px-3 py-1.5 max-w-[200px] truncate"
                              style={{ color: 'var(--text-primary)' }}
                              title={String(row[c] ?? '')}>
                              {row[c] == null
                                ? <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>—</span>
                                : String(row[c])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ── Code Interpreter tab ──────────────────────────────────────────────────────

function CodeTab({ datasetId, sheetName, headers }: {
  datasetId: number; sheetName: string; headers: ColHeader[]
}) {
  const [instruction, setInstruction] = useState('')
  const [code, setCode] = useState('')
  const [result, setResult] = useState<ExecResult | null>(null)
  const [generatingCode, setGeneratingCode] = useState(false)
  const [runningCode, setRunningCode] = useState(false)

  const generateCode = async () => {
    if (!instruction.trim()) return
    setGeneratingCode(true)
    try {
      const res = await dataAnalysisApi.execute(datasetId, {
        sheet_name: sheetName, instruction: instruction.trim(),
      })
      setCode(res.data.code || '')
      setResult(res.data)
    } catch (e: any) {
      toast.error(e.response?.data?.detail || 'Code generation failed')
    } finally { setGeneratingCode(false) }
  }

  const runCode = async () => {
    if (!code.trim()) return
    setRunningCode(true)
    try {
      const res = await dataAnalysisApi.execute(datasetId, {
        sheet_name: sheetName, code: code.trim(),
      })
      setResult(res.data)
    } catch (e: any) {
      toast.error(e.response?.data?.detail || 'Execution failed')
    } finally { setRunningCode(false) }
  }

  const QUICK_PROMPTS = [
    'Show descriptive statistics for all numeric columns',
    'Plot a bar chart of each categorical column top values',
    'Identify and print outliers (values > 3 std from mean)',
    'Correlation matrix of numeric columns',
    'Bar chart comparing totals of all numeric columns',
    'Show distribution histogram for each numeric column',
  ]

  return (
    <div className="space-y-4">
      {/* Instruction */}
      <div className="rounded-xl border p-4 space-y-3"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
          Describe what you want — AI writes and runs pandas code
        </p>
        <div className="flex gap-2">
          <input
            value={instruction} onChange={e => setInstruction(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && !generatingCode && generateCode()}
            placeholder='e.g. "Plot a bar chart comparing total area across field offices"'
            className="flex-1 px-3 py-2 text-xs rounded-lg border outline-none"
            style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
          <button onClick={generateCode} disabled={generatingCode || !instruction.trim()}
            className="px-3 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
            style={{ background: 'var(--accent)' }}>
            {generatingCode ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            Generate
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {QUICK_PROMPTS.map(p => (
            <button key={p} onClick={() => setInstruction(p)}
              className="px-2 py-1 rounded-full text-[11px] border transition-all hover:border-[var(--accent)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', background: 'var(--bg-base)' }}>
              {p}
            </button>
          ))}
        </div>
      </div>

      {/* Code editor */}
      {(code || generatingCode) && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <Terminal size={13} /> Generated Code (editable)
            </p>
            <button onClick={() => { navigator.clipboard.writeText(code); toast.success('Copied') }}
              className="text-xs px-2 py-1 rounded border flex items-center gap-1"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
              <Copy size={11} /> Copy
            </button>
          </div>
          <textarea
            value={code} onChange={e => setCode(e.target.value)}
            rows={12}
            className="w-full px-3 py-2.5 text-xs font-mono rounded-xl border outline-none resize-y"
            style={{ background: '#0d1117', borderColor: 'var(--border-subtle)', color: '#e6edf3', lineHeight: 1.6 }}
          />
          <button onClick={runCode} disabled={runningCode || !code.trim()}
            className="px-4 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
            style={{ background: '#10b981' }}>
            {runningCode ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            Run Code
          </button>
        </div>
      )}

      {generatingCode && !code && (
        <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
          <Loader2 size={13} className="animate-spin" /> Generating pandas code…
        </div>
      )}

      {/* Output */}
      {result && (
        <div className="space-y-3">
          {result.error && (
            <div className="flex items-start gap-2 p-3 rounded-xl border border-red-500/30 bg-red-500/5 text-xs text-red-400">
              <AlertCircle size={14} className="flex-shrink-0 mt-0.5" />
              <pre className="whitespace-pre-wrap font-mono text-[11px]">{result.error}</pre>
            </div>
          )}
          {result.output && (
            <div className="rounded-xl border p-4"
              style={{ background: '#0d1117', borderColor: 'var(--border-subtle)' }}>
              <p className="text-[11px] font-semibold mb-2" style={{ color: '#7ee787' }}>Output</p>
              <pre className="text-[11px] font-mono whitespace-pre-wrap" style={{ color: '#e6edf3' }}>
                {result.output}
              </pre>
            </div>
          )}
          {result.charts.length > 0 && (
            <div className="space-y-3">
              <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                Charts ({result.charts.length})
              </p>
              {result.charts.map((b64, i) => (
                <div key={i} className="rounded-xl border overflow-hidden"
                  style={{ borderColor: 'var(--border-subtle)' }}>
                  <img src={`data:image/png;base64,${b64}`} alt={`Chart ${i + 1}`}
                    className="w-full" style={{ background: 'white' }} />
                </div>
              ))}
            </div>
          )}
          {!result.error && !result.output && result.charts.length === 0 && (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Code ran but produced no output or charts.</p>
          )}
        </div>
      )}
    </div>
  )
}

// ── Data table ────────────────────────────────────────────────────────────────

function DataTable({ data, headers }: { data: Record<string, any>[]; headers: ColHeader[] }) {
  const [sortCol, setSortCol] = useState<string | null>(null)
  const [sortAsc, setSortAsc] = useState(true)
  const [search, setSearch] = useState('')

  const rows = [...data]
    .filter(row => !search || Object.values(row).some(v =>
      String(v ?? '').toLowerCase().includes(search.toLowerCase())))
    .sort((a, b) => {
      if (!sortCol) return 0
      const av = a[sortCol]; const bv = b[sortCol]
      if (av == null) return 1; if (bv == null) return -1
      return sortAsc ? (av > bv ? 1 : -1) : (av < bv ? 1 : -1)
    })

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-xs">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Filter rows…"
            className="w-full pl-7 pr-3 py-1.5 text-xs rounded-lg border outline-none"
            style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
        </div>
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{rows.length} shown</span>
      </div>
      <div className="overflow-auto rounded-xl border" style={{ borderColor: 'var(--border-subtle)', maxHeight: 420 }}>
        <table className="w-full text-xs border-collapse" style={{ minWidth: headers.length * 100 }}>
          <thead>
            <tr style={{ background: 'var(--bg-surface)' }}>
              {headers.map(h => (
                <th key={h.name} onClick={() => { sortCol === h.name ? setSortAsc(a => !a) : (setSortCol(h.name), setSortAsc(true)) }}
                  className="px-3 py-2 text-left font-medium cursor-pointer select-none border-b whitespace-nowrap"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                  <div className="flex items-center gap-1">
                    <span style={{ color: DTYPE_COLOR[h.dtype] }}>{DTYPE_ICON[h.dtype]}</span>
                    {h.name}
                    {sortCol === h.name && <ArrowUpDown size={10} className={sortAsc ? '' : 'rotate-180'} />}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-b hover:bg-white/5" style={{ borderColor: 'var(--border-subtle)' }}>
                {headers.map(h => (
                  <td key={h.name} className="px-3 py-1.5 max-w-[200px] truncate"
                    style={{ color: 'var(--text-primary)' }} title={String(row[h.name] ?? '')}>
                    {row[h.name] == null
                      ? <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>—</span>
                      : String(row[h.name])}
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={headers.length} className="text-center py-8"
                style={{ color: 'var(--text-muted)' }}>No rows match filter</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ── AI Insights panel ─────────────────────────────────────────────────────────

function AIPanel({ datasetId, sheetName }: { datasetId: number; sheetName: string }) {
  const [question, setQuestion] = useState('')
  const [markdown, setMarkdown] = useState('')
  const [running, setRunning] = useState(false)
  const ctrlRef = useRef<AbortController | null>(null)

  const run = (q?: string) => {
    if (running) { ctrlRef.current?.abort(); return }
    setMarkdown(''); setRunning(true)
    ctrlRef.current = streamDataAnalysis(
      datasetId, { sheet_name: sheetName, question: q || question || undefined },
      token => setMarkdown(m => m + token),
      () => setRunning(false),
      err => { setRunning(false); toast.error(err) }
    )
  }

  useEffect(() => () => { ctrlRef.current?.abort() }, [])
  useEffect(() => { setMarkdown('') }, [sheetName, datasetId])

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <input value={question} onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && !running && run()}
          placeholder="Ask about this data, or leave blank for full executive analysis…"
          disabled={running}
          className="flex-1 px-3 py-2 text-xs rounded-lg border outline-none"
          style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
        <button onClick={() => run()}
          className="px-4 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5"
          style={{ background: running ? '#ef4444' : 'var(--accent)' }}>
          {running ? <><X size={13} />Stop</> : <><Brain size={13} />Analyse</>}
        </button>
      </div>
      {!markdown && (
        <div className="flex flex-wrap gap-2">
          {['Executive summary', 'Field office rankings', 'Data quality issues', 'Trend analysis', 'Key anomalies'].map(q => (
            <button key={q} onClick={() => { setQuestion(q); run(q) }}
              className="px-2.5 py-1 rounded-full text-[11px] border transition-colors hover:border-[var(--accent)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', background: 'var(--bg-surface)' }}>
              {q}
            </button>
          ))}
        </div>
      )}
      {(markdown || running) && (
        <div className="rounded-xl border p-4 min-h-[120px]"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          {running && !markdown && (
            <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <Loader2 size={14} className="animate-spin" /> Analysing…
            </div>
          )}
          <div className="prose prose-sm max-w-none text-xs leading-relaxed"
            style={{ '--tw-prose-body': 'var(--text-primary)', '--tw-prose-headings': 'var(--text-primary)' } as any}>
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
          </div>
          {running && <span className="inline-block w-1.5 h-3.5 bg-current animate-pulse ml-0.5" />}
        </div>
      )}
    </div>
  )
}

// ── Upload panel ──────────────────────────────────────────────────────────────

function UploadPanel({ onUploaded }: { onUploaded: (id: number) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [desc, setDesc] = useState('')
  const [divisionId, setDivisionId] = useState<number | ''>('')
  const [uploading, setUploading] = useState(false)

  const { data: divisions = [] } = useQuery('divisions-list', () =>
    divisionsApi.list().then(r => r.data))

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: useCallback((a: File[]) => { if (a[0]) setFile(a[0]) }, []),
    accept: {
      'application/vnd.ms-excel': ['.xls'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
      'text/csv': ['.csv'],
    },
    maxFiles: 1,
  })

  const submit = async () => {
    if (!file) return
    const fd = new FormData()
    fd.append('file', file)
    if (desc) fd.append('description', desc)
    if (divisionId) fd.append('division_id', String(divisionId))
    setUploading(true)
    try {
      const res = await dataAnalysisApi.upload(fd)
      toast.success(`Parsed ${res.data.sheet_count} sheet(s)`)
      onUploaded(res.data.id)
      setFile(null); setDesc('')
    } catch (e: any) {
      toast.error(e.response?.data?.detail || 'Upload failed')
    } finally { setUploading(false) }
  }

  return (
    <div className="space-y-3">
      <div {...getRootProps()} className={clsx(
        'border-2 border-dashed rounded-xl p-5 text-center cursor-pointer transition-all',
        isDragActive ? 'border-[var(--accent)] bg-[var(--accent)]/5' : 'hover:border-[var(--accent)]/60',
      )} style={{ borderColor: isDragActive ? 'var(--accent)' : 'var(--border-subtle)' }}>
        <input {...getInputProps()} />
        {file ? (
          <div className="flex items-center justify-center gap-2">
            <FileSpreadsheet size={18} style={{ color: '#22c55e' }} />
            <div className="text-left">
              <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>{file.name}</p>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{fmtBytes(file.size)}</p>
            </div>
            <button onClick={e => { e.stopPropagation(); setFile(null) }} className="ml-1 p-1 rounded text-red-400">
              <X size={13} />
            </button>
          </div>
        ) : (
          <>
            <UploadCloud size={24} className="mx-auto mb-1.5" style={{ color: 'var(--text-muted)' }} />
            <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
              {isDragActive ? 'Drop here' : 'Drop Excel / CSV file'}
            </p>
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>.xlsx .xls .csv</p>
          </>
        )}
      </div>
      <textarea value={desc} onChange={e => setDesc(e.target.value)} placeholder="Description (optional)"
        rows={2} className="w-full px-3 py-2 text-xs rounded-lg border outline-none resize-none"
        style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
      {divisions.length > 0 && (
        <select value={divisionId} onChange={e => setDivisionId(e.target.value ? Number(e.target.value) : '')}
          className="w-full px-3 py-2 text-xs rounded-lg border outline-none"
          style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
          <option value="">Division (optional)</option>
          {divisions.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      )}
      <button onClick={submit} disabled={!file || uploading}
        className="w-full py-2 rounded-lg text-sm font-medium text-white disabled:opacity-50 flex items-center justify-center gap-2"
        style={{ background: 'var(--accent)' }}>
        {uploading ? <><Loader2 size={14} className="animate-spin" />Parsing…</> : <><UploadCloud size={14} />Upload & Analyse</>}
      </button>
    </div>
  )
}

// ── Tab definitions ───────────────────────────────────────────────────────────

type Tab = 'data' | 'stats' | 'charts' | 'query' | 'code' | 'ai'

const TABS: { key: Tab; icon: any; label: string }[] = [
  { key: 'data',   icon: Table,         label: 'Data'     },
  { key: 'stats',  icon: BarChart2,     label: 'Stats'    },
  { key: 'charts', icon: LineChartIcon, label: 'Charts'   },
  { key: 'query',  icon: Database,      label: 'SQL Query' },
  { key: 'code',   icon: Terminal,      label: 'Code'     },
  { key: 'ai',     icon: Brain,         label: 'AI'       },
]

// ── Main page ─────────────────────────────────────────────────────────────────

export default function DataAnalysisPage() {
  const queryClient = useQueryClient()
  const [activeDatasetId, setActiveDatasetId] = useState<number | null>(null)
  const [activeSheet, setActiveSheet] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<Tab>('data')
  const [divFilter, setDivFilter] = useState<number | ''>('')
  const [showUpload, setShowUpload] = useState(false)

  const { data: divisions = [] } = useQuery('divisions-list', () =>
    divisionsApi.list().then(r => r.data))

  const { data: datasets = [], isLoading } = useQuery(
    ['da-datasets', divFilter],
    () => dataAnalysisApi.list({ division_id: divFilter || undefined }).then(r => r.data),
    { keepPreviousData: true }
  )

  const { data: detail } = useQuery<DatasetDetail>(
    ['da-dataset', activeDatasetId],
    () => dataAnalysisApi.get(activeDatasetId!).then(r => r.data),
    { enabled: !!activeDatasetId }
  )

  const statsEnabled = !!activeDatasetId && !!activeSheet && (activeTab === 'stats' || activeTab === 'charts')
  const { data: sheetStats } = useQuery<SheetStats>(
    ['da-sheetstats', activeDatasetId, activeSheet],
    () => dataAnalysisApi.sheetStats(activeDatasetId!, activeSheet!).then(r => r.data),
    { enabled: statsEnabled }
  )

  const { data: sheetData } = useQuery<SheetData>(
    ['da-sheetdata', activeDatasetId, activeSheet],
    () => dataAnalysisApi.sheetData(activeDatasetId!, activeSheet!).then(r => r.data),
    { enabled: !!activeDatasetId && !!activeSheet && activeTab === 'data' }
  )

  const deleteMutation = useMutation({
    mutationFn: (id: number) => dataAnalysisApi.delete(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries(['da-datasets'])
      if (activeDatasetId === id) { setActiveDatasetId(null); setActiveSheet(null) }
      toast.success('Deleted')
    },
    onError: () => toast.error('Delete failed'),
  })

  const handleUploaded = (id: number) => {
    queryClient.invalidateQueries(['da-datasets'])
    setActiveDatasetId(id); setActiveTab('data'); setShowUpload(false)
  }

  useEffect(() => {
    if (detail?.sheets?.length && !activeSheet)
      setActiveSheet(detail.sheets[0].sheet_name)
  }, [detail])

  useEffect(() => { setActiveSheet(null) }, [activeDatasetId])

  const currentSheetMeta = detail?.sheets?.find(s => s.sheet_name === activeSheet)

  return (
    <div className="flex h-full overflow-hidden" style={{ background: 'var(--bg-base)' }}>

      {/* ── Sidebar ─────────────────────────────────────────────────────────── */}
      <aside className="w-68 flex-shrink-0 flex flex-col border-r overflow-hidden"
        style={{ width: 260, borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>

        <div className="px-4 py-3 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2">
            <FileSpreadsheet size={15} style={{ color: 'var(--accent)' }} />
            <span className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>Data Analysis</span>
          </div>
          <button onClick={() => setShowUpload(v => !v)}
            className="p-1.5 rounded-lg transition-colors hover:bg-[var(--accent)]/10"
            style={{ color: showUpload ? 'var(--accent)' : 'var(--text-muted)' }}>
            <UploadCloud size={15} />
          </button>
        </div>

        {showUpload && (
          <div className="p-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <UploadPanel onUploaded={handleUploaded} />
          </div>
        )}

        {divisions.length > 0 && (
          <div className="px-3 py-2 border-b flex items-center gap-1.5"
            style={{ borderColor: 'var(--border-subtle)' }}>
            <Filter size={11} style={{ color: 'var(--text-muted)' }} />
            <select value={divFilter} onChange={e => setDivFilter(e.target.value ? Number(e.target.value) : '')}
              className="flex-1 text-xs rounded border px-2 py-1 outline-none"
              style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
              <option value="">All Divisions</option>
              {divisions.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {isLoading ? (
            <div className="flex justify-center py-10">
              <Loader2 size={18} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
            </div>
          ) : (datasets as Dataset[]).length === 0 ? (
            <div className="text-center py-10 space-y-2">
              <FileSpreadsheet size={28} className="mx-auto opacity-20" style={{ color: 'var(--text-muted)' }} />
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>No datasets yet</p>
              <button onClick={() => setShowUpload(true)} className="text-xs font-medium" style={{ color: 'var(--accent)' }}>
                Upload first file
              </button>
            </div>
          ) : (datasets as Dataset[]).map(d => (
            <div key={d.id} onClick={() => { setActiveDatasetId(d.id); setActiveTab('data') }}
              className={clsx(
                'group flex items-start gap-2 p-2.5 rounded-xl cursor-pointer transition-all',
                activeDatasetId === d.id ? 'ring-1 ring-[var(--accent)] bg-[var(--accent)]/10' : 'hover:bg-white/5'
              )}>
              <FileSpreadsheet size={15} className="flex-shrink-0 mt-0.5"
                style={{ color: activeDatasetId === d.id ? 'var(--accent)' : 'var(--text-muted)' }} />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>{d.original_filename}</p>
                <div className="flex gap-2 mt-0.5">
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{d.sheet_count} sheet{d.sheet_count !== 1 ? 's' : ''}</span>
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{fmtBytes(d.file_size)}</span>
                </div>
                {d.created_at && (
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {format(new Date(d.created_at), 'dd MMM yyyy')}
                  </p>
                )}
              </div>
              <button onClick={e => { e.stopPropagation(); deleteMutation.mutate(d.id) }}
                className="opacity-0 group-hover:opacity-100 p-1 rounded text-red-400 hover:bg-red-500/10 transition-all flex-shrink-0">
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      </aside>

      {/* ── Main ────────────────────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {!activeDatasetId ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 p-8">
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center"
              style={{ background: 'var(--accent)' + '20' }}>
              <BarChart2 size={30} style={{ color: 'var(--accent)' }} />
            </div>
            <div className="text-center">
              <h2 className="text-xl font-bold mb-1" style={{ color: 'var(--text-primary)' }}>AI Data Analysis</h2>
              <p className="text-sm max-w-md" style={{ color: 'var(--text-muted)' }}>
                Upload Excel or CSV files collected from DGDE field offices. Get full-dataset SQL queries,
                AI-generated pandas charts, and streaming LLM insights — all locally on your server.
              </p>
            </div>
            <div className="flex gap-3 flex-wrap justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {[['DuckDB SQL', 'Full dataset queries, no row limit'],
                ['Code Interpreter', 'AI writes & runs pandas + matplotlib'],
                ['AI Insights', 'Streaming LLM analysis'],
                ['Recharts', 'Interactive bar, pie & line charts'],
              ].map(([title, desc]) => (
                <div key={title} className="rounded-xl border px-3 py-2 text-center" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
                  <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{title}</p>
                  <p className="text-[11px]">{desc}</p>
                </div>
              ))}
            </div>
            <button onClick={() => setShowUpload(true)}
              className="px-5 py-2.5 rounded-xl text-sm font-medium text-white flex items-center gap-2"
              style={{ background: 'var(--accent)' }}>
              <UploadCloud size={15} /> Upload Excel / CSV
            </button>
          </div>
        ) : (
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Title bar */}
            <div className="px-5 py-3 border-b flex items-center gap-3 flex-shrink-0"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
              <FileSpreadsheet size={17} style={{ color: 'var(--accent)' }} />
              <div className="flex-1 min-w-0">
                <h2 className="text-sm font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                  {detail?.original_filename ?? '…'}
                </h2>
                {detail && (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {detail.sheet_count} sheet{detail.sheet_count !== 1 ? 's' : ''} · {fmtBytes(detail.file_size)}
                    {detail.description && ` · ${detail.description}`}
                  </p>
                )}
              </div>
              {/* Tabs */}
              <div className="flex items-center gap-0.5 rounded-xl p-1 border overflow-x-auto"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-base)' }}>
                {TABS.map(({ key, icon: Icon, label }) => (
                  <button key={key} onClick={() => setActiveTab(key)}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap"
                    style={activeTab === key
                      ? { background: 'var(--accent)', color: 'white' }
                      : { color: 'var(--text-secondary)' }}>
                    <Icon size={12} />{label}
                  </button>
                ))}
              </div>
            </div>

            {/* Sheet tabs */}
            {detail?.sheets && detail.sheets.length > 1 && (
              <div className="flex items-center gap-1 px-5 py-2 border-b overflow-x-auto flex-shrink-0"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
                {detail.sheets.map(s => (
                  <button key={s.sheet_name} onClick={() => setActiveSheet(s.sheet_name)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs whitespace-nowrap transition-all"
                    style={activeSheet === s.sheet_name
                      ? { background: 'var(--accent)' + '20', color: 'var(--accent)' }
                      : { color: 'var(--text-secondary)' }}>
                    <Layers size={11} />
                    {s.sheet_name}
                    {s.parse_error
                      ? <XCircle size={10} className="text-red-400" />
                      : <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{s.row_count.toLocaleString()}r</span>}
                  </button>
                ))}
              </div>
            )}

            {/* Sheet meta bar */}
            {currentSheetMeta && (
              <div className="px-5 py-1.5 border-b flex items-center gap-4 flex-shrink-0"
                style={{ borderColor: 'var(--border-subtle)' }}>
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  <b style={{ color: 'var(--text-primary)' }}>{currentSheetMeta.row_count.toLocaleString()}</b> rows ·{' '}
                  <b style={{ color: 'var(--text-primary)' }}>{currentSheetMeta.col_count}</b> columns
                </span>
                {currentSheetMeta.parse_error && (
                  <span className="flex items-center gap-1 text-xs text-red-400">
                    <AlertCircle size={11} />{currentSheetMeta.parse_error}
                  </span>
                )}
                <div className="flex items-center gap-3 ml-auto">
                  {Array.from(new Set(currentSheetMeta.headers.map(h => h.dtype))).map(dt => (
                    <span key={dt} className="flex items-center gap-1 text-[11px]"
                      style={{ color: DTYPE_COLOR[dt] ?? '#64748b' }}>
                      {DTYPE_ICON[dt]}{dt}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Tab content */}
            <div className="flex-1 overflow-auto p-5">
              {!activeSheet ? (
                <div className="flex items-center justify-center h-40">
                  <Loader2 size={22} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
                </div>
              ) : activeTab === 'data' ? (
                sheetData ? (
                  <div>
                    <p className="text-xs mb-3" style={{ color: 'var(--text-muted)' }}>
                      Showing preview rows (of {sheetData.total.toLocaleString()} total) · Use SQL tab for full-dataset queries
                    </p>
                    <DataTable data={sheetData.rows} headers={sheetData.headers} />
                  </div>
                ) : <div className="flex justify-center py-16"><Loader2 size={22} className="animate-spin" style={{ color: 'var(--text-muted)' }} /></div>

              ) : activeTab === 'stats' ? (
                sheetStats ? (
                  <div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
                      {[
                        { label: 'Rows', v: sheetStats.row_count.toLocaleString(), c: 'var(--accent)' },
                        { label: 'Columns', v: sheetStats.col_count, c: '#10b981' },
                        { label: 'Numeric', v: sheetStats.headers.filter(h => ['integer', 'decimal', 'numeric'].includes(h.dtype)).length, c: '#6366f1' },
                        { label: 'Categorical', v: sheetStats.headers.filter(h => h.dtype === 'categorical').length, c: '#f59e0b' },
                      ].map(({ label, v, c }) => (
                        <div key={label} className="rounded-xl border p-3 flex items-center gap-3"
                          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                          <div className="w-8 h-8 rounded-lg flex items-center justify-center"
                            style={{ background: c + '20' }}>
                            <BarChart2 size={13} style={{ color: c }} />
                          </div>
                          <div>
                            <p className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{v}</p>
                            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{label}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                      {sheetStats.headers.map(h => (
                        <ColStatCard key={h.name} header={h}
                          stats={sheetStats.stats[h.name] ?? { total: 0, null_count: 0, null_pct: 0, unique_count: 0 }} />
                      ))}
                    </div>
                  </div>
                ) : <div className="flex justify-center py-16"><Loader2 size={22} className="animate-spin" style={{ color: 'var(--text-muted)' }} /></div>

              ) : activeTab === 'charts' ? (
                sheetStats
                  ? <ChartsTab sheetStats={sheetStats} />
                  : <div className="flex justify-center py-16"><Loader2 size={22} className="animate-spin" style={{ color: 'var(--text-muted)' }} /></div>

              ) : activeTab === 'query' ? (
                <QueryTab datasetId={activeDatasetId} sheetName={activeSheet}
                  headers={currentSheetMeta?.headers ?? []} />

              ) : activeTab === 'code' ? (
                <CodeTab datasetId={activeDatasetId} sheetName={activeSheet}
                  headers={currentSheetMeta?.headers ?? []} />

              ) : activeTab === 'ai' ? (
                <AIPanel datasetId={activeDatasetId} sheetName={activeSheet} />

              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
