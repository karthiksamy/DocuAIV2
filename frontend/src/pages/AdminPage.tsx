import { useState, useRef, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import { adminApi, adminDivisionsApi, settingsApi, vllmApi, modelsApi, api, chatApi, letterAssistApi } from '../services/api'
import {
  Users, FileText, MessageSquare, Database, Shield,
  CheckCircle2, ToggleLeft, ToggleRight,
  UserPlus, Pencil, Trash2, KeyRound, X, Eye, EyeOff, Loader2,
  Layers, Plus, ChevronDown, ChevronRight, Settings, Upload, Clock, Tag, LogOut,
  ScanText, Cpu, Zap, RefreshCw, AlertCircle, CheckCircle, Download, Server, Mail, Wand2,
  Globe, Lock, Link, HardDrive,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { format } from 'date-fns'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore } from '../store/settingsStore'
import type { User, Division, DocumentCategory, DocumentSubCategory, AppSettings } from '../types'

// ─── Stat Card ───────────────────────────────────────────────────────────────
function StatCard({ icon: Icon, label, value, color }: any) {
  return (
    <div className="rounded-xl p-5 elevated">
      <div className="flex items-center justify-between mb-3">
        <p className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>{label}</p>
        <div className="w-8 h-8 rounded-lg flex items-center justify-center"
          style={{ background: `${color}20` }}>
          <Icon size={16} style={{ color }} />
        </div>
      </div>
      <p className="text-3xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
        {value ?? '—'}
      </p>
    </div>
  )
}

// ─── Modal shell ─────────────────────────────────────────────────────────────
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.6)' }}>
      <div className="w-full max-w-md rounded-2xl p-6 elevated animate-fade-in"
        style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)' }}>
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-lg font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            {title}
          </h3>
          <button onClick={onClose} className="p-1.5 rounded-md hover:bg-white/10 transition-colors"
            style={{ color: 'var(--text-muted)' }}>
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

// ─── Field helper ─────────────────────────────────────────────────────────────
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
        {label}
      </label>
      {children}
    </div>
  )
}

// ─── Types ───────────────────────────────────────────────────────────────────
type ModalMode = 'create' | 'edit' | 'delete' | 'reset' | null
type AdminTab = 'users' | 'divisions' | 'branding' | 'ocr' | 'ai_backends' | 'knowledge_gaps' | 'letter_templates' | 'feature_access'

const CENTRAL_ADMIN_TABS: AdminTab[] = ['users', 'divisions', 'ocr', 'ai_backends', 'branding', 'knowledge_gaps', 'letter_templates', 'feature_access']
const DIVISION_ADMIN_TABS: AdminTab[] = ['users', 'knowledge_gaps']

// ─── OCR Engine definitions ───────────────────────────────────────────────────
const OCR_ENGINES = [
  {
    id: 'easyocr',
    name: 'EasyOCR',
    badge: 'Recommended',
    badgeColor: '#34d399',
    description: 'Fast, accurate OCR supporting 80+ languages. Handles printed text, handwriting, and historical documents. GPU-accelerated with automatic model downloads.',
    pros: ['No setup required', '80+ languages', 'Handwriting support', 'GPU acceleration'],
    bestFor: 'General-purpose documents, multilingual content',
  },
  {
    id: 'tesseract',
    name: 'Tesseract',
    badge: 'Lightweight',
    badgeColor: '#60a5fa',
    description: 'Battle-tested LSTM-based OCR engine by Google. Fast and reliable for clean, high-contrast scanned documents. Already installed system-wide.',
    pros: ['Extremely fast', 'No model downloads', 'Mature & stable', 'Low memory usage'],
    bestFor: 'Clean scans, typed documents, invoices',
  },
  {
    id: 'trocr',
    name: 'TrOCR',
    badge: 'Transformer',
    badgeColor: '#a78bfa',
    description: "Microsoft's transformer-based OCR model. State-of-the-art accuracy for printed text recognition using a vision encoder + text decoder architecture.",
    pros: ['Highest print accuracy', 'Scene text support', 'HuggingFace model', 'Transformer quality'],
    bestFor: 'High-accuracy printed document extraction',
  },
  {
    id: 'surya',
    name: 'Surya',
    badge: 'Modern',
    badgeColor: '#f472b6',
    description: 'Next-generation document OCR built for speed and accuracy across 90+ languages. Handles complex layouts, tables, and mixed-script documents efficiently.',
    pros: ['90+ languages', 'Complex layouts', 'Very fast', 'Table detection'],
    bestFor: 'Multi-language documents, complex layouts',
  },
  {
    id: 'got_ocr',
    name: 'GOT-OCR 2.0',
    badge: 'Advanced',
    badgeColor: '#fb923c',
    description: 'General OCR Theory 2.0 — a unified end-to-end model that handles scene text, documents, handwriting, and mathematical formulas in a single model.',
    pros: ['Math formula OCR', 'Scene text', 'Handwriting', 'Single unified model'],
    bestFor: 'Academic papers, math-heavy documents, mixed content',
  },
  {
    id: 'doctr',
    name: 'docTR',
    badge: 'Document-first',
    badgeColor: '#fbbf24',
    description: "Mindee's end-to-end document text recognition pipeline with built-in text detection and recognition stages optimised specifically for business documents.",
    pros: ['Document-optimised', 'Text detection + recognition', 'Mindee-backed', 'Clean API'],
    bestFor: 'Business documents, contracts, forms',
  },
  {
    id: 'docling',
    name: 'Docling',
    badge: 'Layout-aware',
    badgeColor: '#38bdf8',
    description: 'IBM Research layout-aware document understanding. Preserves document structure, tables, and reading order — ideal when layout matters as much as text.',
    pros: ['Table extraction', 'Layout preservation', 'Reading order', 'Markdown export'],
    bestFor: 'Reports, papers with tables, structured layouts',
  },
  {
    id: 'qwen_vl',
    name: 'Qwen-VL',
    badge: 'Vision LLM',
    badgeColor: '#e879f9',
    description: 'Multimodal vision-language model running locally via Ollama. Understands context and produces clean, well-structured text extraction without an API key.',
    pros: ['Fully offline', 'Context-aware', 'No API key', 'Multilingual'],
    bestFor: 'Complex documents needing semantic understanding',
  },
  {
    id: 'mistral',
    name: 'Mistral OCR',
    badge: 'Cloud',
    badgeColor: '#f87171',
    description: "Mistral's dedicated cloud OCR API — highest accuracy available with dedicated document understanding. Requires a MISTRAL_API_KEY environment variable.",
    pros: ['Highest accuracy', 'Cloud-powered', 'Math + diagrams', 'Markdown output'],
    bestFor: 'Critical documents requiring maximum accuracy',
  },
]

