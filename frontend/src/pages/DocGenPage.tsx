import { useState, useRef, useEffect, useCallback } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  FileText, Presentation, Table2,
  Wand2, Trash2, Loader2,
  Sparkles, ChevronRight, CheckCircle2, AlertCircle,
  FileDown, Download, History, X, FileUp, Paperclip,
  Copy, Eye, EyeOff, Star, RefreshCw,
  ChevronDown, Globe, MessageSquare, AlignLeft, Files, List, Cpu,
} from 'lucide-react'
import {
  docGenApi, documentsApi, letterAssistApi, chatApi,
  streamDocGen, streamRegenerateSection,
} from '../services/api'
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
}

interface HistoryItem {
  id: number
  title: string | null
  prompt: string
  format: string
  filename: string | null
  is_pinned: boolean
  created_at: string
}

interface DocForContext {
  id: number
  filename: string
  title: string | null
}

interface DocSection {
  heading: string
  content: string // full block including the ## line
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
  },
  {
    key: 'pptx',
    label: 'PowerPoint',
    icon: Presentation,
    description: 'Presentations, slide decks, pitches',
    color: '#D97706',
    bg: 'rgba(217,119,6,0.08)',
    border: 'rgba(217,119,6,0.25)',
  },
  {
    key: 'xlsx',
    label: 'Excel Spreadsheet',
    icon: Table2,
    description: 'Data tables, budgets, trackers',
    color: '#059669',
    bg: 'rgba(5,150,105,0.08)',
    border: 'rgba(5,150,105,0.25)',
  },
  {
    key: 'pdf',
    label: 'PDF Document',
    icon: FileDown,
    description: 'Polished reports, forms, guides',
    color: '#DC2626',
    bg: 'rgba(220,38,38,0.08)',
    border: 'rgba(220,38,38,0.25)',
  },
]

const FORMAT_MAP = Object.fromEntries(FORMATS.map(f => [f.key, f]))

// ── Tone definitions ──────────────────────────────────────────────────────────

const TONES = [
  { key: 'formal',       label: 'Formal',       desc: 'Highly formal, official register' },
  { key: 'professional', label: 'Professional',  desc: 'Clear, polished business language' },
  { key: 'simple',       label: 'Simple',        desc: 'Plain, easy-to-understand language' },
  { key: 'persuasive',   label: 'Persuasive',    desc: 'Compelling, action-oriented language' },
  { key: 'academic',     label: 'Academic',      desc: 'Scholarly, citation-ready style' },
]

// ── Length definitions ────────────────────────────────────────────────────────

const LENGTHS = [
  { key: 'short',  label: 'Short',  desc: '400–600 words' },
  { key: 'medium', label: 'Medium', desc: '900–1 200 words' },
  { key: 'long',   label: 'Long',   desc: '2 000–3 000 words' },
]

// ── Language list ─────────────────────────────────────────────────────────────

const LANGUAGES = [
  'English', 'Arabic', 'French', 'Spanish', 'German', 'Hindi',
  'Tamil', 'Mandarin Chinese', 'Japanese', 'Korean', 'Portuguese',
  'Russian', 'Italian', 'Dutch', 'Turkish', 'Polish',
]

// ── Expanded prompt templates per format ──────────────────────────────────────

interface Template { label: string; prompt: string }
interface TemplateCategory { category: string; items: Template[] }

