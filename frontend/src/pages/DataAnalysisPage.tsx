import { useState, useRef, useCallback, useEffect, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import {
  UploadCloud, FileSpreadsheet, Trash2, Brain, Search,
  X, AlertCircle, TrendingUp, Hash, Type, Calendar, Layers,
  ArrowUpDown, CheckCircle2, XCircle, Loader2, Send, Filter,
  Table, BarChart2, Terminal, Database, LineChart as LineChartIcon,
  Play, Sparkles, Copy, ChevronDown, Download, GitMerge, ShieldCheck,
  Plus, CheckSquare, RefreshCw, Percent,
  PieChart as PieChartIcon, Crosshair,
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
  LineChart, Line, ScatterChart, Scatter as RScatter, ZAxis,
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

// ── Chart Builder ─────────────────────────────────────────────────────────────

type ChartType = 'bar' | 'line' | 'pie' | 'scatter'

function ChartBuilder({ sheetStats, rows }: {
  sheetStats: SheetStats
  rows: Record<string, any>[]
}) {
  const [chartType, setChartType] = useState<ChartType>('bar')
  const [xField, setXField]       = useState('')
  const [yFields, setYFields]     = useState<string[]>([])
  const [aggregation, setAggregation] = useState<'sum' | 'mean' | 'count'>('sum')

  const numericCols = sheetStats.headers.filter(h => ['integer', 'decimal', 'numeric'].includes(h.dtype))
  const allCols = sheetStats.headers

  useEffect(() => { setXField(''); setYFields([]) }, [chartType])

  const toggleY = (col: string) =>
    setYFields(prev => prev.includes(col) ? prev.filter(c => c !== col) : [...prev, col].slice(0, 4))

  const chartData = useMemo(() => {
    if (!rows.length || !xField) return []

    if (chartType === 'scatter') {
      if (!yFields[0]) return []
      return rows
        .map(r => ({ x: Number(r[xField]) || 0, y: Number(r[yFields[0]]) || 0 }))
        .filter(p => isFinite(p.x) && isFinite(p.y))
        .slice(0, 500)
    }

    if (chartType === 'pie') {
      const grouped: Record<string, number[]> = {}
      rows.forEach(r => {
        const key = String(r[xField] ?? '(blank)').slice(0, 40)
        if (!grouped[key]) grouped[key] = []
        if (yFields[0]) {
          const v = Number(r[yFields[0]])
          if (isFinite(v)) grouped[key].push(v)
        } else grouped[key].push(1)
      })
      return Object.entries(grouped)
        .map(([name, vals]) => ({
          name,
          value:
            aggregation === 'count' || !yFields[0] ? vals.length
            : aggregation === 'mean'
              ? Math.round((vals.reduce((a, b) => a + b, 0) / Math.max(vals.length, 1)) * 100) / 100
              : Math.round(vals.reduce((a, b) => a + b, 0) * 100) / 100,
        }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 10)
    }

    // Bar or Line — group by xField, aggregate yFields
    if (yFields.length === 0) return []
    const grouped: Record<string, Record<string, number[]>> = {}
    rows.forEach(r => {
      const key = String(r[xField] ?? '(blank)').slice(0, 30)
      if (!grouped[key]) grouped[key] = {}
      yFields.forEach(yf => {
        if (!grouped[key][yf]) grouped[key][yf] = []
        const v = Number(r[yf])
        if (isFinite(v)) grouped[key][yf].push(v)
      })
    })
    return Object.entries(grouped)
      .map(([name, yMap]) => {
        const pt: Record<string, any> = { name }
        yFields.forEach(yf => {
          const vals = yMap[yf] || []
          pt[yf] =
            vals.length === 0 ? null
            : aggregation === 'count' ? vals.length
            : aggregation === 'mean'
              ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100
              : Math.round(vals.reduce((a, b) => a + b, 0) * 100) / 100
        })
        return pt
      })
      .sort((a, b) => yFields[0] ? (b[yFields[0]] ?? 0) - (a[yFields[0]] ?? 0) : 0)
      .slice(0, 30)
  }, [rows, chartType, xField, yFields, aggregation])

  const tooltipStyle = { fontSize: 11, background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-primary)' }
  const axisStyle = { fontSize: 10, fill: 'var(--text-muted)' }
  const canRender = chartData.length > 0

  return (
    <div className="rounded-xl border p-4 space-y-4" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
      {/* Header + chart type selector */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Custom Chart Builder</p>
        <div className="flex gap-1 rounded-xl border p-0.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-base)' }}>
          {([
            { type: 'bar'     as ChartType, icon: BarChart2,      label: 'Bar'     },
            { type: 'line'    as ChartType, icon: LineChartIcon,   label: 'Line'    },
            { type: 'pie'     as ChartType, icon: PieChartIcon,    label: 'Pie'     },
            { type: 'scatter' as ChartType, icon: Crosshair,       label: 'Scatter' },
          ]).map(({ type, icon: Icon, label }) => (
            <button key={type} onClick={() => setChartType(type)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
              style={chartType === type
                ? { background: 'var(--accent)', color: 'white' }
                : { color: 'var(--text-secondary)' }}>
              <Icon size={12} /> {label}
            </button>
          ))}
        </div>
      </div>

      {/* Field selectors */}
      <div className="flex flex-wrap gap-4">
        {/* X / Category field */}
        <div className="flex flex-col gap-1">
          <label className="text-[11px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
            {chartType === 'pie' ? 'Category' : chartType === 'scatter' ? 'X Axis (numeric)' : 'X Axis (group by)'}
          </label>
          <select value={xField} onChange={e => setXField(e.target.value)}
            className="text-xs rounded-lg border px-2 py-1.5 outline-none min-w-44"
            style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
            <option value="">— select field —</option>
            {(chartType === 'scatter' ? numericCols : allCols).map(h => (
              <option key={h.name} value={h.name}>{h.name}</option>
            ))}
          </select>
        </div>

        {/* Y field(s) */}
        <div className="flex flex-col gap-1 flex-1 min-w-0">
          <label className="text-[11px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
            {chartType === 'scatter' ? 'Y Axis (numeric)'
              : chartType === 'pie' ? 'Value (optional — defaults to count)'
              : 'Y Axis — values (select up to 4)'}
          </label>
          {(chartType === 'scatter' || chartType === 'pie') ? (
            <select value={yFields[0] ?? ''} onChange={e => setYFields(e.target.value ? [e.target.value] : [])}
              className="text-xs rounded-lg border px-2 py-1.5 outline-none min-w-44"
              style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
              <option value="">{chartType === 'pie' ? '— count rows —' : '— select field —'}</option>
              {numericCols.map(h => <option key={h.name} value={h.name}>{h.name}</option>)}
            </select>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {numericCols.length === 0
                ? <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>No numeric columns detected</span>
                : numericCols.map(h => (
                  <button key={h.name} onClick={() => toggleY(h.name)}
                    className="px-2.5 py-1 rounded-lg text-[11px] border transition-all"
                    style={yFields.includes(h.name)
                      ? { background: 'var(--accent)', color: 'white', borderColor: 'var(--accent)' }
                      : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', background: 'var(--bg-base)' }}>
                    {h.name.length > 24 ? h.name.slice(0, 24) + '…' : h.name}
                  </button>
                ))
              }
            </div>
          )}
        </div>

        {/* Aggregation (not for scatter) */}
        {chartType !== 'scatter' && (
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>Aggregation</label>
            <select value={aggregation} onChange={e => setAggregation(e.target.value as any)}
              className="text-xs rounded-lg border px-2 py-1.5 outline-none"
              style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
              <option value="sum">Sum</option>
              <option value="mean">Mean (Average)</option>
              <option value="count">Count</option>
            </select>
          </div>
        )}
      </div>

      <div style={{ borderTop: '1px solid var(--border-subtle)' }} />

      {/* Rendered chart */}
      {!xField ? (
        <div className="flex flex-col items-center justify-center py-10 gap-2" style={{ color: 'var(--text-muted)' }}>
          <BarChart2 size={28} className="opacity-25" />
          <p className="text-xs">Select the X-axis field above to build a chart</p>
        </div>
      ) : !canRender ? (
        <div className="text-center py-10 text-xs" style={{ color: 'var(--text-muted)' }}>
          {chartType !== 'pie' && chartType !== 'scatter' && yFields.length === 0
            ? 'Select at least one Y-axis value field'
            : chartType === 'scatter' && !yFields[0]
              ? 'Select a Y-axis field'
              : rows.length === 0 ? 'Loading row data…' : 'No plottable data found'}
        </div>
      ) : chartType === 'bar' ? (
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={chartData} margin={{ top: 4, right: 10, left: -8, bottom: 52 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
            <XAxis dataKey="name" tick={axisStyle} angle={-35} textAnchor="end" interval={0} tickLine={false} />
            <YAxis tick={axisStyle} tickLine={false} axisLine={false} />
            <Tooltip contentStyle={tooltipStyle} />
            {yFields.length > 1 && <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />}
            {yFields.map((yf, i) => (
              <Bar key={yf} dataKey={yf} fill={CHART_COLORS[i % CHART_COLORS.length]} radius={[3, 3, 0, 0]} maxBarSize={52} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      ) : chartType === 'line' ? (
        <ResponsiveContainer width="100%" height={260}>
          <LineChart data={chartData} margin={{ top: 4, right: 10, left: -8, bottom: 52 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
            <XAxis dataKey="name" tick={axisStyle} angle={-35} textAnchor="end" interval={0} tickLine={false} />
            <YAxis tick={axisStyle} tickLine={false} axisLine={false} />
            <Tooltip contentStyle={tooltipStyle} />
            {yFields.length > 1 && <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />}
            {yFields.map((yf, i) => (
              <Line key={yf} type="monotone" dataKey={yf}
                stroke={CHART_COLORS[i % CHART_COLORS.length]}
                dot={chartData.length <= 20} strokeWidth={2} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      ) : chartType === 'pie' ? (
        <div className="flex gap-6 items-center flex-wrap justify-center py-2">
          <PieChart width={220} height={200}>
            <Pie data={chartData} cx={105} cy={90} innerRadius={45} outerRadius={80}
              dataKey="value" paddingAngle={2}>
              {chartData.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
            </Pie>
            <Tooltip contentStyle={tooltipStyle} />
          </PieChart>
          <div className="space-y-1.5 max-h-48 overflow-auto">
            {chartData.map((d, i) => (
              <div key={i} className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                <div className="w-3 h-3 rounded-sm flex-shrink-0" style={{ background: CHART_COLORS[i % CHART_COLORS.length] }} />
                <span className="truncate max-w-[160px]">{d.name}</span>
                <span className="font-semibold tabular-nums ml-auto pl-3" style={{ color: 'var(--text-primary)' }}>
                  {typeof d.value === 'number' ? d.value.toLocaleString() : d.value}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : chartType === 'scatter' ? (
        <ResponsiveContainer width="100%" height={280}>
          <ScatterChart margin={{ top: 4, right: 10, left: -8, bottom: 24 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
            <XAxis type="number" dataKey="x" name={xField} tick={axisStyle} tickLine={false}
              label={{ value: xField.slice(0, 28), position: 'insideBottom', offset: -12, style: { fontSize: 10, fill: 'var(--text-muted)' } }} />
            <YAxis type="number" dataKey="y" name={yFields[0] ?? 'y'} tick={axisStyle} tickLine={false} axisLine={false}
              label={{ value: (yFields[0] ?? '').slice(0, 28), angle: -90, position: 'insideLeft', style: { fontSize: 10, fill: 'var(--text-muted)' } }} />
            <ZAxis range={[25, 25]} />
            <Tooltip cursor={{ strokeDasharray: '3 3' }} contentStyle={tooltipStyle}
              formatter={(val: any, name: string) => [val, name === 'x' ? xField : (yFields[0] ?? 'y')]} />
            <RScatter data={chartData} fill={CHART_COLORS[0]} fillOpacity={0.65} />
          </ScatterChart>
        </ResponsiveContainer>
      ) : null}

      {canRender && (
        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Based on {rows.length.toLocaleString()} preview rows
          {chartType !== 'scatter' && chartData.length < rows.length
            ? ` · grouped into ${chartData.length} categories`
            : ''}
        </p>
      )}
    </div>
  )
}

// ── Charts tab ────────────────────────────────────────────────────────────────

function ChartsTab({ sheetStats, rows }: { sheetStats: SheetStats; rows: Record<string, any>[] }) {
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
      <ChartBuilder sheetStats={sheetStats} rows={rows} />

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
  const [question, setQuestion]       = useState('')
  const [lastQuestion, setLastQuestion] = useState('')
  const [markdown, setMarkdown]       = useState('')
  const [running, setRunning]         = useState(false)
  const [copied, setCopied]           = useState(false)
  const [elapsedMs, setElapsedMs]     = useState(0)
  const ctrlRef  = useRef<AbortController | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const startRef = useRef(0)

  const run = (q?: string) => {
    if (running) { ctrlRef.current?.abort(); return }
    const asked = q ?? question
    setLastQuestion(asked); setMarkdown(''); setRunning(true); setElapsedMs(0)
    startRef.current = Date.now()
    timerRef.current = setInterval(() => setElapsedMs(Date.now() - startRef.current), 100)
    ctrlRef.current = streamDataAnalysis(
      datasetId, { sheet_name: sheetName, question: asked || undefined },
      token => setMarkdown(m => m + token),
      () => { setRunning(false); if (timerRef.current) clearInterval(timerRef.current) },
      err  => { setRunning(false); if (timerRef.current) clearInterval(timerRef.current); toast.error(err) }
    )
  }

  const copyResponse = () => {
    navigator.clipboard.writeText(markdown)
    setCopied(true); setTimeout(() => setCopied(false), 2000)
  }

  useEffect(() => () => { ctrlRef.current?.abort(); if (timerRef.current) clearInterval(timerRef.current) }, [])
  useEffect(() => { setMarkdown(''); setLastQuestion('') }, [sheetName, datasetId])

  const QUICK_PROMPTS = [
    { label: 'Executive summary',    q: 'Give an executive summary of this data' },
    { label: 'Field office rankings', q: 'Rank all field offices by their key metrics' },
    { label: 'Data quality',         q: 'Assess the data quality — missing values, anomalies, inconsistencies' },
    { label: 'Trends & patterns',    q: 'Identify key trends and patterns in this data' },
    { label: 'Anomalies',            q: 'Highlight any anomalies or outliers that need attention' },
    { label: 'Recommendations',      q: 'What recommendations can you make based on this data?' },
  ]

  const wordCount = markdown.trim().split(/\s+/).filter(Boolean).length

  return (
    <div className="flex flex-col gap-4 max-w-3xl mx-auto w-full">

      {/* ── Input card ───────────────────────────────────────────────────── */}
      <div className="rounded-2xl border p-4 space-y-3"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex gap-2 items-end">
          <textarea
            value={question}
            onChange={e => setQuestion(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !running) { e.preventDefault(); run() } }}
            placeholder="Ask anything about this data, or leave blank for a full executive analysis…"
            disabled={running}
            rows={2}
            className="flex-1 px-3.5 py-2.5 text-sm rounded-xl border outline-none resize-none transition-all"
            style={{
              background: 'var(--bg-base)', borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)', lineHeight: 1.6,
            }}
          />
          <button
            onClick={() => run()}
            className="px-5 py-2.5 rounded-xl text-sm font-semibold text-white flex items-center gap-2 flex-shrink-0 transition-all"
            style={{ background: running ? '#ef4444' : 'var(--accent)', boxShadow: running ? 'none' : '0 2px 8px var(--accent)40' }}>
            {running ? <><X size={14} />Stop</> : <><Brain size={14} />Analyse</>}
          </button>
        </div>
        {/* Quick prompts */}
        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map(({ label, q }) => (
            <button key={label} onClick={() => { setQuestion(q); run(q) }}
              className="px-2.5 py-1 rounded-full text-xs border font-medium transition-all hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-95"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)', background: 'var(--bg-base)' }}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* ── Response card ─────────────────────────────────────────────────── */}
      {(markdown || running) && (
        <div className="rounded-2xl overflow-hidden"
          style={{ border: '1px solid var(--border-subtle)', boxShadow: '0 4px 24px rgba(0,0,0,0.15)' }}>

          {/* Gradient header */}
          <div className="px-5 py-3 flex items-center gap-3"
            style={{ background: 'linear-gradient(135deg, var(--accent) 0%, #7c3aed 100%)' }}>
            <div className="w-7 h-7 rounded-xl flex items-center justify-center flex-shrink-0 bg-white/20">
              <Brain size={15} className="text-white" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold text-white">AI Analysis</p>
              {lastQuestion && (
                <p className="text-[11px] text-white/70 truncate">{lastQuestion}</p>
              )}
            </div>
            {running && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-white/80 tabular-nums">{(elapsedMs / 1000).toFixed(1)}s</span>
                <span className="flex gap-1">
                  {[0, 150, 300].map(d => (
                    <span key={d} className="w-1.5 h-1.5 rounded-full bg-white/80 animate-bounce"
                      style={{ animationDelay: `${d}ms` }} />
                  ))}
                </span>
              </div>
            )}
            {markdown && !running && (
              <div className="flex items-center gap-2 ml-auto">
                <span className="text-[11px] text-white/60 tabular-nums">
                  {wordCount} words · {(elapsedMs / 1000).toFixed(1)}s
                </span>
                <button onClick={copyResponse}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all active:scale-95"
                  style={{ background: copied ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.15)', color: 'white' }}>
                  {copied ? <CheckCircle2 size={11} /> : <Copy size={11} />}
                  {copied ? 'Copied!' : 'Copy'}
                </button>
              </div>
            )}
          </div>

          {/* Thinking state */}
          {running && !markdown && (
            <div className="px-6 py-8 flex flex-col items-center gap-3"
              style={{ background: 'var(--bg-base)' }}>
              <div className="relative w-10 h-10">
                <div className="absolute inset-0 rounded-full animate-ping opacity-25"
                  style={{ background: 'var(--accent)' }} />
                <div className="relative w-10 h-10 rounded-full flex items-center justify-center"
                  style={{ background: 'var(--accent)20' }}>
                  <Brain size={18} style={{ color: 'var(--accent)' }} />
                </div>
              </div>
              <div className="space-y-1 text-center">
                <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>Analysing data…</p>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Reading column statistics, patterns, and sample rows</p>
              </div>
            </div>
          )}

          {/* Markdown body */}
          {markdown && (
            <div className="px-7 py-6" style={{ background: 'var(--bg-base)' }}>
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  h1: ({ children }) => (
                    <h1 className="text-xl font-bold mt-6 mb-3 pb-2 first:mt-0"
                      style={{ color: 'var(--text-primary)', borderBottom: '2px solid var(--border-subtle)' }}>
                      {children}
                    </h1>
                  ),
                  h2: ({ children }) => (
                    <h2 className="text-base font-bold mt-6 mb-2 first:mt-0 flex items-center gap-2"
                      style={{ color: 'var(--text-primary)' }}>
                      <span className="w-1 h-4 rounded-full flex-shrink-0" style={{ background: 'var(--accent)' }} />
                      {children}
                    </h2>
                  ),
                  h3: ({ children }) => (
                    <h3 className="text-sm font-semibold mt-4 mb-2 first:mt-0"
                      style={{ color: 'var(--accent)' }}>
                      {children}
                    </h3>
                  ),
                  p: ({ children }) => (
                    <p className="text-sm leading-7 mb-3 last:mb-0"
                      style={{ color: 'var(--text-secondary)' }}>
                      {children}
                    </p>
                  ),
                  ul: ({ children }) => (
                    <ul className="text-sm mb-4 space-y-1.5 pl-0" style={{ color: 'var(--text-secondary)', listStyle: 'none' }}>
                      {children}
                    </ul>
                  ),
                  ol: ({ children }) => (
                    <ol className="text-sm mb-4 space-y-1.5 pl-5 list-decimal" style={{ color: 'var(--text-secondary)' }}>
                      {children}
                    </ol>
                  ),
                  li: ({ children }) => (
                    <li className="flex items-start gap-2 leading-6">
                      <span className="mt-2 w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: 'var(--accent)' }} />
                      <span>{children}</span>
                    </li>
                  ),
                  strong: ({ children }) => (
                    <strong className="font-semibold" style={{ color: 'var(--text-primary)' }}>{children}</strong>
                  ),
                  em: ({ children }) => (
                    <em className="italic not-italic px-1 py-0.5 rounded text-xs font-medium"
                      style={{ background: 'var(--accent)15', color: 'var(--accent)' }}>
                      {children}
                    </em>
                  ),
                  code: ({ inline, children }: any) => inline
                    ? <code className="px-1.5 py-0.5 rounded text-xs font-mono"
                        style={{ background: 'var(--bg-surface)', color: '#7c6af5', border: '1px solid var(--border-subtle)' }}>
                        {children}
                      </code>
                    : <code>{children}</code>,
                  pre: ({ children }) => (
                    <pre className="text-xs font-mono rounded-xl p-4 mb-4 overflow-auto leading-relaxed"
                      style={{ background: '#0d1117', color: '#e6edf3', border: '1px solid rgba(255,255,255,0.08)' }}>
                      {children}
                    </pre>
                  ),
                  blockquote: ({ children }) => (
                    <blockquote className="pl-4 my-4 rounded-r-xl py-3 text-sm"
                      style={{ borderLeft: '3px solid var(--accent)', background: 'var(--accent)08', color: 'var(--text-secondary)' }}>
                      {children}
                    </blockquote>
                  ),
                  table: ({ children }) => (
                    <div className="overflow-auto mb-4 rounded-xl border" style={{ borderColor: 'var(--border-subtle)' }}>
                      <table className="w-full text-xs border-collapse">{children}</table>
                    </div>
                  ),
                  thead: ({ children }) => (
                    <thead style={{ background: 'var(--accent)15' }}>{children}</thead>
                  ),
                  th: ({ children }) => (
                    <th className="px-4 py-2.5 text-left text-xs font-semibold border-b"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                      {children}
                    </th>
                  ),
                  td: ({ children }) => (
                    <td className="px-4 py-2 text-xs border-b"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                      {children}
                    </td>
                  ),
                  hr: () => (
                    <div className="my-5 flex items-center gap-3">
                      <div className="flex-1 h-px" style={{ background: 'var(--border-subtle)' }} />
                      <div className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--border-subtle)' }} />
                      <div className="flex-1 h-px" style={{ background: 'var(--border-subtle)' }} />
                    </div>
                  ),
                }}
              >
                {markdown}
              </ReactMarkdown>
              {running && (
                <span className="inline-block w-2 h-4 rounded-sm align-middle ml-0.5 animate-pulse"
                  style={{ background: 'var(--accent)' }} />
              )}
            </div>
          )}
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

// ── PDF Export button ─────────────────────────────────────────────────────────

function ExportPDFButton({ datasetId, sheetName, aiMarkdown }: {
  datasetId: number; sheetName: string | null; aiMarkdown?: string
}) {
  const [downloading, setDownloading] = useState(false)

  const download = async () => {
    setDownloading(true)
    try {
      const res = await dataAnalysisApi.report(
        datasetId,
        sheetName ?? undefined,
        aiMarkdown?.slice(0, 4000) || undefined,
      )
      const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }))
      const a = document.createElement('a')
      a.href = url; a.download = `report_${datasetId}.pdf`
      a.click(); URL.revokeObjectURL(url)
      toast.success('Report downloaded')
    } catch (e: any) {
      toast.error(e.response?.data?.detail || 'Report generation failed')
    } finally { setDownloading(false) }
  }

  return (
    <button onClick={download} disabled={downloading}
      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-all disabled:opacity-50 hover:border-[var(--accent)]"
      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', background: 'var(--bg-base)' }}>
      {downloading ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
      Export PDF
    </button>
  )
}


// ── Cross-division Aggregation tab ────────────────────────────────────────────

function AggregateTab({ allDatasets, currentDatasetId }: {
  allDatasets: { id: number; original_filename: string; sheet_count: number }[]
  currentDatasetId: number
}) {
  const [selections, setSelections] = useState<{ datasetId: number; sheetName: string; label: string }[]>([])
  const [question, setQuestion] = useState('')
  const [sql, setSql] = useState('')
  const [result, setResult] = useState<any>(null)
  const [loadingSQL, setLoadingSQL] = useState(false)
  const [running, setRunning] = useState(false)

  // Sheet options for each selected dataset
  const { data: sheetMap = {} } = useQuery(
    ['agg-sheets', selections.map(s => s.datasetId)],
    async () => {
      const map: Record<number, string[]> = {}
      for (const s of selections) {
        if (!map[s.datasetId]) {
          const res = await dataAnalysisApi.get(s.datasetId)
          map[s.datasetId] = res.data.sheets.map((sh: any) => sh.sheet_name)
        }
      }
      return map
    },
    { enabled: selections.length > 0 }
  )

  const addDataset = (id: number) => {
    if (selections.some(s => s.datasetId === id)) return
    const ds = allDatasets.find(d => d.id === id)
    setSelections(prev => [...prev, {
      datasetId: id,
      sheetName: '',
      label: ds?.original_filename ?? String(id),
    }])
  }

  const removeSelection = (idx: number) =>
    setSelections(prev => prev.filter((_, i) => i !== idx))

  const updateSelection = (idx: number, key: string, val: string) =>
    setSelections(prev => prev.map((s, i) => i === idx ? { ...s, [key]: val } : s))

  const canRun = selections.length >= 2 && selections.every(s => s.sheetName)

  const generateSQL = async () => {
    if (!question.trim() || !canRun) return
    setLoadingSQL(true)
    try {
      const res = await dataAnalysisApi.aggregate({
        datasets: selections.map(s => ({ dataset_id: s.datasetId, sheet_name: s.sheetName, label: s.label })),
        question: question.trim(),
      })
      if (res.data.generated_sql) setSql(res.data.generated_sql)
      setResult(res.data)
    } catch (e: any) { toast.error(e.response?.data?.detail || 'Failed') }
    finally { setLoadingSQL(false) }
  }

  const runSQL = async () => {
    if (!sql.trim() || !canRun) return
    setRunning(true)
    try {
      const res = await dataAnalysisApi.aggregate({
        datasets: selections.map(s => ({ dataset_id: s.datasetId, sheet_name: s.sheetName, label: s.label })),
        sql: sql.trim(),
      })
      setResult(res.data)
    } catch (e: any) { toast.error(e.response?.data?.detail || 'Query failed') }
    finally { setRunning(false) }
  }

  return (
    <div className="space-y-4">
      {/* Dataset picker */}
      <div className="rounded-xl border p-4 space-y-3"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
          Select 2 or more files to query together
        </p>
        {selections.map((sel, idx) => (
          <div key={idx} className="flex gap-2 items-center">
            <select value={sel.datasetId}
              onChange={e => updateSelection(idx, 'datasetId', e.target.value)}
              className="flex-1 text-xs rounded-lg border px-2 py-1.5 outline-none"
              style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
              {allDatasets.map(d => (
                <option key={d.id} value={d.id}>{d.original_filename}</option>
              ))}
            </select>
            <select value={sel.sheetName}
              onChange={e => updateSelection(idx, 'sheetName', e.target.value)}
              className="w-36 text-xs rounded-lg border px-2 py-1.5 outline-none"
              style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
              <option value="">Sheet…</option>
              {(sheetMap[sel.datasetId] || []).map((sn: string) => (
                <option key={sn} value={sn}>{sn}</option>
              ))}
            </select>
            <input value={sel.label} onChange={e => updateSelection(idx, 'label', e.target.value)}
              placeholder="Label"
              className="w-32 text-xs rounded-lg border px-2 py-1.5 outline-none"
              style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
            <button onClick={() => removeSelection(idx)} className="p-1 text-red-400">
              <X size={13} />
            </button>
          </div>
        ))}
        <div className="flex gap-2">
          <select defaultValue="" onChange={e => { if (e.target.value) addDataset(Number(e.target.value)) }}
            className="text-xs rounded-lg border px-2 py-1.5 outline-none"
            style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
            <option value="" disabled>Add dataset…</option>
            {allDatasets.map(d => <option key={d.id} value={d.id}>{d.original_filename}</option>)}
          </select>
        </div>
        {!canRun && selections.length > 0 && (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Select a sheet for each dataset to enable querying.
          </p>
        )}
      </div>

      {/* NL question */}
      <div className="flex gap-2">
        <input value={question} onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && !loadingSQL && generateSQL()}
          placeholder='"Total area by division across all files"'
          disabled={!canRun}
          className="flex-1 px-3 py-2 text-xs rounded-lg border outline-none"
          style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
        <button onClick={generateSQL} disabled={loadingSQL || !canRun || !question.trim()}
          className="px-3 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
          style={{ background: 'var(--accent)' }}>
          {loadingSQL ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          Generate SQL
        </button>
      </div>

      {/* SQL editor */}
      <div className="space-y-2">
        <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
          SQL — table is <code className="px-1 py-0.5 rounded text-[11px]" style={{ background: 'var(--bg-surface)' }}>data</code>;
          use <code className="px-1 py-0.5 rounded text-[11px]" style={{ background: 'var(--bg-surface)' }}>_source</code> column to identify divisions
        </p>
        <textarea value={sql} onChange={e => setSql(e.target.value)} rows={4}
          placeholder="SELECT _source, COUNT(*) as rows, SUM(&quot;Area&quot;) as total_area FROM data GROUP BY _source ORDER BY total_area DESC"
          className="w-full px-3 py-2.5 text-xs font-mono rounded-xl border outline-none resize-y"
          style={{ background: '#0d1117', borderColor: 'var(--border-subtle)', color: '#e6edf3' }} />
        <button onClick={runSQL} disabled={running || !canRun || !sql.trim()}
          className="px-4 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
          style={{ background: '#10b981' }}>
          {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
          Run Aggregated Query
        </button>
      </div>

      {/* Results */}
      {result && (
        result.error
          ? <div className="p-3 rounded-xl border border-red-500/30 bg-red-500/5 text-xs text-red-400 font-mono">{result.error}</div>
          : result.rows?.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {result.row_count?.toLocaleString()} rows across {result.source_count} files
                {result.truncated ? ' (showing first 500)' : ''}
              </p>
              <div className="overflow-auto rounded-xl border" style={{ borderColor: 'var(--border-subtle)', maxHeight: 380 }}>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr style={{ background: 'var(--bg-surface)' }}>
                      {result.columns.map((c: string) => (
                        <th key={c} className="px-3 py-2 text-left font-medium border-b whitespace-nowrap"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row: any, i: number) => (
                      <tr key={i} className="border-b hover:bg-white/5" style={{ borderColor: 'var(--border-subtle)' }}>
                        {result.columns.map((c: string) => (
                          <td key={c} className="px-3 py-1.5 max-w-[200px] truncate" style={{ color: 'var(--text-primary)' }}>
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
            </div>
          )
      )}
    </div>
  )
}


// ── Validation tab ────────────────────────────────────────────────────────────

const RULE_TYPE_LABELS: Record<string, string> = {
  not_null: 'Not Null', min_value: 'Min Value', max_value: 'Max Value',
  allowed_values: 'Allowed Values', regex: 'Regex Pattern',
  unique: 'Unique Values', date_range: 'Date Range',
}

function ValidateTab({ datasetId, sheetName, headers }: {
  datasetId: number; sheetName: string; headers: { name: string; dtype: string }[]
}) {
  const queryClient = useQueryClient()
  const [colName, setColName] = useState('')
  const [ruleType, setRuleType] = useState('not_null')
  const [paramStr, setParamStr] = useState('')
  const [report, setReport] = useState<any>(null)
  const [running, setRunning] = useState(false)
  const [adding, setAdding] = useState(false)

  const { data: rulesData, isLoading: loadingRules } = useQuery(
    ['da-rules', datasetId, sheetName],
    () => dataAnalysisApi.listRules(datasetId, sheetName).then(r => r.data),
    { enabled: !!datasetId && !!sheetName }
  )
  const rules = rulesData?.rules ?? []

  const deleteRuleMut = useMutation({
    mutationFn: (id: number) => dataAnalysisApi.deleteRule(id),
    onSuccess: () => { queryClient.invalidateQueries(['da-rules', datasetId, sheetName]); toast.success('Rule deleted') },
  })

  const addRule = async () => {
    if (!colName || !ruleType) return
    setAdding(true)
    let params: Record<string, any> = {}
    try {
      if (ruleType === 'min_value' || ruleType === 'max_value') params = { threshold: Number(paramStr) }
      else if (ruleType === 'allowed_values') params = { values: paramStr.split(',').map(s => s.trim()).filter(Boolean) }
      else if (ruleType === 'regex') params = { pattern: paramStr }
      else if (ruleType === 'date_range') {
        const [start, end] = paramStr.split('|').map(s => s.trim())
        params = { start, end }
      }
      await dataAnalysisApi.createRule(datasetId, sheetName, { column_name: colName, rule_type: ruleType, params })
      queryClient.invalidateQueries(['da-rules', datasetId, sheetName])
      toast.success('Rule added'); setColName(''); setParamStr('')
    } catch (e: any) { toast.error(e.response?.data?.detail || 'Failed') }
    finally { setAdding(false) }
  }

  const runValidation = async () => {
    setRunning(true)
    try {
      const res = await dataAnalysisApi.validate(datasetId, sheetName)
      setReport(res.data)
    } catch (e: any) { toast.error(e.response?.data?.detail || 'Validation failed') }
    finally { setRunning(false) }
  }

  const scoreColor = (s: number) => s >= 95 ? '#10b981' : s >= 80 ? '#f59e0b' : s >= 60 ? '#f97316' : '#ef4444'

  const paramPlaceholder: Record<string, string> = {
    min_value: 'e.g. 0', max_value: 'e.g. 100000',
    allowed_values: 'e.g. Active, Inactive, Pending',
    regex: 'e.g. ^[A-Z]{2}\\d{4}$', date_range: 'e.g. 2020-01-01 | 2025-12-31',
  }

  return (
    <div className="space-y-4">
      {/* Add rule */}
      <div className="rounded-xl border p-4 space-y-3"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>Add Validation Rule</p>
        <div className="flex gap-2 flex-wrap">
          <select value={colName} onChange={e => setColName(e.target.value)}
            className="flex-1 min-w-32 text-xs rounded-lg border px-2 py-1.5 outline-none"
            style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
            <option value="">Column…</option>
            {headers.map(h => <option key={h.name} value={h.name}>{h.name}</option>)}
          </select>
          <select value={ruleType} onChange={e => { setRuleType(e.target.value); setParamStr('') }}
            className="flex-1 min-w-32 text-xs rounded-lg border px-2 py-1.5 outline-none"
            style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
            {Object.entries(RULE_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {['min_value','max_value','allowed_values','regex','date_range'].includes(ruleType) && (
            <input value={paramStr} onChange={e => setParamStr(e.target.value)}
              placeholder={paramPlaceholder[ruleType] || 'Parameter…'}
              className="flex-1 min-w-40 text-xs rounded-lg border px-2 py-1.5 outline-none"
              style={{ background: 'var(--bg-base)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
          )}
          <button onClick={addRule} disabled={adding || !colName}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-white flex items-center gap-1 disabled:opacity-50"
            style={{ background: 'var(--accent)' }}>
            {adding ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} Add
          </button>
        </div>
      </div>

      {/* Rules list */}
      {loadingRules ? (
        <div className="flex justify-center py-4"><Loader2 size={16} className="animate-spin" style={{ color: 'var(--text-muted)' }} /></div>
      ) : rules.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              {rules.length} rule{rules.length !== 1 ? 's' : ''} defined
            </p>
            <button onClick={runValidation} disabled={running}
              className="px-4 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
              style={{ background: '#10b981' }}>
              {running ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              Run Validation
            </button>
          </div>
          <div className="space-y-1.5">
            {rules.map((r: any) => (
              <div key={r.id} className="flex items-center gap-2 p-2.5 rounded-xl border"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                <div className="w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0"
                  style={{ background: 'var(--accent)20', color: 'var(--accent)' }}>
                  <ShieldCheck size={12} />
                </div>
                <div className="flex-1 min-w-0">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>{r.column_name}</span>
                  <span className="text-xs ml-2" style={{ color: 'var(--text-muted)' }}>
                    {RULE_TYPE_LABELS[r.rule_type] || r.rule_type}
                    {r.params?.threshold !== undefined && ` (${r.params.threshold})`}
                    {r.params?.values?.length && ` [${r.params.values.slice(0,3).join(', ')}${r.params.values.length > 3 ? '…' : ''}]`}
                    {r.params?.pattern && ` /${r.params.pattern}/`}
                    {r.params?.start && ` ${r.params.start} → ${r.params.end}`}
                  </span>
                </div>
                <button onClick={() => deleteRuleMut.mutate(r.id)}
                  className="p-1 text-red-400 hover:bg-red-500/10 rounded">
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="text-center py-8" style={{ color: 'var(--text-muted)' }}>
          <ShieldCheck size={28} className="mx-auto mb-2 opacity-20" />
          <p className="text-xs">No rules yet. Add rules above to validate your data.</p>
        </div>
      )}

      {/* Validation report */}
      {report && (
        <div className="space-y-4">
          {/* Quality score */}
          <div className="rounded-xl border p-4 flex items-center gap-4"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
            <div className="relative w-16 h-16 flex-shrink-0">
              <svg viewBox="0 0 40 40" className="w-16 h-16 -rotate-90">
                <circle cx="20" cy="20" r="16" fill="none" stroke="var(--border-subtle)" strokeWidth="5" />
                <circle cx="20" cy="20" r="16" fill="none"
                  stroke={scoreColor(report.quality_score)} strokeWidth="5"
                  strokeDasharray={`${2 * Math.PI * 16 * report.quality_score / 100} ${2 * Math.PI * 16}`}
                  strokeLinecap="round" />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="text-sm font-bold" style={{ color: scoreColor(report.quality_score) }}>
                  {report.quality_score}%
                </span>
              </div>
            </div>
            <div>
              <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Data Quality Score</p>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{report.summary}</p>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {report.total_rows.toLocaleString()} rows validated
              </p>
            </div>
          </div>

          {/* Per-rule results */}
          <div className="space-y-2">
            {report.results.map((r: any, i: number) => (
              <div key={i} className="rounded-xl border p-3"
                style={{ background: 'var(--bg-surface)', borderColor: r.fail_count > 0 ? '#f59e0b40' : 'var(--border-subtle)' }}>
                <div className="flex items-center gap-2 mb-2">
                  {r.fail_count === 0
                    ? <CheckCircle2 size={14} className="text-green-400 flex-shrink-0" />
                    : <AlertCircle size={14} className="text-amber-400 flex-shrink-0" />}
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{r.column_name}</span>
                  <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{r.description}</span>
                  <span className="ml-auto text-xs font-semibold tabular-nums"
                    style={{ color: r.fail_count === 0 ? '#10b981' : '#f59e0b' }}>
                    {r.pass_pct}% pass
                  </span>
                </div>
                {/* Fill bar */}
                <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--border-subtle)' }}>
                  <div className="h-full rounded-full transition-all"
                    style={{ width: `${r.pass_pct}%`, background: r.fail_count === 0 ? '#10b981' : '#f59e0b' }} />
                </div>
                {r.fail_count > 0 && (
                  <div className="mt-2">
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {r.fail_count.toLocaleString()} violations · rows: {r.fail_rows.slice(0,5).join(', ')}{r.fail_rows.length > 5 ? '…' : ''}
                    </p>
                    {r.sample_values.length > 0 && (
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        Sample bad values: {r.sample_values.slice(0,5).map((v: string) => `"${v}"`).join(', ')}
                      </p>
                    )}
                  </div>
                )}
                {r.error && <p className="text-[11px] text-red-400 mt-1">{r.error}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}


// ── Tab definitions ───────────────────────────────────────────────────────────

type Tab = 'data' | 'stats' | 'charts' | 'query' | 'code' | 'validate' | 'aggregate' | 'ai'

const TABS: { key: Tab; icon: any; label: string }[] = [
  { key: 'data',      icon: Table,         label: 'Data'      },
  { key: 'stats',     icon: BarChart2,     label: 'Stats'     },
  { key: 'charts',    icon: LineChartIcon, label: 'Charts'    },
  { key: 'query',     icon: Database,      label: 'SQL Query' },
  { key: 'code',      icon: Terminal,      label: 'Code'      },
  { key: 'validate',  icon: ShieldCheck,   label: 'Validate'  },
  { key: 'aggregate', icon: GitMerge,      label: 'Aggregate' },
  { key: 'ai',        icon: Brain,         label: 'AI'        },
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
    { enabled: !!activeDatasetId && !!activeSheet && (activeTab === 'data' || activeTab === 'charts') }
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
              {/* Export PDF */}
              <ExportPDFButton datasetId={activeDatasetId} sheetName={activeSheet} />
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
                  ? <ChartsTab sheetStats={sheetStats} rows={sheetData?.rows ?? []} />
                  : <div className="flex justify-center py-16"><Loader2 size={22} className="animate-spin" style={{ color: 'var(--text-muted)' }} /></div>

              ) : activeTab === 'query' ? (
                <QueryTab datasetId={activeDatasetId} sheetName={activeSheet}
                  headers={currentSheetMeta?.headers ?? []} />

              ) : activeTab === 'code' ? (
                <CodeTab datasetId={activeDatasetId} sheetName={activeSheet}
                  headers={currentSheetMeta?.headers ?? []} />

              ) : activeTab === 'validate' ? (
                <ValidateTab datasetId={activeDatasetId} sheetName={activeSheet}
                  headers={currentSheetMeta?.headers ?? []} />

              ) : activeTab === 'aggregate' ? (
                <AggregateTab
                  allDatasets={datasets as any[]}
                  currentDatasetId={activeDatasetId} />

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