// ─── OCR Settings Panel ───────────────────────────────────────────────────────
function OcrPanel() {
  const { settings, setSettings } = useSettingsStore()
  const [selected, setSelected] = useState(settings.ocr_engine || 'easyocr')
  const [correction, setCorrection] = useState(settings.llm_correction_enabled ?? false)
  const [saving, setSaving] = useState(false)
  const [savingCorrection, setSavingCorrection] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      const res = await settingsApi.update({ ocr_engine: selected })
      setSettings(res.data)
      toast.success('OCR engine saved')
    } catch {
      toast.error('Failed to save OCR engine')
    } finally {
      setSaving(false)
    }
  }

  const handleToggleCorrection = async (enabled: boolean) => {
    setCorrection(enabled)
    setSavingCorrection(true)
    try {
      const res = await settingsApi.update({ llm_correction_enabled: enabled })
      setSettings(res.data)
      toast.success(enabled ? 'LLM correction enabled' : 'LLM correction disabled')
    } catch {
      setCorrection(!enabled)
      toast.error('Failed to update LLM correction setting')
    } finally {
      setSavingCorrection(false)
    }
  }

  const current = settings.ocr_engine || 'easyocr'
  const hasChanged = selected !== current

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              OCR Engine
            </h2>
            <p className="text-sm mt-1" style={{ color: 'var(--text-muted)' }}>
              Select the OCR engine used when processing uploaded documents. Changes apply to all new uploads immediately.
            </p>
          </div>
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium"
            style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}>
            <ScanText size={12} />
            Active: <span className="font-bold ml-1" style={{ color: 'var(--accent)' }}>{OCR_ENGINES.find(e => e.id === current)?.name ?? current}</span>
          </div>
        </div>
      </div>

      {/* Engine grid */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 xl:grid-cols-3">
        {OCR_ENGINES.map(engine => {
          const isSelected = selected === engine.id
          const isActive = current === engine.id
          return (
            <button
              key={engine.id}
              onClick={() => setSelected(engine.id)}
              className="text-left rounded-xl p-5 transition-all duration-200 elevated"
              style={{
                border: isSelected
                  ? `2px solid var(--accent)`
                  : '2px solid var(--border-subtle)',
                background: isSelected ? 'var(--bg-overlay)' : 'var(--bg-surface)',
                boxShadow: isSelected ? '0 0 0 3px color-mix(in srgb, var(--accent) 15%, transparent)' : undefined,
              }}
            >
              <div className="flex items-start justify-between mb-3">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-bold text-sm" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
                      {engine.name}
                    </span>
                    {isActive && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                        style={{ background: 'color-mix(in srgb, var(--accent) 20%, transparent)', color: 'var(--accent)' }}>
                        ACTIVE
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                    style={{ background: `${engine.badgeColor}20`, color: engine.badgeColor }}>
                    {engine.badge}
                  </span>
                </div>
                <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 mt-0.5 transition-all ${isSelected ? 'border-[var(--accent)]' : 'border-[var(--border)]'}`}
                  style={{ borderColor: isSelected ? 'var(--accent)' : 'var(--border)' }}>
                  {isSelected && <div className="w-2.5 h-2.5 rounded-full" style={{ background: 'var(--accent)' }} />}
                </div>
              </div>

              <p className="text-xs leading-relaxed mb-3" style={{ color: 'var(--text-secondary)' }}>
                {engine.description}
              </p>

              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  Best for
                </p>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{engine.bestFor}</p>
                <div className="flex flex-wrap gap-1 pt-1">
                  {engine.pros.map(p => (
                    <span key={p} className="text-[10px] px-1.5 py-0.5 rounded"
                      style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}>
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            </button>
          )
        })}
      </div>

      {/* LLM Correction toggle */}
      <div className="rounded-xl p-5 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              LLM OCR Correction (Stage 4)
            </h3>
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
              After OCR, run an LLM pass to fix character errors in scanned documents.
              Significantly improves quality on low-quality scans but adds processing time.
              Uses the default chat model via Ollama.
            </p>
            <p className="text-xs mt-1" style={{ color: correction ? 'var(--success)' : 'var(--text-muted)' }}>
              {correction ? '● Enabled — Stage 4 will run for scanned PDFs and images' : '○ Disabled — Stage 4 is skipped (faster processing)'}
            </p>
          </div>
          <button
            onClick={() => handleToggleCorrection(!correction)}
            disabled={savingCorrection}
            className="relative flex-shrink-0 w-12 h-6 rounded-full transition-colors"
            style={{
              background: correction ? 'var(--accent)' : 'var(--bg-overlay)',
              border: '1px solid var(--border)',
              opacity: savingCorrection ? 0.6 : 1,
              cursor: savingCorrection ? 'not-allowed' : 'pointer',
            }}
            title={correction ? 'Click to disable LLM correction' : 'Click to enable LLM correction'}
          >
            <span
              className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform"
              style={{
                background: '#fff',
                transform: correction ? 'translateX(24px)' : 'translateX(0)',
                boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
              }}
            />
          </button>
        </div>
      </div>

      {/* Save button */}
      <div className="flex justify-end">
        <button
          onClick={handleSave}
          disabled={saving || !hasChanged}
          className="flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-semibold transition-all"
          style={{
            background: hasChanged ? 'var(--accent)' : 'var(--bg-overlay)',
            color: hasChanged ? '#fff' : 'var(--text-muted)',
            opacity: saving ? 0.7 : 1,
            cursor: saving || !hasChanged ? 'not-allowed' : 'pointer',
          }}
        >
          {saving ? <Loader2 size={15} className="animate-spin" /> : <ScanText size={15} />}
          {saving ? 'Saving…' : 'Save OCR Engine'}
        </button>
      </div>
    </div>
  )
}

// ─── Branding & Security Panel ───────────────────────────────────────────────
function BrandingPanel() {
  const { settings, setSettings } = useSettingsStore()
  const [form, setForm] = useState({
    app_name: settings.app_name,
    tagline: settings.tagline || '',
    primary_color: settings.primary_color,
    support_email: settings.support_email || '',
    password_expiry_days: settings.password_expiry_days,
  })
  const [saving, setSaving] = useState(false)
  const [uploadingLogo, setUploadingLogo] = useState(false)
  const [uploadingFavicon, setUploadingFavicon] = useState(false)
  const logoRef = useRef<HTMLInputElement>(null)
  const faviconRef = useRef<HTMLInputElement>(null)

  const handleSave = async () => {
    if (!form.app_name.trim()) { toast.error('App name is required'); return }
    setSaving(true)
    try {
      const res = await settingsApi.update({
        app_name: form.app_name,
        tagline: form.tagline || undefined,
        primary_color: form.primary_color,
        support_email: form.support_email || undefined,
        password_expiry_days: form.password_expiry_days,
      })
      setSettings(res.data)
      toast.success('Settings saved')
    } catch (e: any) {
      toast.error(e.response?.data?.detail || 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingLogo(true)
    try {
      const res = await settingsApi.uploadLogo(file)
      setSettings(res.data)
      toast.success('Logo updated')
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Upload failed')
    } finally {
      setUploadingLogo(false)
    }
  }

  const handleFaviconUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingFavicon(true)
    try {
      const res = await settingsApi.uploadFavicon(file)
      setSettings(res.data)
      toast.success('Favicon updated')
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Upload failed')
    } finally {
      setUploadingFavicon(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* App Identity */}
      <div className="rounded-xl elevated p-6">
        <h3 className="font-semibold mb-4" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
          App Identity
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Application Name</label>
            <input className="input-field" value={form.app_name}
              onChange={e => setForm(f => ({ ...f, app_name: e.target.value }))}
              placeholder="e.g. GovDocs AI" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Tagline</label>
            <input className="input-field" value={form.tagline}
              onChange={e => setForm(f => ({ ...f, tagline: e.target.value }))}
              placeholder="Short description shown on login page" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Primary Color</label>
            <div className="flex items-center gap-2">
              <input type="color" className="w-10 h-10 rounded-lg cursor-pointer border"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
                value={form.primary_color}
                onChange={e => setForm(f => ({ ...f, primary_color: e.target.value }))} />
              <input className="input-field font-mono text-sm" value={form.primary_color}
                onChange={e => setForm(f => ({ ...f, primary_color: e.target.value }))}
                placeholder="#7C6AF5" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Support Email</label>
            <input className="input-field" type="email" value={form.support_email}
              onChange={e => setForm(f => ({ ...f, support_email: e.target.value }))}
              placeholder="helpdesk@example.gov" />
          </div>
        </div>
      </div>

      {/* Logo & Favicon */}
      <div className="rounded-xl elevated p-6">
        <h3 className="font-semibold mb-4" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
          Logo & Favicon
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Logo */}
          <div>
            <p className="text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>Logo (PNG / SVG, max 2 MB)</p>
            <div className="flex items-center gap-3">
              {settings.logo_url ? (
                <img src={settings.logo_url} alt="logo" className="h-10 w-auto object-contain rounded-md border"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)', padding: '4px' }} />
              ) : (
                <div className="h-10 w-20 rounded-md border flex items-center justify-center text-xs"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)', background: 'var(--bg-elevated)' }}>
                  No logo
                </div>
              )}
              <input ref={logoRef} type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} />
              <button className="btn-secondary flex items-center gap-1.5 text-sm py-2 px-3"
                onClick={() => logoRef.current?.click()} disabled={uploadingLogo}>
                {uploadingLogo ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                {uploadingLogo ? 'Uploading…' : 'Upload'}
              </button>
            </div>
          </div>
          {/* Favicon */}
          <div>
            <p className="text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>Favicon (ICO / PNG, max 1 MB)</p>
            <div className="flex items-center gap-3">
              {settings.favicon_url ? (
                <img src={settings.favicon_url} alt="favicon" className="h-10 w-10 object-contain rounded-md border"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)', padding: '4px' }} />
              ) : (
                <div className="h-10 w-20 rounded-md border flex items-center justify-center text-xs"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)', background: 'var(--bg-elevated)' }}>
                  No favicon
                </div>
              )}
              <input ref={faviconRef} type="file" accept="image/*" className="hidden" onChange={handleFaviconUpload} />
              <button className="btn-secondary flex items-center gap-1.5 text-sm py-2 px-3"
                onClick={() => faviconRef.current?.click()} disabled={uploadingFavicon}>
                {uploadingFavicon ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                {uploadingFavicon ? 'Uploading…' : 'Upload'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Password Policy */}
      <div className="rounded-xl elevated p-6">
        <div className="flex items-center gap-2 mb-4">
          <Clock size={16} style={{ color: 'var(--accent)' }} />
          <h3 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Password Policy
          </h3>
        </div>
        <div className="flex items-end gap-4">
          <div className="max-w-xs">
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Password Expiry (days)
            </label>
            <input
              type="number" min={0} max={3650} className="input-field"
              value={form.password_expiry_days}
              onChange={e => setForm(f => ({ ...f, password_expiry_days: parseInt(e.target.value) || 0 }))}
            />
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
              Set to <strong>0</strong> to disable expiry. Users will be forced to change password after this many days.
            </p>
          </div>
          <div className="rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)' }}>
            Current: <strong style={{ color: 'var(--text-primary)' }}>
              {form.password_expiry_days === 0 ? 'Disabled' : `${form.password_expiry_days} days`}
            </strong>
          </div>
        </div>
      </div>

      {/* Save */}
      <div className="flex justify-end">
        <button className="btn-primary flex items-center gap-2 px-6 py-2.5" onClick={handleSave} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Settings size={15} />}
          {saving ? 'Saving…' : 'Save Settings'}
        </button>
      </div>
    </div>
  )
}

// ─── Divisions & Categories panel ────────────────────────────────────────────
// ── Sub-category panel rendered per category ──────────────────────────────────
function SubCategoryPanel({ categoryId, categoryColor }: { categoryId: number; categoryColor: string }) {
  const [subForm, setSubForm] = useState({ name: '', description: '', color: '#60A5FA' })
  const [editingSub, setEditingSub] = useState<DocumentSubCategory | null>(null)

  const { data: subcategories = [], refetch } = useQuery<DocumentSubCategory[]>(
    ['admin-subcategories', categoryId],
    () => adminDivisionsApi.listSubCategories(categoryId).then((r: { data: DocumentSubCategory[] }) => r.data),
    { staleTime: 0 },
  )

  const createSub = useMutation(
    () => adminDivisionsApi.createSubCategory(categoryId, subForm),
    { onSuccess: () => { toast.success('Sub-category created'); refetch(); setSubForm({ name: '', description: '', color: '#60A5FA' }) },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )
  const updateSub = useMutation(
    (s: DocumentSubCategory) => adminDivisionsApi.updateSubCategory(s.id, editingSub!),
    { onSuccess: () => { toast.success('Updated'); refetch(); setEditingSub(null) },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )
  const deleteSub = useMutation(
    (id: number) => adminDivisionsApi.deleteSubCategory(id),
    { onSuccess: () => { toast.success('Sub-category deleted'); refetch() },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )

  return (
    <div className="mt-2 ml-4 pl-3 space-y-2" style={{ borderLeft: `2px solid ${categoryColor}40` }}>
      {/* Add sub-category form */}
      <div className="flex gap-2 items-center">
        <input className="input-field text-xs flex-1" placeholder="Sub-category name (e.g. Lease, Old Grant)"
          value={subForm.name} onChange={e => setSubForm(f => ({ ...f, name: e.target.value }))} />
        <input className="input-field text-xs flex-1" placeholder="Description (optional)"
          value={subForm.description} onChange={e => setSubForm(f => ({ ...f, description: e.target.value }))} />
        <input type="color" className="w-7 h-7 rounded cursor-pointer border"
          style={{ borderColor: 'var(--border)' }}
          value={subForm.color} onChange={e => setSubForm(f => ({ ...f, color: e.target.value }))} />
        <button className="btn-primary text-xs px-2 py-1.5 flex items-center gap-1"
          disabled={!subForm.name || createSub.isLoading}
          onClick={() => createSub.mutate()}>
          {createSub.isLoading ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
          Add
        </button>
      </div>

      {/* Sub-category list */}
      {(subcategories as DocumentSubCategory[]).length === 0 && (
        <p className="text-xs py-1" style={{ color: 'var(--text-muted)' }}>No sub-categories yet.</p>
      )}
      {(subcategories as DocumentSubCategory[]).map(sub => (
        <div key={sub.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg"
          style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border-subtle)' }}>
          <div className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: sub.color }} />
          {editingSub?.id === sub.id ? (
            <div className="flex gap-2 flex-1 items-center">
              <input className="input-field text-xs flex-1" value={editingSub.name}
                onChange={e => setEditingSub(s => s ? { ...s, name: e.target.value } : s)} />
              <input type="color" className="w-6 h-6 rounded cursor-pointer"
                value={editingSub.color}
                onChange={e => setEditingSub(s => s ? { ...s, color: e.target.value } : s)} />
              <button className="btn-primary text-xs px-2 py-0.5" onClick={() => updateSub.mutate(sub)}>Save</button>
              <button className="btn-ghost text-xs px-2 py-0.5" onClick={() => setEditingSub(null)}>Cancel</button>
            </div>
          ) : (
            <>
              <span className="flex-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{sub.name}</span>
              {sub.description && <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{sub.description}</span>}
              <button onClick={() => setEditingSub({ ...sub })}
                className="p-0.5 rounded hover:bg-white/10 transition-colors"
                style={{ color: 'var(--text-muted)' }}><Pencil size={10} /></button>
              <button onClick={() => { if (confirm(`Delete "${sub.name}"?`)) deleteSub.mutate(sub.id) }}
                className="p-0.5 rounded hover:bg-red-500/20 transition-colors"
                style={{ color: '#f87171' }}><Trash2 size={10} /></button>
            </>
          )}
        </div>
      ))}
    </div>
  )
}

function DivisionsPanel() {
  const [expandedDiv, setExpandedDiv] = useState<number | null>(null)
  const [expandedCat, setExpandedCat] = useState<number | null>(null)
  const [divForm, setDivForm] = useState({ name: '', description: '', color: '#7C6AF5' })
  const [catForm, setCatForm] = useState({ name: '', description: '', color: '#34D399' })
  const [editingDiv, setEditingDiv] = useState<Division | null>(null)
  const [editingCat, setEditingCat] = useState<DocumentCategory | null>(null)

  const { data: divisions = [], refetch: refetchDivs } = useQuery<Division[]>(
    'admin-divisions', () => adminDivisionsApi.listDivisions().then(r => r.data)
  )

  const createDiv = useMutation(
    () => adminDivisionsApi.createDivision(divForm),
    { onSuccess: () => { toast.success('Division created'); refetchDivs(); setDivForm({ name: '', description: '', color: '#7C6AF5' }) },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )
  const updateDiv = useMutation(
    (d: Division) => adminDivisionsApi.updateDivision(d.id, editingDiv!),
    { onSuccess: () => { toast.success('Updated'); refetchDivs(); setEditingDiv(null) },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )
  const deleteDiv = useMutation(
    (id: number) => adminDivisionsApi.deleteDivision(id),
    { onSuccess: () => { toast.success('Division deleted'); refetchDivs() },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )

  const { data: categories = [], refetch: refetchCats } = useQuery<DocumentCategory[]>(
    ['admin-categories', expandedDiv],
    () => adminDivisionsApi.listCategories(expandedDiv!).then(r => r.data),
    { enabled: !!expandedDiv }
  )

  const createCat = useMutation(
    () => adminDivisionsApi.createCategory(expandedDiv!, catForm),
    { onSuccess: () => { toast.success('Category created'); refetchCats(); setCatForm({ name: '', description: '', color: '#34D399' }) },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )
  const updateCat = useMutation(
    (c: DocumentCategory) => adminDivisionsApi.updateCategory(c.id, editingCat!),
    { onSuccess: () => { toast.success('Updated'); refetchCats(); setEditingCat(null) },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )
  const deleteCat = useMutation(
    (id: number) => adminDivisionsApi.deleteCategory(id),
    { onSuccess: () => { toast.success('Category deleted'); refetchCats() },
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Failed') }
  )

  return (
    <div className="space-y-6">
      {/* Add Division */}
      <div className="rounded-xl elevated p-5">
        <h3 className="font-semibold text-sm mb-4" style={{ color: 'var(--text-primary)' }}>Add Division</h3>
        <div className="flex gap-3 items-end">
          <div className="flex-1">
            <input className="input-field text-sm" placeholder="Division name (e.g. Land, Contracts)"
              value={divForm.name} onChange={e => setDivForm(f => ({ ...f, name: e.target.value }))} />
          </div>
          <div className="flex-1">
            <input className="input-field text-sm" placeholder="Description (optional)"
              value={divForm.description} onChange={e => setDivForm(f => ({ ...f, description: e.target.value }))} />
          </div>
          <div className="flex items-center gap-2">
            <input type="color" className="w-9 h-9 rounded-lg cursor-pointer border"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
              value={divForm.color} onChange={e => setDivForm(f => ({ ...f, color: e.target.value }))} />
          </div>
          <button className="btn-primary flex items-center gap-2 text-sm"
            disabled={!divForm.name || createDiv.isLoading}
            onClick={() => createDiv.mutate()}>
            {createDiv.isLoading ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
            Add
          </button>
        </div>
      </div>

      {/* Divisions list */}
      <div className="space-y-3">
        {(divisions as Division[]).map((div) => (
          <div key={div.id} className="rounded-xl elevated overflow-hidden">
            {/* Division header */}
            <div className="flex items-center gap-3 px-5 py-4">
              <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: div.color }} />
              {editingDiv?.id === div.id ? (
                <div className="flex gap-2 flex-1 items-center">
                  <input className="input-field text-sm flex-1" value={editingDiv.name}
                    onChange={e => setEditingDiv(d => d ? { ...d, name: e.target.value } : d)} />
                  <input className="input-field text-sm flex-1" value={editingDiv.description || ''}
                    onChange={e => setEditingDiv(d => d ? { ...d, description: e.target.value } : d)} />
                  <input type="color" className="w-8 h-8 rounded cursor-pointer"
                    value={editingDiv.color}
                    onChange={e => setEditingDiv(d => d ? { ...d, color: e.target.value } : d)} />
                  <button className="btn-primary text-xs px-3 py-1.5"
                    onClick={() => updateDiv.mutate(div)}>Save</button>
                  <button className="btn-ghost text-xs px-3 py-1.5"
                    onClick={() => setEditingDiv(null)}>Cancel</button>
                </div>
              ) : (
                <>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>{div.name}</p>
                    {div.description && (
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{div.description}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => { setExpandedDiv(expandedDiv === div.id ? null : div.id); setExpandedCat(null) }}
                      className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg transition-colors"
                      style={{ color: 'var(--text-muted)', background: 'var(--bg-overlay)' }}>
                      <Tag size={11} />
                      Categories
                      {expandedDiv === div.id ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                    </button>
                    <button onClick={() => setEditingDiv({ ...div })}
                      className="p-1.5 rounded-lg hover:bg-white/10 transition-colors"
                      style={{ color: 'var(--text-muted)' }}><Pencil size={13} /></button>
                    <button onClick={() => { if (confirm(`Delete division "${div.name}"?`)) deleteDiv.mutate(div.id) }}
                      className="p-1.5 rounded-lg hover:bg-red-500/20 transition-colors"
                      style={{ color: '#f87171' }}><Trash2 size={13} /></button>
                  </div>
                </>
              )}
            </div>

            {/* Categories panel */}
            {expandedDiv === div.id && (
              <div className="border-t px-5 py-4 space-y-3" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-overlay)' }}>
                {/* Add category form */}
                <div className="flex gap-2 items-end">
                  <input className="input-field text-xs flex-1" placeholder="Category name"
                    value={catForm.name} onChange={e => setCatForm(f => ({ ...f, name: e.target.value }))} />
                  <input className="input-field text-xs flex-1" placeholder="Description (optional)"
                    value={catForm.description} onChange={e => setCatForm(f => ({ ...f, description: e.target.value }))} />
                  <input type="color" className="w-8 h-8 rounded cursor-pointer border"
                    style={{ borderColor: 'var(--border)' }}
                    value={catForm.color} onChange={e => setCatForm(f => ({ ...f, color: e.target.value }))} />
                  <button className="btn-primary text-xs px-3 py-1.5 flex items-center gap-1"
                    disabled={!catForm.name || createCat.isLoading}
                    onClick={() => createCat.mutate()}>
                    {createCat.isLoading ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
                    Add
                  </button>
                </div>

                {/* Category list */}
                <div className="space-y-2">
                  {(categories as DocumentCategory[]).length === 0 && (
                    <p className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>No categories yet. Add one above.</p>
                  )}
                  {(categories as DocumentCategory[]).map(cat => (
                    <div key={cat.id}>
                      <div className="flex items-center gap-2 px-3 py-2 rounded-lg"
                        style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                        <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: cat.color }} />
                        {editingCat?.id === cat.id ? (
                          <div className="flex gap-2 flex-1 items-center">
                            <input className="input-field text-xs flex-1" value={editingCat.name}
                              onChange={e => setEditingCat(c => c ? { ...c, name: e.target.value } : c)} />
                            <input type="color" className="w-7 h-7 rounded cursor-pointer"
                              value={editingCat.color}
                              onChange={e => setEditingCat(c => c ? { ...c, color: e.target.value } : c)} />
                            <button className="btn-primary text-xs px-2 py-1"
                              onClick={() => updateCat.mutate(cat)}>Save</button>
                            <button className="btn-ghost text-xs px-2 py-1"
                              onClick={() => setEditingCat(null)}>Cancel</button>
                          </div>
                        ) : (
                          <>
                            <span className="flex-1 text-xs font-medium" style={{ color: 'var(--text-primary)' }}>{cat.name}</span>
                            {cat.description && (
                              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{cat.description}</span>
                            )}
                            <button
                              onClick={() => setExpandedCat(expandedCat === cat.id ? null : cat.id)}
                              className="flex items-center gap-1 text-xs px-2 py-1 rounded transition-colors"
                              style={{ color: 'var(--text-muted)', background: 'var(--bg-overlay)' }}>
                              <Tag size={9} />
                              Sub
                              {expandedCat === cat.id ? <ChevronDown size={9} /> : <ChevronRight size={9} />}
                            </button>
                            <button onClick={() => setEditingCat({ ...cat })}
                              className="p-1 rounded hover:bg-white/10 transition-colors"
                              style={{ color: 'var(--text-muted)' }}><Pencil size={11} /></button>
                            <button onClick={() => { if (confirm(`Delete "${cat.name}"?`)) deleteCat.mutate(cat.id) }}
                              className="p-1 rounded hover:bg-red-500/20 transition-colors"
                              style={{ color: '#f87171' }}><Trash2 size={11} /></button>
                          </>
                        )}
                      </div>
                      {/* Sub-category panel */}
                      {expandedCat === cat.id && (
                        <SubCategoryPanel categoryId={cat.id} categoryColor={cat.color} />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ))}
        {(divisions as Division[]).length === 0 && (
          <p className="text-sm text-center py-8" style={{ color: 'var(--text-muted)' }}>
            No divisions yet. Create one above to start organizing documents.
          </p>
        )}
      </div>
    </div>
  )
}

// ─── AI Backends Panel ────────────────────────────────────────────────────────
type Backend = 'ollama' | 'vllm' | 'anythingllm' | 'localai' | 'lmstudio' | 'llamacpp'

const BACKEND_LABELS: Record<Backend, string> = {
  ollama:      'Ollama',
  vllm:        'vLLM',
  anythingllm: 'AnythingLLM',
  localai:     'LocalAI',
  lmstudio:    'LM Studio',
  llamacpp:    'llama.cpp',
}

const BACKEND_COLORS: Record<Backend, string> = {
  ollama:      'var(--accent)',
  vllm:        '#6366f1',
  anythingllm: '#f59e0b',
  localai:     '#0ea5e9',
  lmstudio:    '#e11d48',
  llamacpp:    '#ea580c',
}

function BackendToggle({
  label, description, value, onChange, disabled,
}: {
  label: string; description: string
  value: Backend; onChange: (v: Backend) => void; disabled?: boolean
}) {
  const allBackends: Backend[] = ['ollama', 'vllm', 'anythingllm', 'localai', 'lmstudio', 'llamacpp']
  return (
    <div className="flex flex-col gap-2 py-4 border-b last:border-0" style={{ borderColor: 'var(--border-subtle)' }}>
      <div>
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{label}</p>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{description}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg" style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border-subtle)' }}>
        {allBackends.map(opt => (
          <button
            key={opt}
            disabled={disabled}
            onClick={() => onChange(opt)}
            className="px-3 py-1.5 rounded-md text-xs font-semibold transition-all"
            style={value === opt
              ? { background: BACKEND_COLORS[opt], color: '#fff' }
              : { color: 'var(--text-muted)' }}
          >
            {BACKEND_LABELS[opt]}
          </button>
        ))}
      </div>
    </div>
  )
}

// ─── ModelSelect — URL + Fetch button → dropdown ─────────────────────────────
function ModelSelect({
  label, value, onChange, host, apiKey, backend, placeholder, hint, staticOptions,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  host: string
  apiKey?: string
  backend: string
  placeholder: string
  hint?: string
  staticOptions?: string[]
}) {
  const [models, setModels] = useState<string[]>(staticOptions ?? [])
  const [fetching, setFetching] = useState(false)
  const [fetchErr, setFetchErr] = useState('')
  const [manual, setManual] = useState(false)

  // Sync when staticOptions changes (e.g. after model-status query resolves)
  useEffect(() => {
    if (staticOptions && staticOptions.length > 0) {
      setModels(staticOptions)
      setManual(false)
    }
  }, [staticOptions?.join(',')])

  const handleFetch = async () => {
    const trimmedHost = host.trim()
    if (!trimmedHost) { setFetchErr('Enter the host URL first'); return }
    setFetching(true)
    setFetchErr('')
    try {
      const res = await settingsApi.fetchModels({ url: trimmedHost, backend, api_key: apiKey })
      const serverList: string[] = res.data.models ?? []
      // Merge server list with static options — static list is the ground truth for
      // backends like llama.cpp that only expose the currently-loaded model via /v1/models.
      const merged = Array.from(new Set([...(staticOptions ?? []), ...serverList]))
      setModels(merged.length > 0 ? merged : serverList)
      setManual(merged.length === 0)
      if (serverList.length === 0 && (staticOptions ?? []).length === 0)
        setFetchErr('No models returned — server may be empty')
    } catch (e: any) {
      setFetchErr(e.response?.data?.detail || 'Could not reach server')
      // On fetch error keep the static options visible
      if ((staticOptions ?? []).length === 0) setManual(true)
    } finally {
      setFetching(false)
    }
  }

  const showDropdown = models.length > 0 && !manual
  const inputStyle = { background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <label className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>{label}</label>
        {/* Hide the fetch button when static options already cover all installed models */}
        {(staticOptions ?? []).length === 0 && (
          <button
            type="button"
            onClick={handleFetch}
            disabled={fetching}
            className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium transition-all"
            style={{
              background: 'var(--bg-overlay)', color: 'var(--accent)',
              border: '1px solid var(--border)', opacity: fetching ? 0.6 : 1,
            }}
          >
            {fetching ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />}
            {models.length > 0 ? 'Refresh' : 'Fetch models'}
          </button>
        )}
      </div>
      {showDropdown ? (
        <select
          value={value}
          onChange={e => {
            if (e.target.value === '__manual') { setManual(true); onChange('') }
            else onChange(e.target.value)
          }}
          className="w-full px-3 py-2 rounded-lg text-sm font-mono"
          style={inputStyle}
        >
          <option value="">Select a model…</option>
          {models.map(m => <option key={m} value={m}>{m}</option>)}
          <option value="__manual">— Enter manually —</option>
        </select>
      ) : (
        <input
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full px-3 py-2 rounded-lg text-sm font-mono"
          style={inputStyle}
        />
      )}
      {fetchErr && <p className="text-xs mt-1" style={{ color: 'var(--danger)' }}><AlertCircle size={10} className="inline mr-1" />{fetchErr}</p>}
      {hint && !fetchErr && <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{hint}</p>}
    </div>
  )
}

function AiBackendsPanel() {
  const { settings, setSettings, loaded } = useSettingsStore()
  const token = useAuthStore(s => s.accessToken)
  const qc = useQueryClient()
  const BASE_URL = (import.meta.env.VITE_API_URL as string) || ''

  const buildForm = (s: typeof settings) => ({
    chat_backend: (s.chat_backend || 'ollama') as Backend,
    embedding_backend: (s.embedding_backend || 'ollama') as Backend,
    correction_backend: (s.correction_backend || 'ollama') as Backend,
    vllm_host: s.vllm_host || '',
    vllm_chat_model: s.vllm_chat_model || '',
    vllm_embedding_model: s.vllm_embedding_model || '',
    anythingllm_host: s.anythingllm_host || '',
    anythingllm_api_key: s.anythingllm_api_key || '',
    anythingllm_chat_model: s.anythingllm_chat_model || '',
    anythingllm_embedding_model: s.anythingllm_embedding_model || '',
    localai_host: s.localai_host || '',
    localai_api_key: s.localai_api_key || '',
    localai_chat_model: s.localai_chat_model || '',
    localai_embedding_model: s.localai_embedding_model || '',
    lmstudio_host: s.lmstudio_host || '',
    lmstudio_api_key: s.lmstudio_api_key || '',
    lmstudio_chat_model: s.lmstudio_chat_model || '',
    lmstudio_embedding_model: s.lmstudio_embedding_model || '',
    llamacpp_host: s.llamacpp_host || '',
    llamacpp_chat_model: s.llamacpp_chat_model || '',
    llamacpp_embedding_model: s.llamacpp_embedding_model || '',
    default_model: s.default_model || '',
    embedding_model: s.embedding_model || '',
    chunk_size: s.chunk_size || 500,
    chunk_overlap: s.chunk_overlap || 50,
    llm_context_size: s.llm_context_size || 4096,
    // Text Corrector dedicated backend
    text_correction_enabled: s.text_correction_enabled ?? false,
    text_correction_backend: (s.text_correction_backend || 'ollama') as Backend,
    text_correction_model: s.text_correction_model || '',
    text_correction_host: s.text_correction_host || '',
    text_correction_api_key: s.text_correction_api_key || '',
    // Ollama connection
    ollama_host: (s as any).ollama_host || '',
    ollama_embed_host: (s as any).ollama_embed_host || '',
    // HuggingFace
    hf_token: '',
    // Upload
    max_upload_size_mb: (s as any).max_upload_size_mb || 100,
    // Vision / OCR
    vision_ocr_engine: (s as any).vision_ocr_engine || '',
    qwen_vl_model: (s as any).qwen_vl_model || '',
    mistral_api_key: '',
    mistral_ocr_model: (s as any).mistral_ocr_model || '',
    mistral_vision_model: (s as any).mistral_vision_model || '',
    // OCR microservice URLs
    easyocr_service_url: (s as any).easyocr_service_url || '',
    tesseract_service_url: (s as any).tesseract_service_url || '',
    surya_service_url: (s as any).surya_service_url || '',
    doctr_service_url: (s as any).doctr_service_url || '',
    mineru_service_url: (s as any).mineru_service_url || '',
    docling_service_url: (s as any).docling_service_url || '',
    pandoc_service_url: (s as any).pandoc_service_url || '',
  })

  const [form, setForm] = useState(() => buildForm(settings))

  // Re-sync form when fresh settings arrive from the server after mount
  useEffect(() => {
    if (loaded) setForm(buildForm(settings))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])
  const [saving, setSaving] = useState(false)
  const [vllmStatus, setVllmStatus] = useState<{ running: boolean; models: string[]; error?: string } | null>(null)
  const [checking, setChecking] = useState(false)

  const { data: installed = [], refetch: refetchInstalled } = useQuery(
    'admin-models-installed',
    () => modelsApi.installed().then((r: any) => r.data.models),
    { staleTime: 30000 }
  )
  const chatModels = installed
  const embeddingModels = installed

  const { data: modelStatus } = useQuery(
    'admin-model-status',
    () => settingsApi.getModelStatus().then((r: any) => r.data),
    { staleTime: 30000, retry: false }
  )
  // Strip .gguf extension — llama.cpp server uses bare filename as model ID
  const llamacppInstalledModels: string[] = (modelStatus?.llamacpp?.installed_files ?? [])
    .map((f: string) => f.replace(/\.gguf$/i, ''))

  const [pullModelName, setPullModelName] = useState('')
  const [pulling, setPulling] = useState(false)
  const [pullStatus, setPullStatus] = useState('')
  const [pullPercent, setPullPercent] = useState(0)
  const [pullError, setPullError] = useState('')

  // ── Ollama Embed (dedicated embedding Ollama) ────────────────────────────
  const { data: embedOllamaData, refetch: refetchEmbedInstalled } = useQuery(
    'admin-models-embed-installed',
    () => modelsApi.installedEmbed().then((r: any) => r.data),
    { staleTime: 30000, retry: false, enabled: !!(settings as any).ollama_embed_host }
  )
  const embedOllamaInstalled: any[] = embedOllamaData?.models ?? []
  const embedOllamaAvailable: boolean = embedOllamaData?.available ?? false

  // Hub: fetch recommended embedding-only models for the embed Ollama tab
  const { data: embedHubModels = [] } = useQuery(
    'admin-embed-hub-models',
    () => modelsApi.recommended('embedding').then((r: any) => r.data.models ?? []),
    { staleTime: 60000, retry: false, enabled: !!(settings as any).ollama_embed_host }
  )

  const [pullEmbedName, setPullEmbedName] = useState('')
  const [pullingEmbed, setPullingEmbed] = useState(false)
  const [pullEmbedStatus, setPullEmbedStatus] = useState('')
  const [pullEmbedPercent, setPullEmbedPercent] = useState(0)
  const [pullEmbedError, setPullEmbedError] = useState('')

  const handlePullEmbed = async (modelName?: string) => {
    const mName = (modelName ?? pullEmbedName).trim()
    if (!mName) return
    setPullingEmbed(true)
    setPullEmbedStatus('Starting...')
    setPullEmbedPercent(0)
    setPullEmbedError('')
    try {
      const response = await fetch(
        `${BASE_URL}/models/pull?model_name=${encodeURIComponent(mName)}&target=embedding`,
        { method: 'POST', headers: { Authorization: `Bearer ${token}` } }
      )
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const text = decoder.decode(value)
        for (const line of text.split('\n')) {
          if (!line.startsWith('data: ')) continue
          try {
            const data = JSON.parse(line.slice(6))
            if (data.type === 'progress') {
              setPullEmbedStatus(data.status || '')
              setPullEmbedPercent(data.percent || 0)
              if (data.done) {
                toast.success(`${mName} installed in Embedding Ollama!`)
                refetchEmbedInstalled()
                setPullingEmbed(false)
                setPullEmbedName('')
              }
            } else if (data.type === 'error') {
              setPullEmbedError(data.message)
              toast.error(`Failed: ${data.message}`)
              setPullingEmbed(false)
            }
          } catch { /* ignore */ }
        }
      }
    } catch (err: any) {
      setPullEmbedError(err.message)
      toast.error(`Failed to pull ${mName} to Embedding Ollama`)
      setPullingEmbed(false)
    }
  }

  const handlePull = async () => {
    const mName = pullModelName.trim()
    if (!mName) return
    setPulling(true)
    setPullStatus('Starting...')
    setPullPercent(0)
    setPullError('')

    try {
      const response = await fetch(`${BASE_URL}/models/pull?model_name=${encodeURIComponent(mName)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const text = decoder.decode(value)
        for (const line of text.split('\\n')) {
          if (!line.startsWith('data: ')) continue
          try {
            const data = JSON.parse(line.slice(6))
            if (data.type === 'progress') {
              setPullStatus(data.status || '')
              setPullPercent(data.percent || 0)
              if (data.done) {
                toast.success(`${mName} installed!`)
                refetchInstalled()
                setPulling(false)
                setPullModelName('')
              }
            } else if (data.type === 'error') {
              setPullError(data.message)
              toast.error(`Failed: ${data.message}`)
              setPulling(false)
            }
          } catch { /* ignore */ }
        }
      }
    } catch (err: any) {
      setPullError(err.message)
      toast.error(`Failed to pull ${mName}`)
      setPulling(false)
    }
  }

  const checkStatus = async () => {
    setChecking(true)
    try {
      const res = await vllmApi.status()
      setVllmStatus(res.data)
    } catch {
      setVllmStatus({ running: false, models: [], error: 'Request failed' })
    } finally {
      setChecking(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const res = await settingsApi.update({
        chat_backend: form.chat_backend,
        embedding_backend: form.embedding_backend,
        correction_backend: form.correction_backend,
        vllm_host: form.vllm_host.trim() || null,
        vllm_chat_model: form.vllm_chat_model.trim() || null,
        vllm_embedding_model: form.vllm_embedding_model.trim() || null,
        anythingllm_host: form.anythingllm_host.trim() || null,
        anythingllm_api_key: form.anythingllm_api_key.trim() || null,
        anythingllm_chat_model: form.anythingllm_chat_model.trim() || null,
        anythingllm_embedding_model: form.anythingllm_embedding_model.trim() || null,
        localai_host: form.localai_host.trim() || null,
        localai_api_key: form.localai_api_key.trim() || null,
        localai_chat_model: form.localai_chat_model.trim() || null,
        localai_embedding_model: form.localai_embedding_model.trim() || null,
        lmstudio_host: form.lmstudio_host.trim() || null,
        lmstudio_api_key: form.lmstudio_api_key.trim() || null,
        lmstudio_chat_model: form.lmstudio_chat_model.trim() || null,
        lmstudio_embedding_model: form.lmstudio_embedding_model.trim() || null,
        llamacpp_host: form.llamacpp_host.trim() || null,
        llamacpp_chat_model: form.llamacpp_chat_model.trim() || null,
        llamacpp_embedding_model: form.llamacpp_embedding_model.trim() || null,
        text_correction_enabled: form.text_correction_enabled,
        text_correction_backend: form.text_correction_backend,
        text_correction_model: form.text_correction_model.trim() || null,
        text_correction_host: form.text_correction_host.trim() || null,
        text_correction_api_key: form.text_correction_api_key.trim() || null,
        default_model: form.default_model.trim() || undefined,
        embedding_model: form.embedding_model.trim() || undefined,
        chunk_size: form.chunk_size,
        chunk_overlap: form.chunk_overlap,
        llm_context_size: form.llm_context_size,
        // Ollama connection
        ollama_host: form.ollama_host.trim() || null,
        ollama_embed_host: form.ollama_embed_host.trim() || null,
        // HuggingFace (only send if user typed something)
        ...(form.hf_token.trim() ? { hf_token: form.hf_token.trim() } : {}),
        // Upload
        max_upload_size_mb: form.max_upload_size_mb,
        // Vision / OCR
        vision_ocr_engine: form.vision_ocr_engine.trim() || null,
        qwen_vl_model: form.qwen_vl_model.trim() || null,
        ...(form.mistral_api_key.trim() ? { mistral_api_key: form.mistral_api_key.trim() } : {}),
        mistral_ocr_model: form.mistral_ocr_model.trim() || null,
        mistral_vision_model: form.mistral_vision_model.trim() || null,
        // OCR microservice URLs
        easyocr_service_url: form.easyocr_service_url.trim() || null,
        tesseract_service_url: form.tesseract_service_url.trim() || null,
        surya_service_url: form.surya_service_url.trim() || null,
        doctr_service_url: form.doctr_service_url.trim() || null,
        mineru_service_url: form.mineru_service_url.trim() || null,
        docling_service_url: form.docling_service_url.trim() || null,
        pandoc_service_url: form.pandoc_service_url.trim() || null,
      } as any)
      setSettings(res.data)
      toast.success('AI backend settings saved')
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to save settings')
    } finally {
      setSaving(false)
    }
  }

  // Only the three always-active backends. text_correction_backend is only active
  // when text_correction_enabled is true — exclude it from the base keys so that
  // a stale saved backend value doesn't show a backend config section unexpectedly.
  const _fnKeys = ['chat_backend', 'embedding_backend', 'correction_backend']
  const _checkBackend = (b: string) =>
    _fnKeys.some(k => (form as any)[k] === b) ||
    (form.text_correction_enabled && form.text_correction_backend === b)
  const anyVllm        = _checkBackend('vllm')
  const anyOllama      = _checkBackend('ollama')
  const anyAnythingLlm = _checkBackend('anythingllm')
  const anyLocalAi     = _checkBackend('localai')
  const anyLmStudio    = _checkBackend('lmstudio')
  const anyLlamaCpp    = _checkBackend('llamacpp')
  
  const availableVllmModels = vllmStatus?.models || []
  const chatSelectValue = form.vllm_chat_model && availableVllmModels.includes(form.vllm_chat_model)
    ? form.vllm_chat_model
    : form.vllm_chat_model ? '__custom' : ''
  const embeddingSelectValue = form.vllm_embedding_model && availableVllmModels.includes(form.vllm_embedding_model)
    ? form.vllm_embedding_model
    : form.vllm_embedding_model ? '__custom' : ''

  useEffect(() => {
    if (anyVllm) {
      checkStatus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyVllm])

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              AI Backends
            </h2>
            <p className="text-sm mt-1" style={{ color: 'var(--text-muted)' }}>
              Choose which inference engine handles each AI function. Mix and match:
              <strong style={{ color: 'var(--text-secondary)' }}> Ollama</strong> (local, no GPU required) ·
              <strong style={{ color: 'var(--text-secondary)' }}> vLLM</strong> (GPU, HuggingFace models) ·
              <strong style={{ color: 'var(--text-secondary)' }}> LocalAI</strong> (Docker, GGUF models) ·
              <strong style={{ color: 'var(--text-secondary)' }}> llama.cpp</strong> (lightweight, CPU/GPU) ·
              <strong style={{ color: 'var(--text-secondary)' }}> LM Studio</strong> (desktop app) ·
              <strong style={{ color: 'var(--text-secondary)' }}> AnythingLLM</strong> (workspace router)
            </p>
          </div>
          <a href="/setup"
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium flex-shrink-0 ml-4 transition-all hover:opacity-80"
            style={{ background: 'var(--accent)15', color: 'var(--accent)', border: '1px solid var(--accent)30' }}>
            <Cpu size={12} />
            Setup Wizard
          </a>
        </div>
      </div>

      {/* Function → Backend mapping */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <h3 className="text-sm font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>Function Assignment</h3>
        <p className="text-xs mb-4" style={{ color: 'var(--text-muted)' }}>
          Each function can independently use any backend. Mix and match based on your hardware.
        </p>
        <BackendToggle
          label="Chat & RAG"
          description="Handles all conversational AI and document Q&A responses."
          value={form.chat_backend}
          onChange={v => setForm(f => ({ ...f, chat_backend: v }))}
        />
        <BackendToggle
          label="Embedding"
          description="Converts document chunks and queries into vectors for semantic search."
          value={form.embedding_backend}
          onChange={v => setForm(f => ({ ...f, embedding_backend: v }))}
        />
        <BackendToggle
          label="OCR Correction (Stage 4)"
          description="LLM pass to fix OCR character errors in scanned documents. Only runs when correction is enabled."
          value={form.correction_backend}
          onChange={v => setForm(f => ({ ...f, correction_backend: v }))}
        />
      </div>

      {/* Text Corrector dedicated backend */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Text Corrector Backend
            </h3>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Dedicated backend for the Text Corrector feature. Completely independent from the
              document-indexing correction backend — point it at a different model if needed.
            </p>
          </div>
          {/* Enable toggle */}
          <button
            onClick={() => setForm(f => ({ ...f, text_correction_enabled: !f.text_correction_enabled }))}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex-shrink-0 ml-4"
            style={{
              background: form.text_correction_enabled ? 'var(--accent)20' : 'var(--bg-overlay)',
              color: form.text_correction_enabled ? 'var(--accent)' : 'var(--text-muted)',
              border: `1px solid ${form.text_correction_enabled ? 'var(--accent)40' : 'var(--border)'}`,
            }}>
            <span className={`w-2 h-2 rounded-full ${form.text_correction_enabled ? 'bg-green-400' : 'bg-gray-500'}`} />
            {form.text_correction_enabled ? 'Enabled' : 'Disabled'}
          </button>
        </div>

        {form.text_correction_enabled && (
          <div className="space-y-4">
            <BackendToggle
              label="Text Corrector Engine"
              description="Which backend processes LLM correction for the Text Corrector feature."
              value={form.text_correction_backend}
              onChange={v => setForm(f => ({ ...f, text_correction_backend: v }))}
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
              <ModelSelect
                label="Model Name"
                value={form.text_correction_model}
                onChange={v => setForm(f => ({ ...f, text_correction_model: v }))}
                host={form.text_correction_host || form.ollama_host || 'http://host.docker.internal:11434'}
                apiKey={form.text_correction_api_key}
                backend={form.text_correction_backend}
                placeholder={form.text_correction_backend === 'ollama' ? 'e.g. llama3.2' : 'e.g. mistral-7b-instruct'}
                hint="Overrides the per-backend model for text correction only. Leave blank to use the backend default."
              />
              {form.text_correction_backend !== 'ollama' && (
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                    Host URL
                  </label>
                  <input
                    type="text"
                    value={form.text_correction_host}
                    onChange={e => setForm(f => ({ ...f, text_correction_host: e.target.value }))}
                    placeholder="http://host:port"
                    className="w-full px-3 py-2 rounded-lg text-sm"
                    style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
                  />
                  <p className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>
                    Overrides the shared backend host for text correction. Falls back to the shared host if blank.
                  </p>
                </div>
              )}
              {['anythingllm', 'localai', 'lmstudio'].includes(form.text_correction_backend) && (
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                    API Key <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span>
                  </label>
                  <input
                    type="password"
                    value={form.text_correction_api_key}
                    onChange={e => setForm(f => ({ ...f, text_correction_api_key: e.target.value }))}
                    placeholder="sk-…"
                    className="w-full px-3 py-2 rounded-lg text-sm"
                    style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Advanced AI Settings */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <h3 className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>Vector Index & Context Settings</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Chunk Size <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(tokens)</span>
            </label>
            <input
              type="number"
              value={form.chunk_size}
              onChange={e => setForm(f => ({ ...f, chunk_size: parseInt(e.target.value) || 500 }))}
              className="w-full px-3 py-2 rounded-lg text-sm"
              style={{
                background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                border: '1px solid var(--border)', outline: 'none',
              }}
            />
            <p className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>Max tokens per document chunk.</p>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Chunk Overlap <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(tokens)</span>
            </label>
            <input
              type="number"
              value={form.chunk_overlap}
              onChange={e => setForm(f => ({ ...f, chunk_overlap: parseInt(e.target.value) || 50 }))}
              className="w-full px-3 py-2 rounded-lg text-sm"
              style={{
                background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                border: '1px solid var(--border)', outline: 'none',
              }}
            />
            <p className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>Overlap to preserve context across chunks.</p>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              LLM Context Size <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(tokens)</span>
            </label>
            <input
              type="number"
              value={form.llm_context_size}
              onChange={e => setForm(f => ({ ...f, llm_context_size: parseInt(e.target.value) || 4096 }))}
              className="w-full px-3 py-2 rounded-lg text-sm"
              style={{
                background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                border: '1px solid var(--border)', outline: 'none',
              }}
            />
            <p className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>Max context window for the Chat LLM.</p>
          </div>
        </div>
      </div>

      {/* Ollama Local Config */}
      {anyOllama && (
        <div className="rounded-xl p-6 elevated" style={{ border: '1px solid rgba(52, 211, 153, 0.4)' }}>
          <div className="flex items-center gap-2 mb-4">
            <Database size={16} style={{ color: '#34d399' }} />
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Ollama Local Configuration</h3>
          </div>

          <div className="space-y-4">
            {(form.chat_backend === 'ollama' || form.correction_backend === 'ollama') && (
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Default Chat / Correction Model
                </label>
                <select
                  value={form.default_model}
                  onChange={e => setForm(f => ({ ...f, default_model: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg text-sm"
                  style={{
                    background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                    border: '1px solid var(--border)', outline: 'none',
                  }}
                >
                  <option value="">Select an installed chat model</option>
                  {chatModels.map((model: any) => (
                    <option key={model.name} value={model.name}>{model.display_name} ({model.name})</option>
                  ))}
                </select>
              </div>
            )}

            {form.embedding_backend === 'ollama' && (
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Embedding Model
                </label>
                <select
                  value={form.embedding_model}
                  onChange={async e => {
                    const val = e.target.value
                    setForm(f => ({ ...f, embedding_model: val }))
                    if (val) {
                      try {
                        const res = await api.get(`/models/defaults/${encodeURIComponent(val)}`)
                        const maxContext = res.data.max_chunk_size
                        if (maxContext) {
                          setForm(f => ({ ...f, chunk_size: f.chunk_size > maxContext ? maxContext : f.chunk_size }))
                        }
                      } catch { /* ignore */ }
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg text-sm"
                  style={{
                    background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                    border: '1px solid var(--border)', outline: 'none',
                  }}
                >
                  <option value="">Select an installed embedding model</option>
                  {embeddingModels.map((model: any) => (
                    <option key={model.name} value={model.name}>{model.display_name} ({model.name})</option>
                  ))}
                </select>
              </div>
            )}

            {/* Pull Model section */}
            <div className="pt-2 border-t mt-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <label className="block text-xs font-semibold mb-1.5 mt-2" style={{ color: 'var(--text-secondary)' }}>
                Fetch and Install Locally
              </label>
              <div className="flex gap-2">
                <input
                  value={pullModelName}
                  onChange={e => setPullModelName(e.target.value)}
                  placeholder="e.g. llama3.2"
                  className="flex-1 px-3 py-2 rounded-lg text-sm"
                  disabled={pulling}
                  style={{
                    background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                    border: '1px solid var(--border)', outline: 'none',
                  }}
                />
                <button
                  onClick={handlePull}
                  disabled={pulling || !pullModelName.trim()}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-all flex-shrink-0"
                  style={{ background: 'var(--accent)', color: '#fff', opacity: (pulling || !pullModelName.trim()) ? 0.7 : 1 }}
                >
                  {pulling ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                  Fetch
                </button>
              </div>
              
              {pulling && (
                <div className="mt-3 space-y-1">
                  <div className="flex items-center justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
                    <span className="truncate">{pullStatus}</span>
                    <span>{pullPercent > 0 ? `${pullPercent}%` : ''}</span>
                  </div>
                  <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-overlay)' }}>
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(pullPercent, 2)}%`,
                        background: 'var(--accent)',
                      }}
                    />
                  </div>
                </div>
              )}
              {pullError && (
                <p className="text-xs mt-1" style={{ color: 'var(--danger)' }}>
                  <AlertCircle size={10} className="inline mr-1" />{pullError}
                </p>
              )}
            </div>

          </div>
        </div>
      )}

      {/* ── Ollama Connection URLs ─────────────────────────────────── */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid rgba(52,211,153,0.3)' }}>
        <div className="flex items-center gap-2 mb-4">
          <Globe size={16} style={{ color: '#34d399' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Ollama Connection</h3>
        </div>
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Ollama Host URL
            </label>
            <input
              value={form.ollama_host}
              onChange={e => setForm(f => ({ ...f, ollama_host: e.target.value }))}
              placeholder="http://host.docker.internal:11434"
              className="w-full px-3 py-2 rounded-lg text-sm"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
            />
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
              Overrides OLLAMA_HOST in .env. Leave blank to use the env value.
            </p>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Embedding Host URL <span className="font-normal" style={{ color: 'var(--text-muted)' }}>(optional — separate Ollama for embeddings)</span>
            </label>
            <input
              value={form.ollama_embed_host}
              onChange={e => setForm(f => ({ ...f, ollama_embed_host: e.target.value }))}
              placeholder="http://host.docker.internal:11435"
              className="w-full px-3 py-2 rounded-lg text-sm"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
            />
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
              Falls back to Ollama Host if blank. Useful when running a dedicated embedding instance.
            </p>
          </div>
        </div>
      </div>

      {/* ── Upload & Token Settings ─────────────────────────────────── */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <div className="flex items-center gap-2 mb-4">
          <Lock size={16} style={{ color: '#a78bfa' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Tokens & Upload Limits</h3>
        </div>
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              HuggingFace Token
              {(settings as any).hf_token_set && (
                <span className="ml-2 text-xs font-normal px-1.5 py-0.5 rounded" style={{ background: 'rgba(52,211,153,0.15)', color: '#34d399' }}>● set</span>
              )}
            </label>
            <input
              type="password"
              value={form.hf_token}
              onChange={e => setForm(f => ({ ...f, hf_token: e.target.value }))}
              placeholder={(settings as any).hf_token_set ? '••••••••  (leave blank to keep current)' : 'hf_…'}
              className="w-full px-3 py-2 rounded-lg text-sm"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
            />
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>Required for gated HuggingFace models (Llama 3, Mistral, Gemma).</p>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Max Upload Size (MB)
            </label>
            <input
              type="number"
              min={1}
              max={10240}
              value={form.max_upload_size_mb}
              onChange={e => setForm(f => ({ ...f, max_upload_size_mb: Number(e.target.value) }))}
              className="w-48 px-3 py-2 rounded-lg text-sm"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
            />
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>Maximum file size per upload. Default: 100 MB. Max: 10240 MB.</p>
          </div>
        </div>
      </div>

      {/* ── Vision / OCR Settings ───────────────────────────────────── */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <div className="flex items-center gap-2 mb-4">
          <ScanText size={16} style={{ color: '#f59e0b' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Vision / OCR Settings</h3>
        </div>
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Vision OCR Engine</label>
            <select
              value={form.vision_ocr_engine}
              onChange={e => setForm(f => ({ ...f, vision_ocr_engine: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg text-sm"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
            >
              <option value="">Use env default</option>
              {['docling','surya','easyocr','tesseract','doctr','qwen_vl','mistral'].map(e => (
                <option key={e} value={e}>{e}</option>
              ))}
            </select>
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>Engine used for image/PDF OCR. Overrides VISION_OCR_ENGINE in .env.</p>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Qwen-VL Model <span className="font-normal" style={{ color: 'var(--text-muted)' }}>(Ollama)</span></label>
            <input
              value={form.qwen_vl_model}
              onChange={e => setForm(f => ({ ...f, qwen_vl_model: e.target.value }))}
              placeholder="qwen2.5vl:7b"
              className="w-full px-3 py-2 rounded-lg text-sm"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
            />
          </div>
          <div className="pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <p className="text-xs font-semibold mb-3" style={{ color: 'var(--text-secondary)' }}>MISTRAL OCR</p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Mistral API Key
                  {(settings as any).mistral_api_key_set && (
                    <span className="ml-2 text-xs font-normal px-1.5 py-0.5 rounded" style={{ background: 'rgba(52,211,153,0.15)', color: '#34d399' }}>● set</span>
                  )}
                </label>
                <input
                  type="password"
                  value={form.mistral_api_key}
                  onChange={e => setForm(f => ({ ...f, mistral_api_key: e.target.value }))}
                  placeholder={(settings as any).mistral_api_key_set ? '••••••••  (leave blank to keep current)' : 'Enter Mistral API key…'}
                  className="w-full px-3 py-2 rounded-lg text-sm"
                  style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>OCR Model</label>
                  <input
                    value={form.mistral_ocr_model}
                    onChange={e => setForm(f => ({ ...f, mistral_ocr_model: e.target.value }))}
                    placeholder="mistral-ocr-latest"
                    className="w-full px-3 py-2 rounded-lg text-sm"
                    style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Vision Model</label>
                  <input
                    value={form.mistral_vision_model}
                    onChange={e => setForm(f => ({ ...f, mistral_vision_model: e.target.value }))}
                    placeholder="pixtral-12b-2409"
                    className="w-full px-3 py-2 rounded-lg text-sm"
                    style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── OCR Microservice URLs ───────────────────────────────────── */}
      <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
        <div className="flex items-center gap-2 mb-4">
          <Link size={16} style={{ color: '#60a5fa' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>OCR Microservice URLs</h3>
          <span className="text-xs ml-1" style={{ color: 'var(--text-muted)' }}>— override .env defaults</span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {([
            ['easyocr_service_url',   'EasyOCR',    'http://svc-easyocr:8000'],
            ['tesseract_service_url', 'Tesseract',  'http://svc-tesseract:8000'],
            ['surya_service_url',     'Surya',      'http://svc-surya:8000'],
            ['doctr_service_url',     'DocTR',      'http://svc-doctr:8000'],
            ['mineru_service_url',    'MinerU',     'http://svc-mineru:8000'],
            ['docling_service_url',   'Docling',    'http://svc-docling:8000'],
            ['pandoc_service_url',    'Pandoc',     'http://svc-pandoc:8000'],
          ] as [string, string, string][]).map(([key, label, placeholder]) => (
            <div key={key}>
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>{label}</label>
              <input
                value={(form as any)[key]}
                onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
                placeholder={placeholder}
                className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
              />
            </div>
          ))}
        </div>
        <p className="text-xs mt-3" style={{ color: 'var(--text-muted)' }}>
          Leave blank to use the env default. Changes take effect immediately without restart.
        </p>
      </div>

      {/* ── Ollama Embed — dedicated embedding Ollama ────────────────────────── */}
      {form.ollama_embed_host && (
        <div className="rounded-xl p-6 elevated" style={{ border: '1px solid rgba(139,92,246,0.4)' }}>
          <div className="flex items-center gap-2 mb-1">
            <Database size={16} style={{ color: '#8b5cf6' }} />
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Ollama Embed — Dedicated Embedding Ollama</h3>
            <span className="text-xs px-2 py-0.5 rounded-full font-semibold ml-1"
              style={{
                background: embedOllamaAvailable ? '#34d39920' : '#f8717120',
                color: embedOllamaAvailable ? '#34d399' : '#f87171',
              }}>
              {embedOllamaAvailable ? '● Online' : '● Offline'}
            </span>
          </div>
          <p className="text-xs mb-4" style={{ color: 'var(--text-muted)' }}>
            Separate Ollama instance for embeddings only (port 11435). Chat requests go to the main Ollama.
            Start with: <code style={{ fontFamily: 'monospace' }}>./docuai.sh start ollama-embed</code>
          </p>

          {/* Installed models */}
          {embedOllamaAvailable && embedOllamaInstalled.length > 0 && (
            <div className="mb-4">
              <p className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>Installed Models</p>
              <div className="space-y-2">
                {embedOllamaInstalled.map((m: any) => {
                  const isCurrentEmbed = form.embedding_model === m.name || form.embedding_model === m.name.split(':')[0]
                  return (
                    <div key={m.name} className="flex items-center justify-between px-3 py-2 rounded-lg"
                      style={{ background: isCurrentEmbed ? '#8b5cf620' : 'var(--bg-overlay)', border: `1px solid ${isCurrentEmbed ? '#8b5cf640' : 'var(--border-subtle)'}` }}>
                      <div>
                        <span className="text-sm font-medium">{m.name}</span>
                        {m.size && <span className="text-xs ml-2" style={{ color: 'var(--text-muted)' }}>{(m.size / 1e9).toFixed(1)} GB</span>}
                      </div>
                      <button
                        onClick={() => setForm(f => ({ ...f, embedding_model: m.name }))}
                        className="text-xs px-2 py-1 rounded-md font-semibold"
                        style={{
                          background: isCurrentEmbed ? '#8b5cf6' : 'var(--bg-overlay)',
                          color: isCurrentEmbed ? '#fff' : 'var(--text-secondary)',
                          border: '1px solid var(--border)',
                        }}>
                        {isCurrentEmbed ? '✓ Embedding' : 'Set as Embedding'}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {embedOllamaAvailable && embedOllamaInstalled.length === 0 && (
            <p className="text-xs mb-4" style={{ color: 'var(--text-muted)' }}>No models installed yet. Pull a model below.</p>
          )}

          {/* Embedding model catalogue — only show models from live Ollama library */}
          {embedHubModels.length > 0 && (
            <div className="mb-4">
              <p className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>Available Embedding Models</p>
              <div className="grid gap-2 md:grid-cols-2">
                {embedHubModels.map((m: any) => {
                  const isInstalled = embedOllamaInstalled.some((i: any) =>
                    i.name === m.name || i.name.split(':')[0] === m.name.split(':')[0]
                  )
                  return (
                    <div key={m.name} className="flex items-start justify-between p-3 rounded-lg"
                      style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border-subtle)' }}>
                      <div className="flex-1 min-w-0 mr-2">
                        <p className="text-xs font-semibold truncate">{m.display_name || m.name}</p>
                        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{m.description?.slice(0, 70)}</p>
                        {m.size_gb && <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{m.size_gb} GB · {m.context_length ?? '—'} ctx</p>}
                      </div>
                      {isInstalled ? (
                        <span className="text-xs px-2 py-0.5 rounded-full flex-shrink-0" style={{ background: '#34d39920', color: '#34d399' }}>Installed</span>
                      ) : (
                        <button
                          onClick={() => handlePullEmbed(m.name)}
                          disabled={pullingEmbed}
                          className="text-xs px-2 py-1 rounded-md font-semibold flex-shrink-0 flex items-center gap-1"
                          style={{ background: '#8b5cf620', color: '#8b5cf6', border: '1px solid #8b5cf640', opacity: pullingEmbed ? 0.6 : 1 }}>
                          <Download size={10} />Install
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Manual pull */}
          <div className="pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <p className="text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Pull Any Embedding Model</p>
            <div className="flex gap-2">
              <input
                value={pullEmbedName}
                onChange={e => setPullEmbedName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handlePullEmbed()}
                placeholder="e.g. nomic-embed-text"
                disabled={pullingEmbed}
                className="flex-1 px-3 py-2 rounded-lg text-sm"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)', outline: 'none' }}
              />
              <button
                onClick={() => handlePullEmbed()}
                disabled={pullingEmbed || !pullEmbedName.trim()}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold flex-shrink-0"
                style={{ background: '#8b5cf6', color: '#fff', opacity: (pullingEmbed || !pullEmbedName.trim()) ? 0.7 : 1 }}>
                {pullingEmbed ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                Pull
              </button>
            </div>
            {pullingEmbed && (
              <div className="mt-2 space-y-1">
                <div className="flex justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
                  <span className="truncate">{pullEmbedStatus}</span>
                  <span>{pullEmbedPercent > 0 ? `${pullEmbedPercent}%` : ''}</span>
                </div>
                <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-overlay)' }}>
                  <div className="h-full rounded-full transition-all duration-300"
                    style={{ width: `${Math.max(pullEmbedPercent, 2)}%`, background: '#8b5cf6' }} />
                </div>
              </div>
            )}
            {pullEmbedError && (
              <p className="text-xs mt-1" style={{ color: 'var(--danger)' }}>
                <AlertCircle size={10} className="inline mr-1" />{pullEmbedError}
              </p>
            )}
          </div>
        </div>
      )}

      {/* vLLM Server Config — only show if any function uses vLLM */}
      {anyVllm && (
        <div className="rounded-xl p-6 elevated" style={{ border: '1px solid rgba(99,102,241,0.4)' }}>
          <div className="flex items-center gap-2 mb-4">
            <Zap size={16} style={{ color: '#6366f1' }} />
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>vLLM Server Configuration</h3>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                vLLM Server URL
              </label>
              <div className="flex gap-2">
                <input
                  value={form.vllm_host}
                  onChange={e => setForm(f => ({ ...f, vllm_host: e.target.value }))}
                  placeholder="http://host.docker.internal:8000"
                  className="flex-1 px-3 py-2 rounded-lg text-sm"
                  style={{
                    background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                    border: '1px solid var(--border)', outline: 'none',
                  }}
                />
                <button
                  onClick={checkStatus}
                  disabled={checking}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-all flex-shrink-0"
                  style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}
                >
                  {checking ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                  Test
                </button>
              </div>
              {vllmStatus && (
                <div className="mt-2 flex items-start gap-2 text-xs p-2 rounded-lg"
                  style={{
                    background: vllmStatus.running ? 'color-mix(in srgb, var(--success) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 10%, transparent)',
                    border: `1px solid ${vllmStatus.running ? 'color-mix(in srgb, var(--success) 30%, transparent)' : 'color-mix(in srgb, var(--danger) 30%, transparent)'}`,
                    color: vllmStatus.running ? 'var(--success)' : 'var(--danger)',
                  }}>
                  {vllmStatus.running
                    ? <CheckCircle size={12} className="flex-shrink-0 mt-0.5" />
                    : <AlertCircle size={12} className="flex-shrink-0 mt-0.5" />
                  }
                  <span>
                    {vllmStatus.running
                      ? `Server online — loaded models: ${vllmStatus.models.join(', ') || 'none'}`
                      : `Server unreachable${vllmStatus.error ? ` (${vllmStatus.error})` : ''}`
                    }
                  </span>
                </div>
              )}
            </div>

            {(form.chat_backend === 'vllm' || form.correction_backend === 'vllm') && (
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Chat / Correction Model <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(HuggingFace model ID)</span>
                </label>
                {availableVllmModels.length > 0 ? (
                  <>
                    <select
                      value={chatSelectValue}
                      onChange={e => {
                        const value = e.target.value
                        if (value === '__custom') {
                          setForm(f => ({ ...f, vllm_chat_model: '' }))
                        } else {
                          setForm(f => ({ ...f, vllm_chat_model: value }))
                        }
                      }}
                      className="w-full px-3 py-2 rounded-lg text-sm"
                      style={{
                        background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                        border: '1px solid var(--border)', outline: 'none',
                      }}
                    >
                      <option value="">Select a loaded vLLM model</option>
                      {availableVllmModels.map(model => (
                        <option key={model} value={model}>{model}</option>
                      ))}
                      <option value="__custom">Enter custom model ID</option>
                    </select>
                    {chatSelectValue === '__custom' && (
                      <input
                        value={form.vllm_chat_model}
                        onChange={e => setForm(f => ({ ...f, vllm_chat_model: e.target.value }))}
                        placeholder="e.g. mistralai/Mistral-7B-Instruct-v0.3"
                        className="w-full mt-3 px-3 py-2 rounded-lg text-sm font-mono"
                        style={{
                          background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                          border: '1px solid var(--border)', outline: 'none',
                        }}
                      />
                    )}
                  </>
                ) : (
                  <input
                    value={form.vllm_chat_model}
                    onChange={e => setForm(f => ({ ...f, vllm_chat_model: e.target.value }))}
                    placeholder="e.g. mistralai/Mistral-7B-Instruct-v0.3"
                    className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                    style={{
                      background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                      border: '1px solid var(--border)', outline: 'none',
                    }}
                  />
                )}
                <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                  Must match the model loaded in your vLLM container. Start vLLM with: <code style={{ color: 'var(--accent)' }}>vllm serve &lt;model-id&gt;</code>
                </p>
              </div>
            )}

            {form.embedding_backend === 'vllm' && (
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Embedding Model <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(HuggingFace model ID)</span>
                </label>
                {availableVllmModels.length > 0 ? (
                  <>
                    <select
                      value={embeddingSelectValue}
                      onChange={e => {
                        const value = e.target.value
                        if (value === '__custom') {
                          setForm(f => ({ ...f, vllm_embedding_model: '' }))
                        } else {
                          setForm(f => ({ ...f, vllm_embedding_model: value }))
                        }
                      }}
                      className="w-full px-3 py-2 rounded-lg text-sm"
                      style={{
                        background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                        border: '1px solid var(--border)', outline: 'none',
                      }}
                    >
                      <option value="">Select a loaded vLLM model</option>
                      {availableVllmModels.map(model => (
                        <option key={model} value={model}>{model}</option>
                      ))}
                      <option value="__custom">Enter custom model ID</option>
                    </select>
                    {embeddingSelectValue === '__custom' && (
                      <input
                        value={form.vllm_embedding_model}
                        onChange={e => setForm(f => ({ ...f, vllm_embedding_model: e.target.value }))}
                        placeholder="e.g. BAAI/bge-large-en-v1.5"
                        className="w-full mt-3 px-3 py-2 rounded-lg text-sm font-mono"
                        style={{
                          background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                          border: '1px solid var(--border)', outline: 'none',
                        }}
                      />
                    )}
                  </>
                ) : (
                  <input
                    value={form.vllm_embedding_model}
                    onChange={e => setForm(f => ({ ...f, vllm_embedding_model: e.target.value }))}
                    placeholder="e.g. BAAI/bge-large-en-v1.5"
                    className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                    style={{
                      background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                      border: '1px solid var(--border)', outline: 'none',
                    }}
                  />
                )}
                <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                  vLLM serves embedding via <code style={{ color: 'var(--accent)' }}>/v1/embeddings</code>. The model must support embedding tasks.
                </p>
              </div>
            )}

            <div className="rounded-lg p-3 text-xs space-y-1" style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}>
              <p className="font-semibold" style={{ color: 'var(--text-secondary)' }}>How to start vLLM (Docker):</p>
              <p><code style={{ color: 'var(--accent)' }}>docker compose --profile vllm up -d</code></p>
              <p className="mt-1">Set <code style={{ color: 'var(--accent)' }}>VLLM_MODEL=your/model-id</code> in <code>.env</code> before starting. The container downloads the model from HuggingFace automatically on first run.</p>
            </div>
          </div>
        </div>
      )}

      {anyAnythingLlm && (
        <div className="p-4 rounded-xl space-y-4" style={{ background: 'color-mix(in srgb, var(--bg-overlay) 50%, transparent)', border: '1px solid var(--border-subtle)' }}>
          <div className="flex items-center gap-2 mb-2">
            <Server size={18} style={{ color: '#f59e0b' }} />
            <h3 className="text-sm font-semibold">AnythingLLM / Generic OpenAI API Configuration</h3>
          </div>
          <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>
            Include the API path prefix in the host URL.
            AnythingLLM: <span style={{ fontFamily: 'monospace' }}>http://localhost:3001/api/openai</span>
            &nbsp;· Generic OpenAI-compatible server: <span style={{ fontFamily: 'monospace' }}>http://server:port/v1</span>
          </p>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Host URL (include API path prefix)
              </label>
              <input
                value={form.anythingllm_host}
                onChange={e => setForm(f => ({ ...f, anythingllm_host: e.target.value }))}
                placeholder="e.g. http://localhost:3001/api/openai"
                className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                style={{
                  background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                  border: '1px solid var(--border)', outline: 'none',
                }}
              />
            </div>
            
            <div>
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                API Key (Optional)
              </label>
              <input
                type="password"
                value={form.anythingllm_api_key}
                onChange={e => setForm(f => ({ ...f, anythingllm_api_key: e.target.value }))}
                placeholder="API Key"
                className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                style={{
                  background: 'var(--bg-overlay)', color: 'var(--text-primary)',
                  border: '1px solid var(--border)', outline: 'none',
                }}
              />
            </div>

            {(form.chat_backend === 'anythingllm' || form.correction_backend === 'anythingllm') && (
              <ModelSelect
                label="Chat / Correction Model"
                value={form.anythingllm_chat_model}
                onChange={v => setForm(f => ({ ...f, anythingllm_chat_model: v }))}
                host={form.anythingllm_host}
                apiKey={form.anythingllm_api_key}
                backend="anythingllm"
                placeholder="e.g. llama3-8b"
              />
            )}

            {form.embedding_backend === 'anythingllm' && (
              <ModelSelect
                label="Embedding Model"
                value={form.anythingllm_embedding_model}
                onChange={v => setForm(f => ({ ...f, anythingllm_embedding_model: v }))}
                host={form.anythingllm_host}
                apiKey={form.anythingllm_api_key}
                backend="anythingllm"
                placeholder="e.g. nomic-embed-text"
              />
            )}
          </div>
        </div>
      )}

      {anyLocalAi && (
        <div className="p-4 rounded-xl space-y-4" style={{ background: 'color-mix(in srgb, var(--bg-overlay) 50%, transparent)', border: '1px solid var(--border-subtle)' }}>
          <div className="flex items-center gap-2 mb-2">
            <Server size={18} style={{ color: '#0ea5e9' }} />
            <h3 className="text-sm font-semibold">LocalAI Configuration</h3>
          </div>
          <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>
            OpenAI-compatible Docker service. Enter the base host URL without the /v1 path (e.g., <span style={{ fontFamily: 'monospace' }}>http://localhost:8080</span>).
          </p>
          <div className="rounded-lg p-3 flex items-start gap-2"
            style={{ background: '#0ea5e910', border: '1px solid #0ea5e930' }}>
            <Download size={14} style={{ color: '#0ea5e9', marginTop: 1, flexShrink: 0 }} />
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              LocalAI manages its own models. Once the service is running, open{' '}
              <a href="http://localhost:8080" target="_blank" rel="noreferrer"
                style={{ color: '#0ea5e9' }}>localhost:8080</a>{' '}
              and use the LocalAI web UI or call{' '}
              <code style={{ fontFamily: 'monospace' }}>POST /models/apply</code>{' '}
              to install models from the gallery.
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-2 mt-3">
            <div>
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Host URL</label>
              <input value={form.localai_host} onChange={e => setForm(f => ({ ...f, localai_host: e.target.value }))}
                placeholder="http://localhost:8080" className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)' }} />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>API Key (Optional)</label>
              <input type="password" value={form.localai_api_key} onChange={e => setForm(f => ({ ...f, localai_api_key: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)' }} />
            </div>
            {(form.chat_backend === 'localai' || form.correction_backend === 'localai' || form.text_correction_backend === 'localai') && (
              <ModelSelect
                label="Chat / Correction Model"
                value={form.localai_chat_model}
                onChange={v => setForm(f => ({ ...f, localai_chat_model: v }))}
                host={form.localai_host}
                apiKey={form.localai_api_key}
                backend="localai"
                placeholder="e.g. mistral-7b-instruct"
              />
            )}
            {form.embedding_backend === 'localai' && (
              <ModelSelect
                label="Embedding Model"
                value={form.localai_embedding_model}
                onChange={v => setForm(f => ({ ...f, localai_embedding_model: v }))}
                host={form.localai_host}
                apiKey={form.localai_api_key}
                backend="localai"
                placeholder="e.g. text-embedding-ada-002"
              />
            )}
          </div>
        </div>
      )}

      {anyLmStudio && (
        <div className="p-4 rounded-xl space-y-4" style={{ background: 'color-mix(in srgb, var(--bg-overlay) 50%, transparent)', border: '1px solid var(--border-subtle)' }}>
          <div className="flex items-center gap-2 mb-2">
            <Server size={18} style={{ color: '#e11d48' }} />
            <h3 className="text-sm font-semibold">LM Studio Configuration</h3>
          </div>
          <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>
            OpenAI-compatible local desktop app. Enter the host URL <strong>without</strong> the <code>/v1</code> path (e.g., <span style={{ fontFamily: 'monospace' }}>http://127.0.0.1:1234</span>).
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Host URL</label>
              <input value={form.lmstudio_host} onChange={e => setForm(f => ({ ...f, lmstudio_host: e.target.value }))}
                placeholder="http://127.0.0.1:1234" className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)' }} />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>API Key (Optional)</label>
              <input type="password" value={form.lmstudio_api_key} onChange={e => setForm(f => ({ ...f, lmstudio_api_key: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)' }} />
            </div>
            {(form.chat_backend === 'lmstudio' || form.correction_backend === 'lmstudio' || form.text_correction_backend === 'lmstudio') && (
              <ModelSelect
                label="Chat / Correction Model"
                value={form.lmstudio_chat_model}
                onChange={v => setForm(f => ({ ...f, lmstudio_chat_model: v }))}
                host={form.lmstudio_host}
                apiKey={form.lmstudio_api_key}
                backend="lmstudio"
                placeholder="e.g. meta-llama-3-8b-instruct"
              />
            )}
            {form.embedding_backend === 'lmstudio' && (
              <ModelSelect
                label="Embedding Model"
                value={form.lmstudio_embedding_model}
                onChange={v => setForm(f => ({ ...f, lmstudio_embedding_model: v }))}
                host={form.lmstudio_host}
                apiKey={form.lmstudio_api_key}
                backend="lmstudio"
                placeholder="e.g. nomic-embed-text-v1.5"
              />
            )}
          </div>
        </div>
      )}

      {anyLlamaCpp && (
        <div className="p-4 rounded-xl space-y-4" style={{ background: 'color-mix(in srgb, var(--bg-overlay) 50%, transparent)', border: '1px solid var(--border-subtle)' }}>
          <div className="flex items-center gap-2 mb-2">
            <Server size={18} style={{ color: '#ea580c' }} />
            <h3 className="text-sm font-semibold">llama.cpp Configuration</h3>
          </div>
          <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>
            Lightweight OpenAI-compatible server. Docker default: <span style={{ fontFamily: 'monospace' }}>http://localhost:8081</span> (port 8081). For native installs, use your actual host URL.
          </p>
          {/* Link to Models page instead of duplicating install logic here */}
          <div className="rounded-lg p-3 flex items-start gap-2"
            style={{ background: '#ea580c10', border: '1px solid #ea580c30' }}>
            <Download size={14} style={{ color: '#ea580c', marginTop: 1, flexShrink: 0 }} />
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Install and manage GGUF models from{' '}
              <a href="/models" style={{ color: '#ea580c', textDecoration: 'underline' }}>
                Models → llama.cpp tab
              </a>
              . Models are stored in the <code>llamacpp_models</code> Docker volume and auto-loaded on start.
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-2 mt-3">
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Host URL</label>
              <input value={form.llamacpp_host} onChange={e => setForm(f => ({ ...f, llamacpp_host: e.target.value }))}
                placeholder="http://localhost:8081" className="w-full px-3 py-2 rounded-lg text-sm font-mono"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-primary)', border: '1px solid var(--border)' }} />
            </div>
            {(form.chat_backend === 'llamacpp' || form.correction_backend === 'llamacpp' || form.text_correction_backend === 'llamacpp') && (
              <ModelSelect
                label="Chat / Correction Model"
                value={form.llamacpp_chat_model}
                onChange={v => setForm(f => ({ ...f, llamacpp_chat_model: v }))}
                host={form.llamacpp_host}
                backend="llamacpp"
                placeholder="e.g. llama3.2"
                staticOptions={llamacppInstalledModels}
              />
            )}
            {form.embedding_backend === 'llamacpp' && (
              <ModelSelect
                label="Embedding Model"
                value={form.llamacpp_embedding_model}
                onChange={v => setForm(f => ({ ...f, llamacpp_embedding_model: v }))}
                host={form.llamacpp_host}
                backend="llamacpp"
                placeholder="e.g. nomic-embed-text-v1.5"
                staticOptions={llamacppInstalledModels}
              />
            )}
          </div>
        </div>
      )}

      {/* Save */}
      <div className="flex justify-end">
        <button
          onClick={handleSave}
          disabled={saving}
          className="flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-semibold transition-all"
          style={{
            background: 'var(--accent)', color: '#fff',
            opacity: saving ? 0.7 : 1,
            cursor: saving ? 'not-allowed' : 'pointer',
          }}
        >
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Cpu size={15} />}
          {saving ? 'Saving…' : 'Save Backend Config'}
        </button>
      </div>
    </div>
  )
}

// ─── Knowledge Gaps Panel ─────────────────────────────────────────────────────
function KnowledgeGapsPanel() {
  const qc = useQueryClient()
  const [showResolved, setShowResolved] = useState(false)
  const [noteMap, setNoteMap] = useState<Record<number, string>>({})

  const { data: gaps = [], isLoading } = useQuery(
    ['knowledge-gaps', showResolved],
    () => chatApi.knowledgeGaps(showResolved).then(r => r.data)
  )

  const handleResolve = async (id: number) => {
    try {
      await chatApi.resolveGap(id, noteMap[id] || undefined)
      toast.success('Marked as resolved')
      qc.invalidateQueries(['knowledge-gaps'])
    } catch {
      toast.error('Failed to resolve gap')
    }
  }

  return (
    <div className="rounded-xl elevated overflow-hidden">
      <div className="px-6 py-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
        <div>
          <h2 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Knowledge Gap Tracker
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Queries that returned low-confidence results — upload documents to address them
          </p>
        </div>
        <button
          onClick={() => setShowResolved(v => !v)}
          className="flex items-center gap-2 text-xs px-3 py-1.5 rounded-lg transition-colors"
          style={{
            background: showResolved ? 'rgba(52,211,153,0.1)' : 'var(--bg-overlay)',
            color: showResolved ? '#34d399' : 'var(--text-muted)',
            border: `1px solid ${showResolved ? 'rgba(52,211,153,0.3)' : 'var(--border)'}`,
          }}>
          <CheckCircle size={12} />
          {showResolved ? 'Showing resolved' : 'Show resolved'}
        </button>
      </div>

      {isLoading ? (
        <div className="p-6 space-y-3">
          {[...Array(4)].map((_, i) => <div key={i} className="h-14 rounded-xl shimmer" />)}
        </div>
      ) : (gaps as any[]).length === 0 ? (
        <div className="p-12 text-center">
          <CheckCircle size={40} className="mx-auto mb-3 opacity-30" style={{ color: '#34d399' }} />
          <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
            {showResolved ? 'No resolved gaps' : 'No unresolved knowledge gaps'}
          </p>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            {showResolved ? 'All detected gaps are still open.' : 'All user queries are returning confident results.'}
          </p>
        </div>
      ) : (
        <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {(gaps as any[]).map((gap: any) => (
            <div key={gap.id} className="px-6 py-4 space-y-2">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                    "{gap.query}"
                  </p>
                  <div className="flex items-center gap-3 mt-1">
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {gap.result_count} chunks matched
                    </span>
                    {gap.max_score != null && (
                      <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        Best score: {Math.round(gap.max_score * 100)}%
                      </span>
                    )}
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {gap.created_at ? format(new Date(gap.created_at), 'MMM d, yyyy') : '—'}
                    </span>
                  </div>
                </div>
                {!gap.is_resolved && (
                  <button onClick={() => handleResolve(gap.id)}
                    className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg flex-shrink-0 transition-colors"
                    style={{ background: 'rgba(52,211,153,0.1)', color: '#34d399', border: '1px solid rgba(52,211,153,0.3)' }}>
                    <CheckCircle size={11} /> Resolve
                  </button>
                )}
                {gap.is_resolved && (
                  <span className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg flex-shrink-0"
                    style={{ background: 'rgba(52,211,153,0.08)', color: '#34d399' }}>
                    <CheckCircle size={11} /> Resolved
                  </span>
                )}
              </div>
              {!gap.is_resolved && (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={noteMap[gap.id] || ''}
                    onChange={e => setNoteMap(m => ({ ...m, [gap.id]: e.target.value }))}
                    placeholder="Optional resolution note (e.g. 'Uploaded policy doc')"
                    className="input-field text-xs flex-1 py-1.5"
                  />
                </div>
              )}
              {gap.resolution_note && (
                <p className="text-xs px-3 py-1.5 rounded-lg" style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)' }}>
                  Note: {gap.resolution_note}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Feature Access Panel ─────────────────────────────────────────────────────
function FeatureAccessPanel() {
  const qc = useQueryClient()
  const { settings, setSettings } = useSettingsStore()

  const features = [
    {
      key: 'letter_assist',
      icon: Mail,
      label: 'LetterAssist',
      description: 'AI-powered professional letter drafting with templates, tone analysis, and DOCX export.',
    },
    {
      key: 'doc_gen',
      icon: Wand2,
      label: 'DocGen',
      description: 'Generate Word documents, presentations, and spreadsheets from natural language prompts.',
    },
  ] as const

  const saveMutation = useMutation(
    (patch: Record<string, boolean>) => settingsApi.update(patch).then(r => r.data),
    {
      onSuccess: (data) => {
        setSettings(data)
        toast.success('Feature access saved')
        qc.invalidateQueries('settings')
      },
      onError: () => toast.error('Failed to save settings'),
    }
  )

  const toggle = (featureKey: string, roleKey: string, current: boolean) => {
    const field = `${featureKey}_for_${roleKey}` as keyof typeof settings
    saveMutation.mutate({ [field]: !current })
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
          Feature Access
        </h2>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
          Control which features are available to <strong>User</strong> and <strong>Viewer</strong> roles.
          Admin and Division Admin always have full access.
        </p>
      </div>

      {features.map(({ key, icon: Icon, label, description }) => {
        const userKey   = `${key}_for_user`   as keyof typeof settings
        const viewerKey = `${key}_for_viewer` as keyof typeof settings
        const forUser   = settings[userKey]   as boolean
        const forViewer = settings[viewerKey] as boolean

        return (
          <div key={key} className="rounded-xl elevated overflow-hidden">
            {/* Feature header */}
            <div className="px-4 py-3 border-b flex items-center gap-3"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-overlay)' }}>
              <div className="w-8 h-8 rounded-lg flex items-center justify-center"
                style={{ background: 'color-mix(in srgb, var(--accent) 15%, transparent)' }}>
                <Icon size={15} style={{ color: 'var(--accent)' }} />
              </div>
              <div>
                <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{label}</p>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{description}</p>
              </div>
            </div>

            {/* Role toggles */}
            <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {([
                { roleKey: 'user', roleLabel: 'User', roleBadge: '#6366f1', value: forUser },
                { roleKey: 'viewer', roleLabel: 'Viewer', roleBadge: '#3b82f6', value: forViewer },
              ] as const).map(({ roleKey, roleLabel, roleBadge, value }) => (
                <div key={roleKey} className="flex items-center justify-between px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full"
                      style={{ background: `${roleBadge}22`, color: roleBadge }}>
                      {roleLabel}
                    </span>
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                      can access <strong>{label}</strong>
                    </span>
                  </div>
                  <button
                    onClick={() => toggle(key, roleKey, value)}
                    disabled={saveMutation.isLoading}
                    className="flex-shrink-0 transition-colors"
                    title={value ? `Disable ${label} for ${roleLabel}` : `Enable ${label} for ${roleLabel}`}
                  >
                    {value
                      ? <ToggleRight size={28} style={{ color: 'var(--accent)' }} />
                      : <ToggleLeft  size={28} style={{ color: 'var(--text-muted)' }} />
                    }
                  </button>
                </div>
              ))}
            </div>
          </div>
        )
      })}

      <div className="rounded-xl p-4" style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border-subtle)' }}>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          <strong style={{ color: 'var(--text-secondary)' }}>Note:</strong> Changes take effect immediately — affected users will see or lose the feature on their next page navigation.
        </p>
      </div>
    </div>
  )
}

// ─── Letter Templates Panel ───────────────────────────────────────────────────
interface LetterTemplateItem {
  id: number
  name: string
  category: string
  description?: string
  body: string
  org_header?: string
  is_active: boolean
  has_logo_left: boolean
  has_logo_center: boolean
  has_logo_right: boolean
}

type LogoPosition = 'left' | 'center' | 'right'

function LogoUploadSlot({
  templateId,
  position,
  hasLogo,
  label,
  onUploaded,
}: {
  templateId: number
  position: LogoPosition
  hasLogo: boolean
  label: string
  onUploaded: () => void
}) {
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const token = useAuthStore((s) => s.accessToken)
  const baseUrl = import.meta.env.VITE_API_URL || ''
  const imgSrc = `${baseUrl}/letter-assist/templates/${templateId}/logo/${position}`

  const handleFile = async (file: File) => {
    setBusy(true)
    try {
      await letterAssistApi.uploadLogo(templateId, position, file)
      toast.success(`${label} logo uploaded`)
      onUploaded()
    } catch {
      toast.error('Upload failed')
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async () => {
    setBusy(true)
    try {
      await letterAssistApi.deleteLogo(templateId, position)
      toast.success(`${label} logo removed`)
      onUploaded()
    } catch {
      toast.error('Remove failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-center gap-1.5">
      <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>{label}</span>
      <div
        className="relative flex items-center justify-center rounded-lg border-2 border-dashed cursor-pointer overflow-hidden"
        style={{
          width: 96, height: 72,
          borderColor: hasLogo ? 'var(--accent)' : 'var(--border)',
          background: 'var(--bg-overlay)',
        }}
        onClick={() => !busy && inputRef.current?.click()}
        onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) handleFile(f) }}
      >
        {hasLogo ? (
          <img
            src={imgSrc}
            alt={label}
            className="object-contain w-full h-full p-1"
            style={{ maxHeight: 68 }}
          />
        ) : (
          <div className="flex flex-col items-center gap-1">
            {busy ? <Loader2 size={16} className="animate-spin" style={{ color: 'var(--text-muted)' }} /> : (
              <>
                <Upload size={16} style={{ color: 'var(--text-muted)' }} />
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Upload</span>
              </>
            )}
          </div>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = '' }}
        />
      </div>
      {hasLogo && (
        <button
          onClick={e => { e.stopPropagation(); handleRemove() }}
          disabled={busy}
          className="text-[10px] px-2 py-0.5 rounded"
          style={{ color: '#ef4444', background: 'rgba(239,68,68,0.1)' }}>
          Remove
        </button>
      )}
    </div>
  )
}

function LetterTemplatesPanel() {
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<LetterTemplateItem | null>(null)
  const [form, setForm] = useState({ name: '', category: '', description: '', org_header: '', body: '' })
  const [previewId, setPreviewId] = useState<number | null>(null)
  const [activeTab, setActiveTab] = useState<'details' | 'letterhead'>('details')

  const { data: templates = [], isLoading, refetch } = useQuery<LetterTemplateItem[]>(
    'admin-letter-templates',
    () => letterAssistApi.listTemplates().then(r => r.data),
    { refetchOnWindowFocus: false }
  )

  const grouped = templates.reduce<Record<string, LetterTemplateItem[]>>((acc, t) => {
    ;(acc[t.category] ??= []).push(t)
    return acc
  }, {})

  const saveMutation = useMutation(
    async () => {
      if (!form.name.trim() || !form.category.trim() || !form.body.trim())
        throw new Error('Name, Category, and Template Body are required.')
      if (editing) {
        await letterAssistApi.updateTemplate(editing.id, {
          name: form.name, category: form.category,
          description: form.description, body: form.body, org_header: form.org_header,
        })
      } else {
        await letterAssistApi.createTemplate({
          name: form.name, category: form.category,
          description: form.description, body: form.body, org_header: form.org_header,
        })
      }
    },
    {
      onSuccess: () => {
        toast.success(editing ? 'Template updated' : 'Template created')
        qc.invalidateQueries('admin-letter-templates')
        qc.invalidateQueries('letter-templates')
        if (!editing) { setShowForm(false); setEditing(null); resetForm() }
        else { refetch() }
      },
      onError: (err: any) => toast.error(err.message || err.response?.data?.detail || 'Save failed'),
    }
  )

  const deleteMutation = useMutation(
    (id: number) => letterAssistApi.deleteTemplate(id),
    {
      onSuccess: () => {
        toast.success('Template deleted')
        qc.invalidateQueries('admin-letter-templates')
        qc.invalidateQueries('letter-templates')
      },
      onError: () => toast.error('Failed to delete template'),
    }
  )

  const resetForm = () => setForm({ name: '', category: '', description: '', org_header: '', body: '' })

  const openEdit = (tpl: LetterTemplateItem) => {
    setEditing(tpl)
    setForm({ name: tpl.name, category: tpl.category, description: tpl.description || '', org_header: tpl.org_header || '', body: tpl.body })
    setActiveTab('details')
    setShowForm(true)
  }

  const openNew = () => {
    setEditing(null)
    resetForm()
    setActiveTab('details')
    setShowForm(true)
  }

  const categories = [...new Set(templates.map(t => t.category))]
  // Find the freshest version of the editing template after logo upload
  const editingFresh = editing ? (templates.find(t => t.id === editing.id) ?? editing) : null

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Letter Templates
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Templates are shown to users when they ask to draft a letter. Upload logos to generate official letterhead DOCX.
          </p>
        </div>
        <button onClick={openNew}
          className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium text-white"
          style={{ background: 'var(--accent)' }}>
          <Plus size={14} /> New Template
        </button>
      </div>

      {isLoading && (
        <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--text-muted)' }}>
          <Loader2 size={14} className="animate-spin" /> Loading…
        </div>
      )}

      {!isLoading && templates.length === 0 && (
        <div className="rounded-xl p-8 text-center"
          style={{ background: 'var(--bg-surface)', border: '1px dashed var(--border)' }}>
          <Mail size={28} className="mx-auto mb-3" style={{ color: 'var(--text-muted)' }} />
          <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>No templates yet</p>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            Create letter templates and users will be able to pick them when drafting letters.
          </p>
        </div>
      )}

      {/* Templates grouped by category */}
      {Object.keys(grouped).map(cat => (
        <div key={cat} className="rounded-xl elevated overflow-hidden">
          <div className="px-4 py-3 border-b flex items-center gap-2"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-overlay)' }}>
            <FileText size={13} style={{ color: '#ea580c' }} />
            <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{cat}</span>
            <span className="ml-1 text-xs px-1.5 rounded-full"
              style={{ background: 'rgba(234,88,12,0.12)', color: '#ea580c' }}>
              {grouped[cat].length}
            </span>
          </div>
          <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {grouped[cat].map(tpl => (
              <div key={tpl.id}>
                <div className="flex items-start gap-3 px-4 py-3 group">
                  {/* Logo thumbnails */}
                  <div className="flex gap-1 flex-shrink-0 mt-0.5">
                    {(['left', 'center', 'right'] as LogoPosition[]).map(pos => {
                      const has = tpl[`has_logo_${pos}` as keyof LetterTemplateItem] as boolean
                      return has ? (
                        <img key={pos}
                          src={`${import.meta.env.VITE_API_URL || ''}/letter-assist/templates/${tpl.id}/logo/${pos}`}
                          alt={pos}
                          className="w-7 h-7 object-contain rounded border"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        />
                      ) : (
                        <div key={pos} className="w-7 h-7 rounded border flex items-center justify-center"
                          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-overlay)' }}>
                          <span className="text-[8px]" style={{ color: 'var(--text-muted)' }}>{pos[0].toUpperCase()}</span>
                        </div>
                      )
                    })}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{tpl.name}</p>
                    {tpl.description && (
                      <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{tpl.description}</p>
                    )}
                    <p className="text-xs mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                      {tpl.body.slice(0, 100)}…
                    </p>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button onClick={() => setPreviewId(previewId === tpl.id ? null : tpl.id)}
                      className="px-2 py-1 rounded text-xs transition-colors"
                      style={{ color: previewId === tpl.id ? 'var(--accent)' : 'var(--text-muted)', background: previewId === tpl.id ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : undefined }}>
                      Preview
                    </button>
                    <button onClick={() => openEdit(tpl)}
                      className="p-1.5 rounded transition-colors hover:bg-white/5"
                      style={{ color: 'var(--text-muted)' }} title="Edit">
                      <Pencil size={13} />
                    </button>
                    <button onClick={() => { if (confirm(`Delete "${tpl.name}"?`)) deleteMutation.mutate(tpl.id) }}
                      className="p-1.5 rounded transition-colors hover:bg-red-500/10"
                      style={{ color: 'var(--text-muted)' }} title="Delete">
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
                {previewId === tpl.id && (
                  <div className="px-4 py-3 rounded-b-xl"
                    style={{ background: 'var(--bg-overlay)', borderTop: '1px solid var(--border-subtle)' }}>
                    {/* Mini letterhead preview */}
                    {(tpl.has_logo_left || tpl.has_logo_center || tpl.has_logo_right || tpl.org_header) && (
                      <div className="mb-3 p-3 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'white' }}>
                        <div className="flex justify-between items-center mb-2">
                          {(['left', 'center', 'right'] as LogoPosition[]).map(pos => {
                            const has = tpl[`has_logo_${pos}` as keyof LetterTemplateItem] as boolean
                            return (
                              <div key={pos} className={`flex-1 flex ${pos === 'left' ? 'justify-start' : pos === 'right' ? 'justify-end' : 'justify-center'}`}>
                                {has && (
                                  <img
                                    src={`${import.meta.env.VITE_API_URL || ''}/letter-assist/templates/${tpl.id}/logo/${pos}`}
                                    alt={pos} className="h-10 object-contain"
                                  />
                                )}
                              </div>
                            )
                          })}
                        </div>
                        {tpl.org_header && (
                          <div className="text-center border-t pt-1.5 mt-1" style={{ borderColor: '#ccc' }}>
                            {tpl.org_header.split('\n').map((l, i) => (
                              <p key={i} className="text-[8px] leading-tight text-gray-700">{l}</p>
                            ))}
                          </div>
                        )}
                        <div className="border-t mt-1.5" style={{ borderColor: '#333' }} />
                      </div>
                    )}
                    <pre className="text-xs whitespace-pre-wrap font-mono" style={{ color: 'var(--text-secondary)' }}>
                      {tpl.body}
                    </pre>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}

      {/* Create / Edit modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.6)' }}>
          <div className="w-full max-w-2xl rounded-2xl overflow-hidden flex flex-col"
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', maxHeight: '90vh' }}>
            {/* Modal header */}
            <div className="flex items-center justify-between px-5 py-4 border-b flex-shrink-0"
              style={{ borderColor: 'var(--border-subtle)' }}>
              <h3 className="font-bold text-base" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
                {editing ? 'Edit Template' : 'New Letter Template'}
              </h3>
              <button onClick={() => { setShowForm(false); setEditing(null) }}
                className="p-1.5 rounded-md hover:bg-white/10 transition-colors"
                style={{ color: 'var(--text-muted)' }}>
                <X size={16} />
              </button>
            </div>

            {/* Tab switcher */}
            <div className="flex border-b flex-shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
              {(['details', 'letterhead'] as const).map(tab => (
                <button key={tab} onClick={() => setActiveTab(tab)}
                  className="px-5 py-2.5 text-sm font-medium capitalize transition-colors"
                  style={{
                    color: activeTab === tab ? 'var(--accent)' : 'var(--text-muted)',
                    borderBottom: activeTab === tab ? '2px solid var(--accent)' : '2px solid transparent',
                  }}>
                  {tab === 'details' ? 'Details & Body' : 'Letterhead'}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto">
              {activeTab === 'details' && (
                <div className="p-5 space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-medium block mb-1" style={{ color: 'var(--text-muted)' }}>Template Name *</label>
                      <input
                        className="w-full px-3 py-2 rounded-lg text-sm focus:outline-none"
                        style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                        placeholder="e.g. DGDE Official Letter"
                        value={form.name}
                        onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium block mb-1" style={{ color: 'var(--text-muted)' }}>Category *</label>
                      <input
                        className="w-full px-3 py-2 rounded-lg text-sm focus:outline-none"
                        style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                        placeholder="e.g. Government / Official"
                        value={form.category}
                        onChange={e => setForm(f => ({ ...f, category: e.target.value }))}
                        list="cat-suggest"
                      />
                      <datalist id="cat-suggest">
                        {categories.map(c => <option key={c} value={c} />)}
                      </datalist>
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-medium block mb-1" style={{ color: 'var(--text-muted)' }}>Description (shown to users)</label>
                    <input
                      className="w-full px-3 py-2 rounded-lg text-sm focus:outline-none"
                      style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                      placeholder="Brief description of what this template is for"
                      value={form.description}
                      onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium block mb-1" style={{ color: 'var(--text-muted)' }}>
                      Template Body * <span style={{ fontWeight: 400 }}>(use [PLACEHOLDER] for fields the AI fills)</span>
                    </label>
                    <textarea
                      className="w-full px-3 py-2 rounded-lg text-sm focus:outline-none font-mono resize-y"
                      style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)', color: 'var(--text-primary)', minHeight: '260px' }}
                      placeholder={`File No: [FILE_NUMBER]                    By Email/Post\n\n                              Date: [DATE]\n\nTo,\n    [RECIPIENT_DESIGNATION],\n    [ORGANISATION],\n    [LOCATION] .\n\nSubject: [SUBJECT_LINE]\n\n        [LETTER_BODY_CONTENT]\n\n                             ([SIGNATORY_NAME])\n                   [SIGNATORY_DESIGNATION]\n                             Raksha Sampada\n\nCopy to:\n[COPY_TO_LIST]`}
                      value={form.body}
                      onChange={e => setForm(f => ({ ...f, body: e.target.value }))}
                    />
                  </div>
                </div>
              )}

              {activeTab === 'letterhead' && (
                <div className="p-5 space-y-5">
                  {/* Logo upload — only available after template is saved */}
                  {editing ? (
                    <>
                      <div>
                        <label className="text-xs font-semibold uppercase tracking-wide block mb-3"
                          style={{ color: 'var(--text-muted)' }}>Header Logos</label>
                        <div className="flex justify-around items-start p-4 rounded-xl border"
                          style={{ background: 'var(--bg-overlay)', borderColor: 'var(--border-subtle)' }}>
                          {(['left', 'center', 'right'] as LogoPosition[]).map(pos => (
                            <LogoUploadSlot
                              key={pos}
                              templateId={editing.id}
                              position={pos}
                              hasLogo={!!(editingFresh?.[`has_logo_${pos}` as keyof LetterTemplateItem])}
                              label={{ left: 'Left Logo', center: 'Centre Logo', right: 'Right Logo' }[pos]}
                              onUploaded={() => { qc.invalidateQueries('admin-letter-templates'); refetch() }}
                            />
                          ))}
                        </div>
                        <p className="text-xs mt-2" style={{ color: 'var(--text-muted)' }}>
                          PNG / JPG / GIF / WEBP · Max recommended height 60 px · 3 logos (left, centre, right)
                        </p>
                      </div>

                      {/* Live letterhead preview */}
                      {(editingFresh?.has_logo_left || editingFresh?.has_logo_center || editingFresh?.has_logo_right || form.org_header) && (
                        <div>
                          <label className="text-xs font-semibold uppercase tracking-wide block mb-2"
                            style={{ color: 'var(--text-muted)' }}>Preview</label>
                          <div className="rounded-lg border p-4 bg-white">
                            <div className="flex justify-between items-center">
                              {(['left', 'center', 'right'] as LogoPosition[]).map(pos => {
                                const has = !!(editingFresh?.[`has_logo_${pos}` as keyof LetterTemplateItem])
                                return (
                                  <div key={pos} className={`flex-1 flex ${pos === 'left' ? 'justify-start' : pos === 'right' ? 'justify-end' : 'justify-center'}`}>
                                    {has && (
                                      <img
                                        src={`${import.meta.env.VITE_API_URL || ''}/letter-assist/templates/${editing.id}/logo/${pos}?t=${Date.now()}`}
                                        alt={pos} className="h-14 object-contain"
                                      />
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                            {form.org_header && (
                              <div className="mt-2 text-center border-t pt-2" style={{ borderColor: '#aaa' }}>
                                {form.org_header.split('\n').map((l, i) => (
                                  <p key={i} className="text-[9px] leading-snug text-gray-700">{l}</p>
                                ))}
                              </div>
                            )}
                            <div className="mt-2 border-t" style={{ borderColor: '#333' }} />
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="rounded-xl p-6 text-center"
                      style={{ background: 'var(--bg-overlay)', border: '1px dashed var(--border)' }}>
                      <Upload size={20} className="mx-auto mb-2" style={{ color: 'var(--text-muted)' }} />
                      <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>Save the template first</p>
                      <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                        Create the template then re-open it to upload logos.
                      </p>
                    </div>
                  )}

                  {/* Org header text */}
                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wide block mb-1"
                      style={{ color: 'var(--text-muted)' }}>Organisation Header Text</label>
                    <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>
                      Bilingual organisation name, address, phone and email — displayed centred below the logos.
                    </p>
                    <textarea
                      className="w-full px-3 py-2 rounded-lg text-sm focus:outline-none font-mono resize-y"
                      style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)', color: 'var(--text-primary)', minHeight: '140px' }}
                      placeholder={`भारत सरकार, रक्षा मंत्रालय,/ Govt. of India, Ministry of Defence\nमहानिदेशालय रक्षा सम्पदा,/ Directorate General, Defence Estates\nरक्षा सम्पदा भवन/ Raksha Sampada Bhawan\nउलानबटार रोड, दिल्ली कैंट – 10/ Ulaanbaatar Marg, Delhi Cantt. –10\nदूरभाष :011-25674979 │ ई-मेल: itdivision-dgde@gov.in`}
                      value={form.org_header}
                      onChange={e => setForm(f => ({ ...f, org_header: e.target.value }))}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex gap-3 px-5 py-4 border-t flex-shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
              <button onClick={() => { setShowForm(false); setEditing(null) }}
                className="flex-1 px-4 py-2 rounded-lg text-sm border"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                {editing ? 'Close' : 'Cancel'}
              </button>
              <button onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isLoading}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white"
                style={{ background: 'var(--accent)' }}>
                {saveMutation.isLoading ? <Loader2 size={14} className="animate-spin" /> : null}
                {editing ? 'Save Changes' : 'Create Template'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function AdminPage() {
  const qc = useQueryClient()
  const currentUser = useAuthStore((s) => s.user)
  const isCentralAdmin = currentUser?.role === 'admin'
  const isDivisionAdmin = currentUser?.role === 'division_admin'
  const allowedTabs = isCentralAdmin ? CENTRAL_ADMIN_TABS : DIVISION_ADMIN_TABS
  const [activeTab, setActiveTab] = useState<AdminTab>('users')

  const { data: stats } = useQuery('admin-stats', () => adminApi.stats().then(r => r.data))
  const { data: users = [] } = useQuery('admin-users', () => adminApi.users().then(r => r.data))
  const { data: divisions = [] } = useQuery('admin-divisions', () => adminDivisionsApi.listDivisions().then((r: any) => r.data), { enabled: isCentralAdmin })

  const [modalMode, setModalMode] = useState<ModalMode>(null)
  const [selectedUser, setSelectedUser] = useState<User | null>(null)

  // Create form state
  const [createForm, setCreateForm] = useState({
    username: '', email: '', full_name: '', password: '', role: 'user', division_id: null as number | null,
  })
  const [showCreatePass, setShowCreatePass] = useState(false)

  // Edit form state
  const [editForm, setEditForm] = useState({
    username: '', email: '', full_name: '', role: 'user', division_id: null as number | null,
  })

  // Reset password state
  const [newPassword, setNewPassword] = useState('')
  const [showNewPass, setShowNewPass] = useState(false)

  const closeModal = () => {
    setModalMode(null)
    setSelectedUser(null)
    setCreateForm({ username: '', email: '', full_name: '', password: '', role: 'user', division_id: null })
    setEditForm({ username: '', email: '', full_name: '', role: 'user', division_id: null })
    setNewPassword('')
  }

  const openEdit = (user: User) => {
    setSelectedUser(user)
    setEditForm({
      username: user.username,
      email: user.email,
      full_name: user.full_name || '',
      role: user.role,
      division_id: user.division_id ?? null,
    })
    setModalMode('edit')
  }

  const invalidate = () => {
    qc.invalidateQueries('admin-users')
    qc.invalidateQueries('admin-stats')
  }

  // ── Mutations ──────────────────────────────────────────────────────────────
  const createMutation = useMutation(
    (data: typeof createForm) => adminApi.createUser(data),
    {
      onSuccess: () => { toast.success('User created'); invalidate(); closeModal() },
      onError: (e: any) => { toast.error(e.response?.data?.detail || 'Create failed') },
    }
  )

  const updateMutation = useMutation(
    ({ id, data }: { id: number; data: any }) => adminApi.updateUser(id, data),
    {
      onSuccess: () => { toast.success('User updated'); invalidate(); closeModal() },
      onError: (e: any) => { toast.error(e.response?.data?.detail || 'Update failed') },
    }
  )

  const deleteMutation = useMutation(
    (id: number) => adminApi.deleteUser(id),
    {
      onSuccess: () => { toast.success('User deleted'); invalidate(); closeModal() },
      onError: (e: any) => { toast.error(e.response?.data?.detail || 'Delete failed') },
    }
  )

  const resetMutation = useMutation(
    ({ id, password }: { id: number; password: string }) => adminApi.resetPassword(id, password),
    {
      onSuccess: () => { toast.success('Password reset'); closeModal() },
      onError: (e: any) => { toast.error(e.response?.data?.detail || 'Reset failed') },
    }
  )

  const forceLogoutMutation = useMutation(
    (id: number) => adminApi.forceLogout(id),
    {
      onSuccess: () => toast.success('User session terminated'),
      onError: (e: any) => toast.error(e.response?.data?.detail || 'Force logout failed'),
    }
  )

  const toggleActive = (user: User) =>
    updateMutation.mutate({ id: user.id, data: { is_active: !user.is_active } })

  // ── Handlers ───────────────────────────────────────────────────────────────
  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault()
    if (!createForm.username || !createForm.email || !createForm.full_name || !createForm.password) {
      toast.error('All fields are required')
      return
    }
    if (createForm.password.length < 8) {
      toast.error('Password must be at least 8 characters')
      return
    }
    createMutation.mutate(createForm)
  }

  const handleEdit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedUser) return
    updateMutation.mutate({ id: selectedUser.id, data: editForm })
  }

  const handleReset = (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedUser) return
    if (newPassword.length < 8) {
      toast.error('Password must be at least 8 characters')
      return
    }
    resetMutation.mutate({ id: selectedUser.id, password: newPassword })
  }

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="p-6 max-w-7xl mx-auto space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{ background: 'rgba(124,106,245,0.15)' }}>
            <Shield size={18} style={{ color: 'var(--accent)' }} />
          </div>
          <div>
            <h1 className="text-2xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              {isDivisionAdmin ? 'Division Admin Panel' : 'Admin Panel'}
            </h1>
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              {isDivisionAdmin ? 'Manage users in your division' : 'System management & user administration'}
            </p>
          </div>
        </div>
        {activeTab === 'users' && (
          <button
            onClick={() => setModalMode('create')}
            className="btn-primary flex items-center gap-2 px-4 py-2 text-sm"
          >
            <UserPlus size={15} />
            Create User
          </button>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <StatCard icon={Users} label="Total Users" value={stats?.users} color="var(--accent)" />
        <StatCard icon={FileText} label="Documents" value={stats?.documents} color="var(--success)" />
        <StatCard icon={CheckCircle2} label="Indexed" value={stats?.indexed_documents} color="#34d399" />
        <StatCard icon={MessageSquare} label="Sessions" value={stats?.chat_sessions} color="#9b59f5" />
        <StatCard icon={MessageSquare} label="Messages" value={stats?.chat_messages} color="#e879f9" />
        <StatCard icon={Database} label="Storage (MB)" value={stats?.total_storage_mb} color="var(--warning)" />
      </div>

      {/* Tab switcher — division_admin sees only Users tab */}
      {allowedTabs.length > 1 && (
        <div className="flex flex-wrap gap-1 p-1 rounded-xl w-fit" style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border-subtle)' }}>
          {([
            ['users', Users, 'User Management'],
            ['divisions', Layers, 'Divisions & Categories'],
            ['ocr', ScanText, 'OCR Engine'],
            ['ai_backends', Cpu, 'AI Backends'],
            ['branding', Settings, 'Branding & Security'],
            ['knowledge_gaps', AlertCircle, 'Knowledge Gaps'],
            ['letter_templates', Mail, 'Letter Templates'],
            ['feature_access', ToggleRight, 'Feature Access'],
          ] as const).filter(([tab]) => allowedTabs.includes(tab as AdminTab)).map(([tab, Icon, label]) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all"
              style={activeTab === tab
                ? { background: tab === 'ai_backends' ? '#6366f1' : 'var(--accent)', color: '#fff' }
                : { color: 'var(--text-secondary)' }}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Divisions & Categories tab */}
      {activeTab === 'divisions' && <DivisionsPanel />}

      {/* OCR Engine tab */}
      {activeTab === 'ocr' && <OcrPanel />}

      {/* AI Backends tab */}
      {activeTab === 'ai_backends' && <AiBackendsPanel />}

      {/* Branding & Security tab */}
      {activeTab === 'branding' && <BrandingPanel />}

      {/* Knowledge Gaps tab */}
      {activeTab === 'knowledge_gaps' && <KnowledgeGapsPanel />}

      {/* Letter Templates tab */}
      {activeTab === 'letter_templates' && <LetterTemplatesPanel />}

      {/* Feature Access tab */}
      {activeTab === 'feature_access' && <FeatureAccessPanel />}

      {/* User table */}
      {activeTab === 'users' && (
      <div className="rounded-xl elevated overflow-hidden">
        <div className="px-6 py-4 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <h2 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            User Management
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {users.length} registered users
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                {[
                  'User',
                  ...(isCentralAdmin ? ['Division'] : []),
                  'Role', 'Status', 'Last Login', 'Joined', 'Actions'
                ].map(h => (
                  <th key={h} className="px-4 py-3 text-left text-xs font-semibold"
                    style={{ color: 'var(--text-muted)', background: 'var(--bg-overlay)' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {users.map((user: User) => (
                <tr key={user.id} className="transition-colors hover:bg-white/[0.015]">
                  {/* User info */}
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white flex-shrink-0"
                        style={{ background: 'linear-gradient(135deg, var(--accent), #9b59f5)' }}>
                        {(user.full_name || user.username).slice(0, 2).toUpperCase()}
                      </div>
                      <div>
                        <p className="font-medium" style={{ color: 'var(--text-primary)' }}>
                          {user.full_name || user.username}
                          {user.id === currentUser?.id && (
                            <span className="ml-1.5 text-xs px-1.5 py-0.5 rounded"
                              style={{ background: 'var(--accent)20', color: 'var(--accent)' }}>you</span>
                          )}
                        </p>
                        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{user.email}</p>
                      </div>
                    </div>
                  </td>

                  {/* Division — central admin only */}
                  {isCentralAdmin && (
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {user.division_id
                        ? (divisions as any[]).find((d: any) => d.id === user.division_id)?.name ?? `#${user.division_id}`
                        : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                    </td>
                  )}

                  {/* Role badge */}
                  <td className="px-4 py-3">
                    <span className={`text-xs px-2 py-1 rounded-full font-medium ${
                      user.role === 'admin' ? 'bg-purple-500/20 text-purple-400' :
                      user.role === 'division_admin' ? 'bg-orange-500/20 text-orange-400' :
                      user.role === 'viewer' ? 'bg-blue-500/20 text-blue-400' :
                      'bg-green-500/20 text-green-400'
                    }`}>
                      {user.role === 'division_admin' ? 'Div Admin' : user.role}
                    </span>
                  </td>

                  {/* Status */}
                  <td className="px-4 py-3">
                    {user.is_active
                      ? <span className="badge badge-indexed">Active</span>
                      : <span className="badge badge-error">Inactive</span>}
                  </td>

                  {/* Last login */}
                  <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {user.last_login ? format(new Date(user.last_login), 'MMM d, HH:mm') : 'Never'}
                  </td>

                  {/* Joined */}
                  <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {format(new Date(user.created_at), 'MMM d, yyyy')}
                  </td>

                  {/* Actions */}
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      {/* Toggle active — disabled for self */}
                      <button
                        onClick={() => toggleActive(user)}
                        disabled={user.id === currentUser?.id}
                        className="p-1.5 rounded-md transition-colors hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed"
                        style={{ color: user.is_active ? 'var(--success)' : 'var(--text-muted)' }}
                        title={user.id === currentUser?.id ? "Can't deactivate yourself" : user.is_active ? 'Deactivate' : 'Activate'}>
                        {user.is_active ? <ToggleRight size={17} /> : <ToggleLeft size={17} />}
                      </button>

                      {/* Edit */}
                      <button
                        onClick={() => openEdit(user)}
                        className="p-1.5 rounded-md transition-colors hover:bg-white/10"
                        style={{ color: 'var(--text-secondary)' }}
                        title="Edit user">
                        <Pencil size={15} />
                      </button>

                      {/* Reset password */}
                      <button
                        onClick={() => { setSelectedUser(user); setModalMode('reset') }}
                        className="p-1.5 rounded-md transition-colors hover:bg-white/10"
                        style={{ color: 'var(--text-secondary)' }}
                        title="Reset password">
                        <KeyRound size={15} />
                      </button>

                      {/* Force logout — disabled for self */}
                      <button
                        onClick={() => forceLogoutMutation.mutate(user.id)}
                        disabled={user.id === currentUser?.id || forceLogoutMutation.isLoading}
                        className="p-1.5 rounded-md transition-colors hover:bg-orange-500/20 disabled:opacity-30 disabled:cursor-not-allowed"
                        style={{ color: '#f97316' }}
                        title={user.id === currentUser?.id ? "Can't force logout yourself" : 'Force logout'}>
                        <LogOut size={15} />
                      </button>

                      {/* Delete — disabled for self */}
                      <button
                        onClick={() => { setSelectedUser(user); setModalMode('delete') }}
                        disabled={user.id === currentUser?.id}
                        className="p-1.5 rounded-md transition-colors hover:bg-red-500/20 disabled:opacity-30 disabled:cursor-not-allowed"
                        style={{ color: 'var(--error, #f87171)' }}
                        title={user.id === currentUser?.id ? "Can't delete yourself" : 'Delete user'}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* ── Create User Modal ────────────────────────────────────────────── */}
      {modalMode === 'create' && (
        <Modal title="Create User" onClose={closeModal}>
          <form onSubmit={handleCreate} className="space-y-4">
            <Field label="Full Name">
              <input className="input-field" placeholder="Jane Doe"
                value={createForm.full_name}
                onChange={e => setCreateForm(f => ({ ...f, full_name: e.target.value }))}
                required autoFocus />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Username">
                <input className="input-field" placeholder="janedoe"
                  value={createForm.username}
                  onChange={e => setCreateForm(f => ({ ...f, username: e.target.value }))}
                  required />
              </Field>
              <Field label="Role">
                <select className="input-field"
                  value={createForm.role}
                  onChange={e => setCreateForm(f => ({ ...f, role: e.target.value }))}>
                  <option value="user">User</option>
                  <option value="viewer">Viewer</option>
                  {isCentralAdmin && <option value="division_admin">Division Admin</option>}
                  {isCentralAdmin && <option value="admin">Admin</option>}
                </select>
              </Field>
            </div>
            {isCentralAdmin && (
              <Field label="Division (optional)">
                <select className="input-field"
                  value={createForm.division_id ?? ''}
                  onChange={e => setCreateForm(f => ({ ...f, division_id: e.target.value ? parseInt(e.target.value) : null }))}>
                  <option value="">— No division —</option>
                  {(divisions as any[]).map((d: any) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Email">
              <input type="email" className="input-field" placeholder="jane@company.com"
                value={createForm.email}
                onChange={e => setCreateForm(f => ({ ...f, email: e.target.value }))}
                required />
            </Field>
            <Field label="Password">
              <div className="relative">
                <input
                  type={showCreatePass ? 'text' : 'password'}
                  className="input-field pr-10"
                  placeholder="Min. 8 characters"
                  value={createForm.password}
                  onChange={e => setCreateForm(f => ({ ...f, password: e.target.value }))}
                  required />
                <button type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => setShowCreatePass(s => !s)}>
                  {showCreatePass ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </Field>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={closeModal}
                className="flex-1 px-4 py-2 rounded-lg text-sm border transition-colors"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                Cancel
              </button>
              <button type="submit" disabled={createMutation.isLoading}
                className="btn-primary flex-1 flex items-center justify-center gap-2 py-2 text-sm">
                {createMutation.isLoading ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}
                {createMutation.isLoading ? 'Creating…' : 'Create User'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ── Edit User Modal ──────────────────────────────────────────────── */}
      {modalMode === 'edit' && selectedUser && (
        <Modal title={`Edit — ${selectedUser.username}`} onClose={closeModal}>
          <form onSubmit={handleEdit} className="space-y-4">
            <Field label="Full Name">
              <input className="input-field"
                value={editForm.full_name}
                onChange={e => setEditForm(f => ({ ...f, full_name: e.target.value }))}
                autoFocus />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Username">
                <input className="input-field"
                  value={editForm.username}
                  onChange={e => setEditForm(f => ({ ...f, username: e.target.value }))} />
              </Field>
              <Field label="Role">
                <select className="input-field"
                  value={editForm.role}
                  onChange={e => setEditForm(f => ({ ...f, role: e.target.value }))}>
                  <option value="user">User</option>
                  <option value="viewer">Viewer</option>
                  {isCentralAdmin && <option value="division_admin">Division Admin</option>}
                  {isCentralAdmin && <option value="admin">Admin</option>}
                </select>
              </Field>
            </div>
            {isCentralAdmin && (
              <Field label="Division (optional)">
                <select className="input-field"
                  value={editForm.division_id ?? ''}
                  onChange={e => setEditForm(f => ({ ...f, division_id: e.target.value ? parseInt(e.target.value) : null }))}>
                  <option value="">— No division —</option>
                  {(divisions as any[]).map((d: any) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Email">
              <input type="email" className="input-field"
                value={editForm.email}
                onChange={e => setEditForm(f => ({ ...f, email: e.target.value }))} />
            </Field>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={closeModal}
                className="flex-1 px-4 py-2 rounded-lg text-sm border transition-colors"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                Cancel
              </button>
              <button type="submit" disabled={updateMutation.isLoading}
                className="btn-primary flex-1 flex items-center justify-center gap-2 py-2 text-sm">
                {updateMutation.isLoading ? <Loader2 size={14} className="animate-spin" /> : <Pencil size={14} />}
                {updateMutation.isLoading ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ── Reset Password Modal ─────────────────────────────────────────── */}
      {modalMode === 'reset' && selectedUser && (
        <Modal title={`Reset Password — ${selectedUser.username}`} onClose={closeModal}>
          <form onSubmit={handleReset} className="space-y-4">
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              Set a new password for <strong style={{ color: 'var(--text-primary)' }}>{selectedUser.full_name || selectedUser.username}</strong>.
              The user will need to use this password on their next login.
            </p>
            <Field label="New Password">
              <div className="relative">
                <input
                  type={showNewPass ? 'text' : 'password'}
                  className="input-field pr-10"
                  placeholder="Min. 8 characters"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                  autoFocus required />
                <button type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => setShowNewPass(s => !s)}>
                  {showNewPass ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </Field>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={closeModal}
                className="flex-1 px-4 py-2 rounded-lg text-sm border transition-colors"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                Cancel
              </button>
              <button type="submit" disabled={resetMutation.isLoading}
                className="btn-primary flex-1 flex items-center justify-center gap-2 py-2 text-sm">
                {resetMutation.isLoading ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
                {resetMutation.isLoading ? 'Resetting…' : 'Reset Password'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ── Delete Confirm Modal ─────────────────────────────────────────── */}
      {modalMode === 'delete' && selectedUser && (
        <Modal title="Delete User" onClose={closeModal}>
          <div className="space-y-4">
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              Are you sure you want to permanently delete{' '}
              <strong style={{ color: 'var(--text-primary)' }}>{selectedUser.full_name || selectedUser.username}</strong>?
              This will also delete all their documents and chat history.
              <span className="block mt-1" style={{ color: 'var(--error, #f87171)' }}>This action cannot be undone.</span>
            </p>
            <div className="flex gap-2 pt-1">
              <button onClick={closeModal}
                className="flex-1 px-4 py-2 rounded-lg text-sm border transition-colors"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                Cancel
              </button>
              <button
                onClick={() => deleteMutation.mutate(selectedUser.id)}
                disabled={deleteMutation.isLoading}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white transition-colors"
                style={{ background: 'var(--error, #ef4444)' }}>
                {deleteMutation.isLoading ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                {deleteMutation.isLoading ? 'Deleting…' : 'Delete User'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