const TEMPLATES_BY_FORMAT: Record<string, TemplateCategory[]> = {
  docx: [
    {
      category: 'Business Writing',
      items: [
        { label: 'Project Proposal',   prompt: 'Write a detailed project proposal for implementing a new digital HR management system, including objectives, scope, timeline, and budget estimate.' },
        { label: 'Business Case',      prompt: 'Draft a compelling business case for migrating our infrastructure to the cloud, covering ROI, risks, and recommended vendor options.' },
        { label: 'Executive Summary',  prompt: 'Create an executive summary of our Q3 financial performance and strategic highlights for board presentation.' },
        { label: 'Meeting Minutes',    prompt: 'Generate a professional meeting minutes template for a strategic planning meeting, including attendees, agenda items, decisions, and action items.' },
      ],
    },
    {
      category: 'Policy & HR',
      items: [
        { label: 'Remote Work Policy', prompt: 'Draft a comprehensive remote work policy covering eligibility, expectations, equipment, security, and communication standards.' },
        { label: 'Onboarding Guide',   prompt: 'Write a detailed employee onboarding guide for new hires, covering first week schedule, tools setup, key contacts, and company culture.' },
        { label: 'Performance Review', prompt: 'Create a performance review process document that outlines assessment criteria, rating scales, and the review cycle for managers and employees.' },
        { label: 'Code of Conduct',    prompt: 'Write a professional code of conduct document covering ethics, confidentiality, conflict of interest, and workplace behaviour expectations.' },
      ],
    },
    {
      category: 'Technical & Reports',
      items: [
        { label: 'Technical Spec',        prompt: 'Write a technical specification document for a REST API integration between our CRM and ERP system, including endpoints, data models, and error handling.' },
        { label: 'Architecture Document', prompt: 'Create a software architecture design document for a microservices-based e-commerce platform, including system components, data flow, and deployment strategy.' },
        { label: 'Security Assessment',   prompt: 'Generate a cybersecurity risk assessment report covering identified vulnerabilities, threat landscape, risk ratings, and recommended mitigations.' },
        { label: 'Audit Report',          prompt: 'Write a comprehensive internal IT audit report covering infrastructure controls, access management, patch status, and compliance gaps.' },
      ],
    },
    {
      category: 'Strategy',
      items: [
        { label: '3-Year Growth Plan',   prompt: 'Prepare a 3-year strategic growth plan including market expansion goals, revenue targets, key initiatives, and success metrics.' },
        { label: 'Market Entry Strategy', prompt: 'Write a market entry strategy document for expanding into Southeast Asia, including market analysis, regulatory considerations, and go-to-market approach.' },
        { label: 'Digital Roadmap',      prompt: 'Draft a digital transformation roadmap that outlines technology modernisation initiatives, milestones, and organisational change management steps.' },
      ],
    },
  ],
  pptx: [
    {
      category: 'Business Strategy',
      items: [
        { label: 'Digital Transformation', prompt: 'Prepare a 12-slide digital transformation strategy presentation for the board, covering current state, vision, key initiatives, investment, and expected outcomes.' },
        { label: 'Investor Pitch',          prompt: 'Create an investor pitch deck for a Series A funding round for a SaaS startup, covering problem, solution, market size, traction, team, and ask.' },
        { label: '5-Year Vision',           prompt: 'Build a 5-year strategic vision presentation that outlines long-term business goals, growth pillars, and required capabilities.' },
        { label: 'M&A Overview',            prompt: 'Prepare a 10-slide acquisition overview deck for a target company, covering strategic rationale, synergies, integration plan, and financial projections.' },
      ],
    },
    {
      category: 'Reviews & Updates',
      items: [
        { label: 'Quarterly Review',    prompt: 'Create a Q4 quarterly business review deck covering financial performance, OKR progress, key wins, challenges, and outlook for next quarter.' },
        { label: 'Project Status',      prompt: 'Prepare a monthly project status update presentation with RAG indicators, milestone progress, risks, and upcoming deliverables.' },
        { label: 'Annual All-Hands',    prompt: 'Build an annual company all-hands presentation covering year in review, key achievements, lessons learned, and strategic priorities for the coming year.' },
      ],
    },
    {
      category: 'Product & Marketing',
      items: [
        { label: 'Product Launch',     prompt: 'Design a product launch presentation for a new SaaS analytics platform, covering product overview, key features, target market, pricing, and go-to-market plan.' },
        { label: 'Competitive Analysis', prompt: 'Create a competitive analysis presentation comparing our product against 3 major competitors across features, pricing, market position, and differentiation.' },
        { label: 'Campaign Overview',  prompt: 'Prepare a marketing campaign overview deck for a B2B demand generation campaign, covering objectives, channels, messaging, budget, and success metrics.' },
      ],
    },
    {
      category: 'Training & Enablement',
      items: [
        { label: 'Security Awareness', prompt: 'Build a cybersecurity awareness training presentation for employees, covering phishing, password hygiene, social engineering, and incident reporting.' },
        { label: 'New Employee Intro', prompt: 'Create an employee onboarding presentation covering company history, values, organisational structure, key processes, and tools used.' },
        { label: 'Sales Enablement',   prompt: 'Prepare a sales enablement deck to train the sales team on a new product line, including value propositions, objection handling, and demo flow.' },
      ],
    },
  ],
  xlsx: [
    {
      category: 'Finance',
      items: [
        { label: 'Monthly Budget',      prompt: 'Create a monthly budget spreadsheet with department expense categories, YTD tracking, variance analysis, and summary dashboard.' },
        { label: 'Annual P&L Forecast', prompt: 'Build a 3-scenario annual P&L forecast model with revenue assumptions, cost structure, gross margin, and EBITDA calculation.' },
        { label: 'Cash Flow Projection', prompt: 'Design a 12-month cash flow projection template with operating, investing, and financing activities and a rolling net cash position.' },
        { label: 'Cost Benefit Analysis', prompt: 'Create a cost-benefit analysis spreadsheet to evaluate a technology investment, including NPV, IRR, and payback period calculations.' },
      ],
    },
    {
      category: 'Project Management',
      items: [
        { label: 'Project Timeline',    prompt: 'Build a project timeline tracker with milestones, dependencies, owner assignment, status tracking, and a Gantt chart summary.' },
        { label: 'Resource Allocation', prompt: 'Create a resource allocation matrix for a 6-month project showing team capacity, task assignments, utilisation percentages, and availability.' },
        { label: 'Risk Register',       prompt: 'Design a project risk register with probability/impact scoring, risk ratings, mitigation strategies, and a risk heat map summary.' },
        { label: 'Sprint Tracker',      prompt: 'Build an agile sprint tracker with story points, velocity history, burn-down data, and team capacity per sprint.' },
      ],
    },
    {
      category: 'HR & Performance',
      items: [
        { label: 'Performance Scorecard', prompt: 'Create an employee performance scorecard with KPIs, rating scales, quarterly review sections, and an overall performance summary.' },
        { label: 'Recruitment Tracker',   prompt: 'Build a recruitment pipeline tracker showing job openings, candidate stages, interview feedback, offer status, and time-to-hire metrics.' },
        { label: 'Training Plan Matrix',  prompt: 'Design a learning and development plan matrix for 20 employees, showing required training, completion status, due dates, and certification tracking.' },
      ],
    },
    {
      category: 'Operations',
      items: [
        { label: 'Inventory Tracker',  prompt: 'Create an inventory management spreadsheet with stock levels, reorder points, supplier details, lead times, and automatic low-stock alerts.' },
        { label: 'Vendor Comparison',  prompt: 'Build a vendor comparison matrix for evaluating 5 suppliers across price, quality, lead time, SLA, and overall weighted score.' },
        { label: 'KPI Dashboard',      prompt: 'Design a KPI dashboard template with monthly targets, actuals, trend indicators, and variance commentary for 10 key business metrics.' },
      ],
    },
  ],
  pdf: [
    {
      category: 'Guides & Manuals',
      items: [
        { label: 'GDPR Compliance Guide', prompt: 'Generate a comprehensive GDPR compliance guide covering data subject rights, lawful basis for processing, breach notification, DPO responsibilities, and implementation checklist.' },
        { label: 'User Manual',           prompt: 'Create a user manual for an internal procurement management tool, covering installation, key features, step-by-step workflows, and troubleshooting.' },
        { label: 'Developer Onboarding',  prompt: 'Write a developer onboarding guide covering codebase structure, local setup, CI/CD pipeline, coding standards, and PR review process.' },
        { label: 'IT Operations Runbook', prompt: 'Generate an IT operations runbook for a production environment, covering monitoring, incident response procedures, escalation paths, and rollback steps.' },
      ],
    },
    {
      category: 'Reports & Research',
      items: [
        { label: 'Annual Impact Report',   prompt: 'Write an annual CSR impact report covering environmental initiatives, community programmes, employee volunteering, and measurable outcomes.' },
        { label: 'Market Research Report', prompt: 'Generate a market research report on enterprise AI adoption trends, covering key drivers, barriers, leading vendors, and 3-year outlook.' },
        { label: 'Financial Annual Report', prompt: 'Create a financial performance annual report summarising revenue, profitability, cash flow, key ratios, and future strategic priorities.' },
        { label: 'Industry Benchmarking',  prompt: 'Write an industry benchmarking report comparing our operational metrics against sector averages across 5 key performance dimensions.' },
      ],
    },
    {
      category: 'Forms & Assessments',
      items: [
        { label: 'Vendor Due Diligence',  prompt: 'Design a vendor due diligence questionnaire covering company information, financial stability, security practices, compliance certifications, and references.' },
        { label: 'Security Audit Checklist', prompt: 'Create a comprehensive IT security audit checklist covering access controls, patch management, encryption, backup procedures, and incident response.' },
        { label: 'Employee Survey',       prompt: 'Build an employee engagement and satisfaction survey form covering work environment, management, career development, and organisational culture.' },
      ],
    },
    {
      category: 'Policies',
      items: [
        { label: 'Data Retention Policy',  prompt: 'Write a data retention and deletion policy specifying retention periods for different data categories, archival procedures, and secure disposal methods.' },
        { label: 'Acceptable Use Policy',  prompt: 'Create an acceptable use policy for company IT resources covering permitted and prohibited activities, monitoring, and disciplinary consequences.' },
        { label: 'Whistleblower Policy',   prompt: 'Draft a whistleblower policy document covering reporting channels, confidentiality protections, non-retaliation guarantees, and investigation procedures.' },
      ],
    },
  ],
}

// ── PPTX template definitions ─────────────────────────────────────────────────

interface PptxTemplate { key: string; name: string; bg: string; accent: string; text: string }

const PPTX_TEMPLATES: PptxTemplate[] = [
  { key: 'dark_purple',    name: 'Executive Dark',  bg: '#0D0F1A', accent: '#7C6AF5', text: '#E8E9F0' },
  { key: 'corporate_blue', name: 'Corporate Blue',  bg: '#0D1F3C', accent: '#2563EB', text: '#E2E8F0' },
  { key: 'clean_light',    name: 'Clean Light',     bg: '#F4F5F7', accent: '#7C6AF5', text: '#1A1A2E' },
  { key: 'ocean_teal',     name: 'Ocean Teal',      bg: '#0F2537', accent: '#0EA5E9', text: '#E0F2FE' },
  { key: 'forest_green',   name: 'Forest Green',    bg: '#0F2A0F', accent: '#22C55E', text: '#F0FDF4' },
  { key: 'crimson_pro',    name: 'Crimson Pro',     bg: '#1F0F0F', accent: '#EF4444', text: '#FEF2F2' },
]

// ── Helpers ───────────────────────────────────────────────────────────────────

function triggerDownload(b64: string, mime: string, filename: string) {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
  const blob  = new Blob([bytes], { type: mime })
  const url   = URL.createObjectURL(blob)
  const a     = document.createElement('a')
  a.href = url; a.download = filename; a.click()
  URL.revokeObjectURL(url)
}

function parseSections(text: string): DocSection[] {
  const lines = text.split('\n')
  const sections: DocSection[] = []
  let current: string[] | null = null

  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (current !== null) sections.push({ heading: extractHeading(current), content: current.join('\n') })
      current = [line]
    } else {
      if (current !== null) current.push(line)
    }
  }
  if (current !== null && current.length > 0) {
    sections.push({ heading: extractHeading(current), content: current.join('\n') })
  }
  return sections
}

function extractHeading(lines: string[]): string {
  const first = lines[0] || ''
  return first.startsWith('## ') ? first.slice(3).trim() : first.trim()
}

function replaceSectionInText(fullText: string, sectionTitle: string, newContent: string): string {
  const heading = `## ${sectionTitle}`
  const startIdx = fullText.indexOf(heading)
  if (startIdx === -1) return fullText
  const afterStart = startIdx + heading.length
  const nextHeading = fullText.indexOf('\n## ', afterStart)
  const endIdx = nextHeading === -1 ? fullText.length : nextHeading
  return fullText.slice(0, startIdx) + newContent + fullText.slice(endIdx)
}

// ── Sub-components ────────────────────────────────────────────────────────────

function FormatSelector({ selected, onSelect }: { selected: string; onSelect: (k: string) => void }) {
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
            style={{ borderColor: active ? fmt.color : 'var(--border-subtle)', background: active ? fmt.bg : 'var(--bg-surface)' }}
          >
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center"
              style={{ background: active ? fmt.bg : 'var(--bg-base)', border: `1px solid ${active ? fmt.border : 'var(--border-subtle)'}` }}
            >
              <Icon size={20} style={{ color: fmt.color }} />
            </div>
            <div>
              <p className="text-sm font-semibold" style={{ color: active ? fmt.color : 'var(--text-primary)' }}>{fmt.label}</p>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{fmt.description}</p>
            </div>
          </button>
        )
      })}
    </div>
  )
}

function ToneSelector({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {TONES.map(t => (
        <button
          key={t.key}
          onClick={() => onChange(value === t.key ? '' : t.key)}
          title={t.desc}
          className="px-3 py-1.5 rounded-lg text-xs font-medium border transition-all"
          style={{
            borderColor: value === t.key ? '#7C6AF5' : 'var(--border-subtle)',
            background: value === t.key ? 'rgba(124,106,245,0.12)' : 'var(--bg-surface)',
            color: value === t.key ? '#7C6AF5' : 'var(--text-secondary)',
          }}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}

function LengthSelector({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex gap-2">
      {LENGTHS.map(l => (
        <button
          key={l.key}
          onClick={() => onChange(l.key)}
          title={l.desc}
          className="flex-1 py-1.5 rounded-lg text-xs font-medium border transition-all"
          style={{
            borderColor: value === l.key ? '#7C6AF5' : 'var(--border-subtle)',
            background: value === l.key ? 'rgba(124,106,245,0.12)' : 'var(--bg-surface)',
            color: value === l.key ? '#7C6AF5' : 'var(--text-secondary)',
          }}
        >
          {l.label}
          <span className="block text-xs font-normal opacity-60">{l.desc}</span>
        </button>
      ))}
    </div>
  )
}

function LanguageSelector({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="relative">
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className="w-full appearance-none rounded-lg px-3 py-2 text-sm pr-8 border"
        style={{
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        {LANGUAGES.map(lang => (
          <option key={lang} value={lang}>{lang}</option>
        ))}
      </select>
      <ChevronDown size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
        style={{ color: 'var(--text-muted)' }} />
    </div>
  )
}

function MultiDocSelector({
  docs, selected, onChange,
}: { docs: DocForContext[]; selected: number[]; onChange: (ids: number[]) => void }) {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const filtered = docs.filter(d =>
    (d.title || d.filename).toLowerCase().includes(filter.toLowerCase())
  )

  const toggle = (id: number) => {
    onChange(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id])
  }

  return (
    <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
      <button
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-2 w-full px-4 py-2.5 text-sm text-left"
        style={{ background: 'var(--bg-surface)' }}
      >
        <Files size={14} style={{ color: '#7C6AF5', flexShrink: 0 }} />
        <span style={{ color: 'var(--text-secondary)' }}>
          {selected.length === 0
            ? 'Select documents for RAG context (optional)'
            : `${selected.length} document${selected.length > 1 ? 's' : ''} selected`}
        </span>
        {selected.length > 0 && (
          <span className="ml-1 text-xs px-1.5 py-0.5 rounded-full"
            style={{ background: 'rgba(124,106,245,0.15)', color: '#7C6AF5' }}>
            {selected.length}
          </span>
        )}
        <ChevronDown
          size={14}
          className={clsx('ml-auto transition-transform', open && 'rotate-180')}
          style={{ color: 'var(--text-muted)' }}
        />
      </button>
      {open && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', background: 'var(--bg-base)' }}>
          <div className="px-3 py-2">
            <input
              value={filter}
              onChange={e => setFilter(e.target.value)}
              placeholder="Filter documents…"
              className="w-full px-3 py-1.5 text-xs rounded-lg border bg-transparent"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            />
          </div>
          <div className="max-h-48 overflow-y-auto">
            {docs.length === 0 ? (
              <p className="text-xs px-4 py-3" style={{ color: 'var(--text-muted)' }}>No documents available</p>
            ) : filtered.length === 0 ? (
              <p className="text-xs px-4 py-3" style={{ color: 'var(--text-muted)' }}>No matches</p>
            ) : filtered.map(doc => (
              <label
                key={doc.id}
                className="flex items-center gap-3 px-4 py-2 cursor-pointer hover:bg-white/5"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(doc.id)}
                  onChange={() => toggle(doc.id)}
                  className="accent-purple-500"
                />
                <span className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                  {doc.title || doc.filename}
                </span>
              </label>
            ))}
          </div>
          {selected.length > 0 && (
            <div className="px-4 py-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                onClick={() => onChange([])}
                className="text-xs"
                style={{ color: 'var(--text-muted)' }}
              >
                Clear all
              </button>
            </div>
          )}
        </div>
      )}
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
              done ? 'bg-green-500 text-white' :
              current ? 'border-2 border-blue-500 text-blue-500 bg-transparent' :
                        'border border-gray-400 text-gray-400'
            )}>
              {done ? <CheckCircle2 size={14} /> : idx + 1}
            </div>
            <span className={clsx('text-xs', current ? 'text-blue-400 font-medium' : done ? 'text-green-400' : 'text-gray-500')}>
              {step.label}
            </span>
            {idx < steps.length - 1 && <ChevronRight size={12} className="text-gray-500 flex-shrink-0" />}
          </div>
        )
      })}
    </div>
  )
}

// ── Sectioned preview with per-section regeneration ───────────────────────────

interface RegenState {
  sectionTitle: string
  instruction: string
  loading: boolean
  streamingContent: string
}

function SectionedPreview({
  text,
  onTextChange,
  prompt,
  format,
  tone,
  language,
  isStreaming,
}: {
  text: string
  onTextChange: (t: string) => void
  prompt: string
  format: string
  tone: string
  language: string
  isStreaming: boolean
}) {
  const sections = parseSections(text)
  const abortRef = useRef<AbortController | null>(null)
  const [regen, setRegen] = useState<RegenState | null>(null)

  const startRegen = (section: DocSection) => {
    if (regen?.loading) return
    setRegen({
      sectionTitle: section.heading,
      instruction: '',
      loading: false,
      streamingContent: '',
    })
  }

  const runRegen = useCallback(() => {
    if (!regen) return
    const { sectionTitle, instruction } = regen

    const targetSection = sections.find(s => s.heading === sectionTitle)
    if (!targetSection) return

    setRegen(r => r ? { ...r, loading: true, streamingContent: '' } : r)

    let accumulated = ''
    abortRef.current = streamRegenerateSection(
      {
        section_title: sectionTitle,
        section_content: targetSection.content,
        full_prompt: prompt,
        format,
        instruction,
        tone: tone || undefined,
        language,
      },
      (token) => {
        accumulated += token
        setRegen(r => r ? { ...r, streamingContent: accumulated } : r)
      },
      () => {
        onTextChange(replaceSectionInText(text, sectionTitle, `## ${sectionTitle}\n\n${accumulated}`))
        setRegen(null)
      },
      (err) => {
        toast.error('Section regen failed: ' + err)
        setRegen(r => r ? { ...r, loading: false } : r)
      }
    )
  }, [regen, sections, prompt, format, tone, language, text, onTextChange])

  if (sections.length === 0) {
    return (
      <div className="rounded-xl p-5 text-sm" style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-secondary)' }}>
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
        {isStreaming && (
          <span className="inline-block w-2 h-4 ml-0.5 align-middle animate-pulse" style={{ background: 'var(--text-muted)' }} />
        )}
      </div>
    )
  }

  return (
    <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border-subtle)' }}>
      {sections.map((section, idx) => {
        const isRegening = regen?.sectionTitle === section.heading
        return (
          <div
            key={idx}
            className="group relative border-b last:border-b-0 p-5"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}
          >
            {/* Regen trigger button */}
            {!isStreaming && !regen && (
              <button
                onClick={() => startRegen(section)}
                className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-all"
                style={{ background: 'var(--bg-base)', border: '1px solid var(--border-subtle)', color: 'var(--text-muted)' }}
                title="Regenerate this section"
              >
                <RefreshCw size={10} /> Regenerate
              </button>
            )}

            {/* Section content */}
            <div className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              {isRegening && regen.loading && regen.streamingContent ? (
                <div>
                  <h2 className="text-base font-semibold mb-2" style={{ color: 'var(--text-primary)' }}>
                    {section.heading}
                  </h2>
                  <div className="whitespace-pre-wrap text-sm" style={{ color: 'var(--text-secondary)' }}>
                    {regen.streamingContent}
                    <span className="inline-block w-2 h-4 ml-0.5 align-middle animate-pulse" style={{ background: 'var(--text-muted)' }} />
                  </div>
                </div>
              ) : (
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{section.content}</ReactMarkdown>
              )}
            </div>

            {/* Regen form */}
            {isRegening && !regen.loading && (
              <div className="mt-3 p-3 rounded-lg" style={{ background: 'var(--bg-base)', border: '1px solid var(--border-subtle)' }}>
                <p className="text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                  Regenerate "{section.heading}"
                </p>
                <input
                  value={regen.instruction}
                  onChange={e => setRegen(r => r ? { ...r, instruction: e.target.value } : r)}
                  onKeyDown={e => { if (e.key === 'Enter') runRegen() }}
                  placeholder="Optional instruction (e.g. make it more concise)…"
                  autoFocus
                  className="w-full px-3 py-2 text-xs rounded-lg border bg-transparent mb-2"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                />
                <div className="flex items-center gap-2">
                  <button
                    onClick={runRegen}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white"
                    style={{ background: 'linear-gradient(135deg, #7C6AF5, #9b59f5)' }}
                  >
                    <RefreshCw size={11} /> Regenerate
                  </button>
                  <button
                    onClick={() => setRegen(null)}
                    className="text-xs px-2 py-1 rounded-lg"
                    style={{ color: 'var(--text-muted)', background: 'var(--bg-surface)' }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      })}
      {isStreaming && (
        <div className="px-5 py-3" style={{ borderTop: '1px solid var(--border-subtle)', background: 'var(--bg-surface)' }}>
          <span className="inline-block w-2 h-4 align-middle animate-pulse" style={{ background: 'var(--text-muted)' }} />
        </div>
      )}
    </div>
  )
}

// ── History sidebar ───────────────────────────────────────────────────────────

function HistorySidebar({
  items, onDownload, onDelete, onPin, loading,
}: {
  items: HistoryItem[]
  onDownload: (id: number) => void
  onDelete: (id: number) => void
  onPin: (id: number) => void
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

  const pinned   = items.filter(i => i.is_pinned)
  const unpinned = items.filter(i => !i.is_pinned)

  const renderItem = (item: HistoryItem) => {
    const fmt  = FORMAT_MAP[item.format]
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
            {item.prompt.slice(0, 55)}{item.prompt.length > 55 ? '…' : ''}
          </p>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            {new Date(item.created_at).toLocaleDateString()}
          </p>
        </div>
        <div className="flex-shrink-0 flex flex-col gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <button
            onClick={() => onPin(item.id)}
            className="p-1 rounded hover:bg-yellow-500/10"
            title={item.is_pinned ? 'Unpin' : 'Pin'}
          >
            <Star size={12} style={{ color: item.is_pinned ? '#F59E0B' : 'var(--text-muted)', fill: item.is_pinned ? '#F59E0B' : 'none' }} />
          </button>
          <button onClick={() => onDownload(item.id)} className="p-1 rounded hover:bg-blue-500/10" title="Re-download">
            <Download size={12} style={{ color: 'var(--text-muted)' }} />
          </button>
          <button onClick={() => onDelete(item.id)} className="p-1 rounded hover:bg-red-500/10" title="Delete">
            <Trash2 size={12} className="text-red-400" />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-1 p-2">
      {pinned.length > 0 && (
        <>
          <p className="text-xs px-1 py-1 font-semibold" style={{ color: '#F59E0B' }}>
            <Star size={10} className="inline mr-1" style={{ fill: '#F59E0B' }} />Pinned
          </p>
          {pinned.map(renderItem)}
          {unpinned.length > 0 && (
            <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
          )}
        </>
      )}
      {unpinned.map(renderItem)}
    </div>
  )
}

// ── Template starter panel ────────────────────────────────────────────────────

function TemplateStarter({
  format, onSelect,
}: { format: string; onSelect: (prompt: string) => void }) {
  const [openCategory, setOpenCategory] = useState<string | null>(null)
  const categories = TEMPLATES_BY_FORMAT[format] || []

  return (
    <div className="space-y-2">
      {categories.map(cat => (
        <div key={cat.category} className="rounded-xl overflow-hidden"
          style={{ border: '1px solid var(--border-subtle)' }}>
          <button
            onClick={() => setOpenCategory(openCategory === cat.category ? null : cat.category)}
            className="flex items-center gap-2 w-full px-4 py-2.5 text-left"
            style={{ background: 'var(--bg-surface)' }}
          >
            <Sparkles size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            <span className="text-xs font-medium flex-1" style={{ color: 'var(--text-secondary)' }}>{cat.category}</span>
            <ChevronDown
              size={13}
              className={clsx('transition-transform', openCategory === cat.category && 'rotate-180')}
              style={{ color: 'var(--text-muted)' }}
            />
          </button>
          {openCategory === cat.category && (
            <div style={{ borderTop: '1px solid var(--border-subtle)', background: 'var(--bg-base)' }}>
              {cat.items.map((tpl, i) => (
                <button
                  key={i}
                  onClick={() => onSelect(tpl.prompt)}
                  className="flex items-start gap-3 w-full px-4 py-2.5 text-left hover:bg-white/5 transition-colors"
                >
                  <ChevronRight size={12} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <div>
                    <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{tpl.label}</p>
                    <p className="text-xs mt-0.5 line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                      {tpl.prompt.slice(0, 100)}{tpl.prompt.length > 100 ? '…' : ''}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

// ── Attachment file ───────────────────────────────────────────────────────────

interface AttachmentFile { name: string; text: string; truncated: boolean }

// ── Main page ─────────────────────────────────────────────────────────────────

export default function DocGenPage() {
  // Core
  const [selectedFormat,   setSelectedFormat]   = useState('docx')
  const [prompt,           setPrompt]           = useState('')
  const [genState,         setGenState]         = useState<GenState>('idle')
  const [streamedText,     setStreamedText]     = useState('')
  const [detectedFormat,   setDetectedFormat]   = useState('')
  const [detectedTitle,    setDetectedTitle]    = useState('')
  const [lastFile,         setLastFile]         = useState<{ filename: string; mime: string; data: string } | null>(null)
  const [errorMsg,         setErrorMsg]         = useState('')
  const [responseMs,       setResponseMs]       = useState(0)
  // Tone / Language / Length
  const [tone,             setTone]             = useState('')
  const [language,         setLanguage]         = useState('English')
  const [length,           setLength]           = useState('medium')
  // Multi-doc context
  const [docsForContext,   setDocsForContext]   = useState<DocForContext[]>([])
  const [selectedDocIds,   setSelectedDocIds]   = useState<number[]>([])
  // Outline mode
  const [outlineMode,      setOutlineMode]      = useState(false)
  const [outline,          setOutline]          = useState('')
  const [outlineLoading,   setOutlineLoading]   = useState(false)
  const [outlineGenerated, setOutlineGenerated] = useState(false)
  // Preview
  const [showPreview,      setShowPreview]      = useState(false)
  // History
  const [history,          setHistory]          = useState<HistoryItem[]>([])
  const [historyLoading,   setHistoryLoading]   = useState(true)
  const [showHistory,      setShowHistory]      = useState(false)
  // Attachment
  const [attachment,       setAttachment]       = useState<AttachmentFile | null>(null)
  const [uploadingFile,    setUploadingFile]    = useState(false)
  // PPTX template
  const [selectedTemplate, setSelectedTemplate] = useState('dark_purple')
  // Advanced panel open
  const [showAdvanced,     setShowAdvanced]     = useState(false)
  // Model selector
  const [selectedModel,    setSelectedModel]    = useState('')
  const [modelList,        setModelList]        = useState<string[]>([])

  const abortRef    = useRef<AbortController | null>(null)
  const previewRef  = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Load history, document list, and model list on mount
  useEffect(() => {
    docGenApi.history()
      .then(res => setHistory(res.data))
      .catch(() => {})
      .finally(() => setHistoryLoading(false))

    documentsApi.list({ limit: 200 })
      .then(res => {
        const docs = (res.data.items || res.data || []) as Array<{ id: number; filename: string; title: string | null }>
        setDocsForContext(docs.map(d => ({ id: d.id, filename: d.filename, title: d.title })))
      })
      .catch(() => {})

    chatApi.models().then(r => {
      const data = r.data
      const list: string[] = data.models?.length ? data.models : (data.default ? [data.default] : [])
      setModelList(list)
      if (data.default) setSelectedModel(data.default)
    }).catch(() => {})
  }, [])

  // Auto-scroll preview
  useEffect(() => {
    if (previewRef.current && genState === 'streaming') {
      previewRef.current.scrollTop = previewRef.current.scrollHeight
    }
  }, [streamedText, genState])

  // Reset outline when format or mode changes
  useEffect(() => {
    setOutline('')
    setOutlineGenerated(false)
  }, [selectedFormat, outlineMode])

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

  const handleGenerateOutline = useCallback(async () => {
    if (!prompt.trim() || outlineLoading) return
    setOutlineLoading(true)
    setOutline('')
    setOutlineGenerated(false)
    try {
      const res = await docGenApi.generateOutline({
        prompt: prompt.trim(),
        format: selectedFormat,
        tone: tone || undefined,
        language,
        document_ids: selectedDocIds.length > 0 ? selectedDocIds : undefined,
      })
      setOutline(res.data.outline || '')
      setOutlineGenerated(true)
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to generate outline')
    } finally {
      setOutlineLoading(false)
    }
  }, [prompt, selectedFormat, tone, language, selectedDocIds, outlineLoading])

  const buildEffectivePrompt = useCallback((): string => {
    if (outlineMode && outlineGenerated && outline.trim()) {
      return `${prompt.trim()}\n\n---\nUse the following outline (you may refine it slightly):\n${outline.trim()}`
    }
    return prompt.trim()
  }, [prompt, outlineMode, outlineGenerated, outline])

  const handleGenerate = useCallback(() => {
    const effectivePrompt = buildEffectivePrompt()
    if (!effectivePrompt || genState === 'streaming' || genState === 'building') return

    setGenState('streaming')
    setStreamedText('')
    setDetectedFormat(selectedFormat)
    setDetectedTitle('')
    setLastFile(null)
    setErrorMsg('')

    abortRef.current = streamDocGen(
      {
        prompt: effectivePrompt,
        format: selectedFormat,
        model: selectedModel || undefined,
        attachment_text: attachment?.text,
        attachment_name: attachment?.name,
        pptx_template: selectedFormat === 'pptx' ? selectedTemplate : undefined,
        tone:     tone     || undefined,
        language: language !== 'English' ? language : undefined,
        length:   length,
        document_ids: selectedDocIds.length > 0 ? selectedDocIds : undefined,
      },
      (data) => { setDetectedFormat(data.format); setDetectedTitle(data.title) },
      (token) => { setStreamedText(prev => prev + token) },
      (_fmt)  => { setGenState('building') },
      (fileData) => {
        setLastFile({ filename: fileData.filename, mime: fileData.mime, data: fileData.data })
        triggerDownload(fileData.data, fileData.mime, fileData.filename)
      },
      (data) => {
        setResponseMs(data.response_time_ms)
        setGenState('done')
        docGenApi.history().then(res => setHistory(res.data)).catch(() => {})
      },
      (err) => { setErrorMsg(err); setGenState('error') },
    )
  }, [buildEffectivePrompt, selectedFormat, genState, attachment, selectedTemplate, tone, language, length, selectedDocIds])

  const handleStop = () => { abortRef.current?.abort(); setGenState('idle') }

  const handleDownloadAgain = () => {
    if (lastFile) triggerDownload(lastFile.data, lastFile.mime, lastFile.filename)
  }

  const handleHistoryDownload = async (id: number) => {
    try {
      const res = await docGenApi.redownload(id)
      const cd  = res.headers['content-disposition'] || ''
      const match = cd.match(/filename="?([^"]+)"?/)
      const fname = match ? match[1] : 'document'
      const url   = URL.createObjectURL(new Blob([res.data]))
      const a = document.createElement('a')
      a.href = url; a.download = fname; a.click()
      URL.revokeObjectURL(url)
    } catch {}
  }

  const handleHistoryDelete = async (id: number) => {
    try {
      await docGenApi.deleteHistory(id)
      setHistory(prev => prev.filter(h => h.id !== id))
    } catch {}
  }

  const handleHistoryPin = async (id: number) => {
    try {
      await docGenApi.pinHistory(id)
      setHistory(prev => prev.map(h => h.id === id ? { ...h, is_pinned: !h.is_pinned } : h))
    } catch {}
  }

  const handleCopyMarkdown = () => {
    if (!streamedText) return
    navigator.clipboard.writeText(streamedText)
      .then(() => toast.success('Copied to clipboard'))
      .catch(() => toast.error('Copy failed'))
  }

  const isRunning = genState === 'streaming' || genState === 'building'
  const fmt = FORMAT_MAP[detectedFormat || selectedFormat]
  const canGenerate = !!(prompt.trim()) && !isRunning

  return (
    <div className="flex h-full overflow-hidden" style={{ background: 'var(--bg-base)' }}>

      {/* ── History sidebar ── */}
      <aside
        className="w-64 flex-shrink-0 border-r flex-col hidden lg:flex"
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
            onPin={handleHistoryPin}
            loading={historyLoading}
          />
        </div>
      </aside>

      {/* ── Main content ── */}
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
            <History size={13} /> History
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-4 py-6 space-y-6">

            {/* 1. Format selector */}
            <section>
              <p className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--text-muted)' }}>
                Choose format
              </p>
              <FormatSelector selected={selectedFormat} onSelect={setSelectedFormat} />
            </section>

            {/* PPTX theme picker */}
            {selectedFormat === 'pptx' && (
              <section>
                <p className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--text-muted)' }}>
                  Slide theme
                </p>
                <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                  {PPTX_TEMPLATES.map(tpl => {
                    const active = selectedTemplate === tpl.key
                    return (
                      <button
                        key={tpl.key}
                        onClick={() => setSelectedTemplate(tpl.key)}
                        className="flex flex-col items-center gap-2 p-2 rounded-xl border-2 transition-all duration-150"
                        style={{ borderColor: active ? tpl.accent : 'var(--border-subtle)', background: active ? `${tpl.accent}18` : 'var(--bg-surface)' }}
                        title={tpl.name}
                      >
                        <div className="w-full rounded-md overflow-hidden flex flex-col"
                          style={{ background: tpl.bg, aspectRatio: '16/9', border: `1px solid ${active ? tpl.accent : 'rgba(255,255,255,0.08)'}` }}>
                          <div style={{ height: 3, background: tpl.accent, flexShrink: 0 }} />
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

            {/* 2. Advanced options (Tone / Length / Language / Multi-doc) */}
            <section>
              <button
                onClick={() => setShowAdvanced(a => !a)}
                className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider w-full"
                style={{ color: 'var(--text-muted)' }}
              >
                <ChevronDown size={13} className={clsx('transition-transform', showAdvanced && 'rotate-180')} />
                Advanced options
                {(tone || language !== 'English' || length !== 'medium' || selectedDocIds.length > 0 || (modelList.length > 0 && selectedModel !== modelList[0])) && (
                  <span className="ml-1 text-xs px-1.5 py-0.5 rounded-full normal-case font-normal"
                    style={{ background: 'rgba(124,106,245,0.15)', color: '#7C6AF5' }}>
                    active
                  </span>
                )}
              </button>

              {showAdvanced && (
                <div className="mt-3 space-y-4 p-4 rounded-xl" style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>

                  {/* Tone */}
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                      <MessageSquare size={12} /> Tone
                      {tone && <span className="ml-auto text-xs font-normal opacity-60">(click again to clear)</span>}
                    </label>
                    <ToneSelector value={tone} onChange={setTone} />
                  </div>

                  {/* Length */}
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                      <AlignLeft size={12} /> Length
                    </label>
                    <LengthSelector value={length} onChange={setLength} />
                  </div>

                  {/* Language */}
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                      <Globe size={12} /> Output language
                    </label>
                    <LanguageSelector value={language} onChange={setLanguage} />
                  </div>

                  {/* Model */}
                  {modelList.length > 0 && (
                    <div>
                      <label className="flex items-center gap-1.5 text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                        <Cpu size={12} /> Model
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {modelList.map(m => (
                          <button
                            key={m}
                            onClick={() => setSelectedModel(m)}
                            className="px-2.5 py-1 rounded-lg text-xs font-mono transition-all"
                            style={{
                              background: m === selectedModel ? 'var(--accent)' : 'var(--bg-overlay)',
                              color: m === selectedModel ? '#fff' : 'var(--text-secondary)',
                              border: `1px solid ${m === selectedModel ? 'var(--accent)' : 'var(--border)'}`,
                            }}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Multi-doc context */}
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                      <Files size={12} /> Document context for RAG
                    </label>
                    <MultiDocSelector
                      docs={docsForContext}
                      selected={selectedDocIds}
                      onChange={setSelectedDocIds}
                    />
                  </div>
                </div>
              )}
            </section>

            {/* 3. Reference document upload */}
            <section>
              <p className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--text-muted)' }}>
                Reference document <span className="font-normal normal-case">(optional)</span>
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
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)', color: 'var(--text-muted)' }}
                >
                  {uploadingFile
                    ? <Loader2 size={16} className="animate-spin" style={{ color: '#7C6AF5' }} />
                    : <FileUp size={16} style={{ color: '#7C6AF5' }} />}
                  <span>{uploadingFile ? 'Reading document…' : 'Upload PDF, DOCX, XLSX, PPTX, TXT… and generate from its content'}</span>
                </button>
              )}
            </section>

            {/* 4. Prompt templates */}
            {genState === 'idle' && !streamedText && (
              <section>
                <p className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--text-muted)' }}>
                  Quick-start templates
                </p>
                <TemplateStarter format={selectedFormat} onSelect={(p) => { setPrompt(p); textareaRef.current?.focus() }} />
              </section>
            )}

            {/* 5. Prompt input + Outline toggle */}
            <section>
              <div className="flex items-center justify-between mb-3">
                <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  {attachment ? 'Your instruction' : 'Describe what you want'}
                </p>
                <button
                  onClick={() => setOutlineMode(m => !m)}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-all"
                  style={{
                    borderColor: outlineMode ? '#7C6AF5' : 'var(--border-subtle)',
                    background: outlineMode ? 'rgba(124,106,245,0.12)' : 'var(--bg-surface)',
                    color: outlineMode ? '#7C6AF5' : 'var(--text-muted)',
                  }}
                  title="Generate an outline first, then review and generate the full document"
                >
                  <List size={11} /> Outline first
                </button>
              </div>

              <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)' }}>
                <textarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={e => setPrompt(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !isRunning) {
                      outlineMode && !outlineGenerated ? handleGenerateOutline() : handleGenerate()
                    }
                  }}
                  placeholder={attachment
                    ? `e.g. "Prepare a ${fmt?.label?.toLowerCase()} based on this document"`
                    : `Describe the ${fmt?.label?.toLowerCase()} you want to generate…`}
                  disabled={isRunning}
                  rows={4}
                  className="w-full p-4 text-sm bg-transparent resize-none focus:outline-none"
                  style={{ color: 'var(--text-primary)' }}
                />
                <div className="flex items-center justify-between px-4 py-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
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

                    {/* Outline mode: generate outline OR generate from outline */}
                    {outlineMode && !outlineGenerated ? (
                      <button
                        onClick={handleGenerateOutline}
                        disabled={!prompt.trim() || outlineLoading}
                        className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white transition-all"
                        style={{
                          background: !prompt.trim() || outlineLoading ? 'var(--bg-base)' : 'linear-gradient(135deg, #7C6AF5, #9b59f5)',
                          color: !prompt.trim() || outlineLoading ? 'var(--text-muted)' : 'white',
                          cursor: !prompt.trim() || outlineLoading ? 'not-allowed' : 'pointer',
                        }}
                      >
                        {outlineLoading
                          ? <><Loader2 size={14} className="animate-spin" /> Building outline…</>
                          : <><List size={14} /> Generate outline</>}
                      </button>
                    ) : (
                      <button
                        onClick={handleGenerate}
                        disabled={!canGenerate}
                        className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all"
                        style={{
                          background: !canGenerate ? 'var(--bg-base)' : 'linear-gradient(135deg, #7C6AF5, #9b59f5)',
                          color: !canGenerate ? 'var(--text-muted)' : 'white',
                          cursor: !canGenerate ? 'not-allowed' : 'pointer',
                        }}
                      >
                        {isRunning
                          ? <><Loader2 size={14} className="animate-spin" /> Generating…</>
                          : outlineMode && outlineGenerated
                            ? <><Wand2 size={14} /> Generate from outline</>
                            : <><Wand2 size={14} /> Generate</>}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* 5b. Outline editor (shown after outline is generated) */}
            {outlineMode && outlineGenerated && (
              <section>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Outline — review and edit before generating
                  </p>
                  <button
                    onClick={handleGenerateOutline}
                    disabled={outlineLoading || !prompt.trim()}
                    className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
                    style={{ color: 'var(--text-muted)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
                  >
                    <RefreshCw size={10} /> Regenerate
                  </button>
                </div>
                <textarea
                  value={outline}
                  onChange={e => setOutline(e.target.value)}
                  rows={10}
                  className="w-full p-4 text-sm font-mono rounded-xl resize-y focus:outline-none"
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid rgba(124,106,245,0.4)',
                    color: 'var(--text-secondary)',
                    minHeight: '200px',
                  }}
                />
              </section>
            )}

            {/* 6. Progress indicator */}
            {(isRunning || genState === 'done') && (
              <div className="flex flex-col gap-3 px-4 py-3 rounded-xl"
                style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                <ProgressBar state={genState} format={detectedFormat || selectedFormat} />
                {detectedTitle && (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Title:</span> {detectedTitle}
                  </p>
                )}
              </div>
            )}

            {/* 7. Error */}
            {genState === 'error' && errorMsg && (
              <div className="flex items-start gap-3 px-4 py-3 rounded-xl"
                style={{ background: 'rgba(220,38,38,0.08)', border: '1px solid rgba(220,38,38,0.25)' }}>
                <AlertCircle size={16} className="text-red-400 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-red-400">{errorMsg}</p>
              </div>
            )}

            {/* 8. Done banner */}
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
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium flex-shrink-0"
                  style={{ background: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
                >
                  <FileDown size={13} /> Download again
                </button>
              </div>
            )}

            {/* 9. Content preview */}
            {(streamedText || isRunning) && (
              <section>
                <div className="flex items-center justify-between mb-3">
                  <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Content preview
                  </p>
                  <div className="flex items-center gap-2">
                    {/* Copy markdown */}
                    {streamedText && !isRunning && (
                      <button
                        onClick={handleCopyMarkdown}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                        title="Copy as Markdown"
                      >
                        <Copy size={11} /> Copy MD
                      </button>
                    )}
                    {/* Preview toggle */}
                    <button
                      onClick={() => setShowPreview(p => !p)}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border"
                      style={{
                        background: showPreview ? 'rgba(124,106,245,0.12)' : 'var(--bg-surface)',
                        borderColor: showPreview ? '#7C6AF5' : 'var(--border-subtle)',
                        color: showPreview ? '#7C6AF5' : 'var(--text-muted)',
                      }}
                      title={showPreview ? 'Switch to raw view' : 'Switch to rendered view'}
                    >
                      {showPreview ? <><EyeOff size={11} /> Raw</> : <><Eye size={11} /> Rendered</>}
                    </button>
                    {isRunning && (
                      <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                        <Loader2 size={11} className="animate-spin" /> Streaming…
                      </div>
                    )}
                  </div>
                </div>

                {showPreview ? (
                  <SectionedPreview
                    text={streamedText}
                    onTextChange={setStreamedText}
                    prompt={prompt}
                    format={detectedFormat || selectedFormat}
                    tone={tone}
                    language={language}
                    isStreaming={isRunning}
                  />
                ) : (
                  <div
                    ref={previewRef}
                    className="rounded-xl p-5 overflow-y-auto text-sm leading-relaxed font-mono whitespace-pre-wrap"
                    style={{
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                      maxHeight: '520px',
                      minHeight: '120px',
                    }}
                  >
                    {streamedText}
                    {isRunning && (
                      <span className="inline-block w-2 h-4 ml-0.5 align-middle animate-pulse"
                        style={{ background: 'var(--text-muted)' }} />
                    )}
                  </div>
                )}
              </section>
            )}

          </div>
        </div>
      </div>

      {/* ── Mobile history drawer ── */}
      {showHistory && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowHistory(false)} />
          <div className="absolute right-0 top-0 bottom-0 w-72 flex flex-col" style={{ background: 'var(--bg-surface)' }}>
            <div className="flex items-center gap-2 px-4 h-14 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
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
                onPin={handleHistoryPin}
                loading={historyLoading}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
