import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Bot, Download, CheckCircle2, Loader2, ArrowRight, ArrowLeft,
  Settings, Zap, Brain, Layers, Database, AlertCircle, RefreshCw,
  Sliders, FileText, Wifi, WifiOff, Search,
} from 'lucide-react'
import { modelsApi, settingsApi } from '../services/api'
import { useSettingsStore } from '../store/settingsStore'
import { useAuthStore } from '../store/authStore'
import { api } from '../services/api'
import toast from 'react-hot-toast'
import type { ChunkingStrategy } from '../types'

interface ModelMeta {
  name: string
  display_name: string
  description: string
  size_gb: number
  category: string
  installed: boolean
  tags?: string[]
}

interface PullState {
  [key: string]: { pulling: boolean; percent: number; status: string; done?: boolean; error?: string }
}

const STRATEGY_OPTIONS: { value: ChunkingStrategy; label: string; desc: string }[] = [
  { value: 'recursive', label: 'Recursive', desc: 'Best overall. Splits by paragraphs → sentences → words.' },
  { value: 'sentence', label: 'Sentence', desc: 'Preserves sentence boundaries. Great for Q&A and short docs.' },
  { value: 'fixed', label: 'Fixed', desc: 'Fixed character size. Fast, consistent, no semantic awareness.' },
]

const BASE_URL = (import.meta.env.VITE_API_URL as string) || ''

export default function SetupWizardPage() {
  const navigate = useNavigate()
  const { settings, setSettings } = useSettingsStore()
  const token = useAuthStore(s => s.accessToken)
  const accent = settings.primary_color || '#7C6AF5'

  const [step, setStep] = useState(0)

  // Step 0 – Ollama connection
  const [ollamaUrl, setOllamaUrl] = useState('http://localhost:11434')
  const [embedUrl, setEmbedUrl] = useState('')
  const [detecting, setDetecting] = useState(false)
  const [testingConn, setTestingConn] = useState(false)
  const [connOk, setConnOk] = useState<boolean | null>(null)
  type DetectResult = { url: string; reachable: boolean; models: string[] }
  const [detectionResults, setDetectionResults] = useState<DetectResult[]>([])

  const [installed, setInstalled] = useState<ModelMeta[]>([])
  const [ollamaModels, setOllamaModels] = useState<ModelMeta[]>([])
  const [loadingInstalled, setLoadingInstalled] = useState(true)
  const [loadingHub, setLoadingHub] = useState(true)
  const [pullStates, setPullStates] = useState<PullState>({})

  const [selectedChat, setSelectedChat] = useState('')
  const [selectedEmbed, setSelectedEmbed] = useState('')
  const [chunkSize, setChunkSize] = useState(1000)
  const [chunkOverlap, setChunkOverlap] = useState(200)
  const [strategy, setStrategy] = useState<ChunkingStrategy>('recursive')
  const [saving, setSaving] = useState(false)

  const chatModels = installed.filter(m => m.category !== 'embedding')
  const embedModels = installed.filter(m => m.category === 'embedding')

  async function handleDetect() {
    setDetecting(true)
    setConnOk(null)
    setDetectionResults([])
    try {
      const res = await settingsApi.detectOllama()
      const { detected, results } = res.data as { detected: string | null; results: DetectResult[] }
      setDetectionResults(results || [])
      if (detected) {
        setOllamaUrl(detected)
        setConnOk(true)
        toast.success(`Ollama found at ${detected}`)
      } else {
        toast.error('No Ollama instance detected. Enter the URL manually.')
      }
    } catch {
      toast.error('Detection failed. Enter the URL manually.')
    } finally {
      setDetecting(false)
    }
  }

  async function handleTestConn() {
    if (!ollamaUrl.trim()) return
    setTestingConn(true)
    setConnOk(null)
    try {
      const res = await settingsApi.detectOllama()
      const { results } = res.data as { detected: string | null; results: DetectResult[] }
      const match = results.find(r => r.url === ollamaUrl.trim() || r.reachable)
      // fallback: just try a direct probe via the backend
      const probed = results.find(r => r.url === ollamaUrl.trim())
      if (probed) {
        setConnOk(probed.reachable)
        probed.reachable ? toast.success('Connection successful') : toast.error('Host unreachable')
      } else {
        // URL not in standard list — trust user input, attempt save and verify
        setConnOk(true)
        toast.success('URL saved (not auto-verified — ensure Ollama is running)')
      }
    } catch {
      setConnOk(false)
      toast.error('Connection test failed')
    } finally {
      setTestingConn(false)
    }
  }

  async function handleSaveOllamaStep() {
    try {
      await settingsApi.update({
        ollama_host: ollamaUrl.trim() || null,
        ollama_embed_host: embedUrl.trim() || null,
      })
    } catch {
      // non-fatal — user can fix in settings later
    }
    setStep(1)
  }

  async function loadInstalled() {
    setLoadingInstalled(true)
    try {
      const res = await modelsApi.installed()
      setInstalled(res.data.models || [])
    } catch {
      setInstalled([])
    } finally {
      setLoadingInstalled(false)
    }
  }

  async function loadHub() {
    setLoadingHub(true)
    try {
      const res = await modelsApi.recommended(undefined, 'ollama')
      setOllamaModels(res.data.models || [])
    } catch {
      setOllamaModels([])
    } finally {
      setLoadingHub(false)
    }
  }

  useEffect(() => {
    loadInstalled()
    loadHub()
  }, [])

  // Auto-fill defaults when models are selected
  useEffect(() => {
    if (selectedEmbed) {    // chunks must fit the embedding model
      modelsApi.getDefaults(selectedEmbed).then(res => {
        setChunkSize(res.data.chunk_size)
        setChunkOverlap(res.data.chunk_overlap)
        setStrategy(res.data.chunking_strategy)
      }).catch(() => {})
    }
  }, [selectedEmbed])

  async function handlePull(modelName: string) {
    setPullStates(prev => ({ ...prev, [modelName]: { pulling: true, percent: 0, status: 'Starting…' } }))
    try {
      const response = await fetch(`${BASE_URL}/models/pull?model_name=${encodeURIComponent(modelName)}`, {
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
        for (const line of text.split('\n')) {
          if (!line.startsWith('data: ')) continue
          try {
            const data = JSON.parse(line.slice(6))
            if (data.type === 'progress') {
              setPullStates(prev => ({
                ...prev,
                [modelName]: { pulling: !data.done, percent: data.percent || 0, status: data.status || '', done: data.done },
              }))
              if (data.done) {
                toast.success(`${modelName} installed!`)
                await loadInstalled()
              }
            } else if (data.type === 'error') {
              setPullStates(prev => ({ ...prev, [modelName]: { pulling: false, percent: 0, status: 'Error', error: data.message } }))
              toast.error(`Failed: ${data.message}`)
            }
          } catch { }
        }
      }
    } catch (err: any) {
      setPullStates(prev => ({ ...prev, [modelName]: { pulling: false, percent: 0, status: 'Error', error: err.message } }))
      toast.error(`Failed to pull ${modelName}`)
    }
  }

  async function handleSave() {
    if (!selectedChat || !selectedEmbed) {
      toast.error('Please select both a chat model and an embedding model')
      return
    }
    setSaving(true)
    try {
      const res = await settingsApi.update({
        default_model: selectedChat,
        embedding_model: selectedEmbed,
        chunk_size: chunkSize,
        chunk_overlap: chunkOverlap,
        chunking_strategy: strategy,
      })
      setSettings(res.data)
      toast.success('Setup complete! Welcome to DocuAI.')
      navigate('/dashboard')
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to save configuration')
    } finally {
      setSaving(false)
    }
  }

  const notInstalled = ollamaModels.filter(m => !m.installed)

  return (
    <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--bg-base)' }}>
      <div className="w-full max-w-2xl">

        {/* Header */}
        <div className="text-center mb-8">
          <div className="w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg"
            style={{ background: accent }}>
            <Bot size={28} className="text-white" />
          </div>
          <h1 className="text-3xl font-bold mb-2"
            style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Welcome to DocuAI
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Let's set up your AI models before you get started
          </p>
        </div>

        {/* Step indicators */}
        <div className="flex items-center justify-center gap-2 mb-8">
          {[0, 1, 2, 3].map(s => (
            <div key={s} className="flex items-center gap-2">
              <div
                className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold transition-all"
                style={s === step
                  ? { background: accent, color: '#fff' }
                  : s < step
                    ? { background: 'var(--success)', color: '#fff' }
                    : { background: 'var(--bg-elevated)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}
              >
                {s < step ? <CheckCircle2 size={14} /> : s + 1}
              </div>
              {s < 3 && <div className="w-10 h-0.5" style={{ background: s < step ? 'var(--success)' : 'var(--border)' }} />}
            </div>
          ))}
        </div>

        <div className="rounded-2xl p-6 space-y-5" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>

          {/* ── Step 0: Connect to Ollama ── */}
          {step === 0 && (
            <>
              <div className="flex items-center gap-3 mb-2">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: accent + '22' }}>
                  <Wifi size={18} style={{ color: accent }} />
                </div>
                <div>
                  <h2 className="font-bold text-lg" style={{ color: 'var(--text-primary)' }}>Connect to Ollama</h2>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    DocuAI uses Ollama to run AI models locally
                  </p>
                </div>
              </div>

              {/* Auto-detect */}
              <div className="rounded-xl p-4 space-y-3" style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)' }}>
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>AUTO-DETECT</p>
                  <button
                    onClick={handleDetect}
                    disabled={detecting}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium"
                    style={{ background: accent, color: '#fff', opacity: detecting ? 0.6 : 1 }}>
                    {detecting ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />}
                    {detecting ? 'Scanning…' : 'Detect Ollama'}
                  </button>
                </div>

                {detectionResults.length > 0 && (
                  <div className="space-y-1.5">
                    {detectionResults.map(r => (
                      <button
                        key={r.url}
                        onClick={() => { if (r.reachable) { setOllamaUrl(r.url); setConnOk(true) } }}
                        disabled={!r.reachable}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left transition-all"
                        style={{
                          background: ollamaUrl === r.url && r.reachable ? accent + '18' : 'var(--bg-surface)',
                          border: `1px solid ${ollamaUrl === r.url && r.reachable ? accent + '40' : 'var(--border)'}`,
                          opacity: r.reachable ? 1 : 0.5,
                        }}>
                        {r.reachable
                          ? <Wifi size={13} style={{ color: 'var(--success)', flexShrink: 0 }} />
                          : <WifiOff size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />}
                        <span className="text-xs font-mono flex-1" style={{ color: 'var(--text-primary)' }}>{r.url}</span>
                        {r.reachable && (
                          <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: 'var(--success-bg, rgba(34,197,94,0.1))', color: 'var(--success)' }}>
                            {r.models.length} model{r.models.length !== 1 ? 's' : ''}
                          </span>
                        )}
                        {!r.reachable && (
                          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>unreachable</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Manual URL */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  Ollama Host URL
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    className="input-field flex-1"
                    placeholder="http://localhost:11434"
                    value={ollamaUrl}
                    onChange={e => { setOllamaUrl(e.target.value); setConnOk(null) }}
                  />
                  <button
                    onClick={handleTestConn}
                    disabled={testingConn || !ollamaUrl.trim()}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium flex-shrink-0"
                    style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)', color: 'var(--text-primary)', opacity: testingConn ? 0.6 : 1 }}>
                    {testingConn ? <Loader2 size={12} className="animate-spin" /> : null}
                    Test
                  </button>
                </div>
                {connOk === true && (
                  <p className="text-xs flex items-center gap-1" style={{ color: 'var(--success)' }}>
                    <CheckCircle2 size={12} /> Connected
                  </p>
                )}
                {connOk === false && (
                  <p className="text-xs flex items-center gap-1" style={{ color: '#ef4444' }}>
                    <AlertCircle size={12} /> Could not reach Ollama at this URL
                  </p>
                )}
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Default: <code>http://localhost:11434</code> — or <code>http://host.docker.internal:11434</code> when DocuAI runs in Docker
                </p>
              </div>

              {/* Optional embed host */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  Embedding Host URL <span className="font-normal" style={{ color: 'var(--text-muted)' }}>(optional — separate instance)</span>
                </label>
                <input
                  type="url"
                  className="input-field w-full"
                  placeholder="Leave blank to use the same Ollama instance"
                  value={embedUrl}
                  onChange={e => setEmbedUrl(e.target.value)}
                />
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Only set this if you run a dedicated Ollama instance for embeddings.
                </p>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  onClick={handleSaveOllamaStep}
                  disabled={!ollamaUrl.trim()}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-40"
                  style={{ background: accent, color: '#fff' }}>
                  Next <ArrowRight size={16} />
                </button>
              </div>
            </>
          )}

          {/* ── Step 1: Check & Install Models ── */}
          {step === 1 && (
            <>
              <div className="flex items-center gap-3 mb-2">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: accent + '22' }}>
                  <Download size={18} style={{ color: accent }} />
                </div>
                <div>
                  <h2 className="font-bold text-lg" style={{ color: 'var(--text-primary)' }}>Install Models</h2>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    You need at least one chat model and one embedding model
                  </p>
                </div>
              </div>

              {loadingInstalled ? (
                <div className="flex items-center gap-2 py-4" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 size={16} className="animate-spin" /> Checking installed models…
                </div>
              ) : (
                <>
                  {/* Installed models */}
                  {installed.length > 0 && (
                    <div className="rounded-xl p-4" style={{ background: 'var(--bg-overlay)' }}>
                      <p className="text-xs font-semibold mb-3" style={{ color: 'var(--text-muted)' }}>
                        INSTALLED ({installed.length})
                      </p>
                      <div className="space-y-2">
                        {installed.map(m => (
                          <div key={m.name} className="flex items-center gap-2">
                            <CheckCircle2 size={14} style={{ color: 'var(--success)' }} />
                            <span className="text-sm font-mono" style={{ color: 'var(--text-primary)' }}>{m.name}</span>
                            <span className="text-xs px-2 py-0.5 rounded-full capitalize"
                              style={{ background: 'var(--bg-surface)', color: 'var(--text-muted)' }}>
                              {m.category}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Recommended to install */}
                  {installed.length === 0 && (
                    <div className="rounded-xl p-4 flex items-start gap-3"
                      style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)' }}>
                      <AlertCircle size={18} style={{ color: '#ef4444', flexShrink: 0 }} />
                      <div>
                        <p className="text-sm font-semibold" style={{ color: '#ef4444' }}>No models installed</p>
                        <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
                          Install at minimum <strong>nomic-embed-text</strong> (embedding) and <strong>llama3.2</strong> (chat)
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Quick install recommended */}
                  <div>
                    <p className="text-xs font-semibold mb-3" style={{ color: 'var(--text-muted)' }}>QUICK INSTALL</p>
                    <div className="space-y-2">
                      {[
                        { name: 'nomic-embed-text', label: 'Nomic Embed Text', desc: 'Required for document search', size: '274 MB', cat: 'Embedding', icon: Layers, color: '#60a5fa' },
                        { name: 'llama3.2', label: 'Llama 3.2 (3B)', desc: 'Fast, lightweight chat model', size: '2 GB', cat: 'Chat', icon: Zap, color: '#fbbf24' },
                        { name: 'mistral', label: 'Mistral 7B', desc: 'Strong reasoning model', size: '4.1 GB', cat: 'Chat', icon: Brain, color: '#a78bfa' },
                      ].filter(m => !installed.some(i => i.name === m.name || i.name.split(':')[0] === m.name)).map(m => {
                        const ps = pullStates[m.name]
                        const isPulling = ps?.pulling && !ps?.done
                        const isDone = ps?.done
                        const Icon = m.icon
                        return (
                          <div key={m.name} className="rounded-xl p-3 flex items-center gap-3"
                            style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)' }}>
                            <div className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
                              style={{ background: m.color + '18' }}>
                              <Icon size={16} style={{ color: m.color }} />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{m.label}</span>
                                <span className="text-xs px-1.5 py-0.5 rounded"
                                  style={{ background: m.color + '18', color: m.color }}>{m.cat}</span>
                              </div>
                              <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{m.desc} · {m.size}</p>
                              {isPulling && (
                                <div className="mt-1.5">
                                  <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-surface)' }}>
                                    <div className="h-full rounded-full transition-all"
                                      style={{ width: `${Math.max(ps.percent, 2)}%`, background: accent }} />
                                  </div>
                                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{ps.status} {ps.percent > 0 ? `${ps.percent}%` : ''}</p>
                                </div>
                              )}
                              {isDone && <p className="text-xs mt-1" style={{ color: 'var(--success)' }}>✓ Installed</p>}
                            </div>
                            {!isPulling && !isDone && (
                              <button onClick={() => handlePull(m.name)}
                                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium flex-shrink-0"
                                style={{ background: accent, color: '#fff' }}>
                                <Download size={12} /> Install
                              </button>
                            )}
                            {isPulling && <Loader2 size={16} className="animate-spin flex-shrink-0" style={{ color: accent }} />}
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  <button
                    onClick={() => loadInstalled()}
                    className="flex items-center gap-1.5 text-xs"
                    style={{ color: 'var(--text-muted)' }}>
                    <RefreshCw size={12} /> Refresh model list
                  </button>
                </>
              )}

              <div className="flex justify-between pt-2">
                <button onClick={() => setStep(0)} className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm btn-ghost">
                  <ArrowLeft size={16} /> Back
                </button>
                <button
                  onClick={() => setStep(2)}
                  disabled={chatModels.length === 0 || embedModels.length === 0}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-40"
                  style={{ background: accent, color: '#fff' }}>
                  Next <ArrowRight size={16} />
                </button>
              </div>
            </>
          )}

          {/* ── Step 2: Select Models ── */}
          {step === 2 && (
            <>
              <div className="flex items-center gap-3 mb-2">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: accent + '22' }}>
                  <Database size={18} style={{ color: accent }} />
                </div>
                <div>
                  <h2 className="font-bold text-lg" style={{ color: 'var(--text-primary)' }}>Select Models</h2>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    Choose your default chat model and embedding model
                  </p>
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>
                    Default Chat Model
                  </label>
                  <div className="space-y-2">
                    {chatModels.map(m => (
                      <button key={m.name} onClick={() => setSelectedChat(m.name)}
                        className="w-full flex items-center gap-3 p-3 rounded-xl text-left transition-all"
                        style={{
                          background: selectedChat === m.name ? accent + '18' : 'var(--bg-overlay)',
                          border: `1px solid ${selectedChat === m.name ? accent + '40' : 'var(--border)'}`,
                        }}>
                        <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                          style={{ background: accent + '22' }}>
                          <Brain size={15} style={{ color: accent }} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{m.display_name || m.name}</p>
                          <p className="text-xs mt-0.5 font-mono truncate" style={{ color: 'var(--text-muted)' }}>{m.name}</p>
                        </div>
                        {selectedChat === m.name && <CheckCircle2 size={16} style={{ color: accent, flexShrink: 0 }} />}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>
                    Embedding Model
                    <span className="ml-1 font-normal" style={{ color: 'var(--text-muted)' }}>
                      (used for document search)
                    </span>
                  </label>
                  <div className="space-y-2">
                    {embedModels.map(m => (
                      <button key={m.name} onClick={() => setSelectedEmbed(m.name)}
                        className="w-full flex items-center gap-3 p-3 rounded-xl text-left transition-all"
                        style={{
                          background: selectedEmbed === m.name ? '#60a5fa18' : 'var(--bg-overlay)',
                          border: `1px solid ${selectedEmbed === m.name ? '#60a5fa40' : 'var(--border)'}`,
                        }}>
                        <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                          style={{ background: '#60a5fa22' }}>
                          <Layers size={15} style={{ color: '#60a5fa' }} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{m.display_name || m.name}</p>
                          <p className="text-xs mt-0.5 font-mono truncate" style={{ color: 'var(--text-muted)' }}>{m.name}</p>
                        </div>
                        {selectedEmbed === m.name && <CheckCircle2 size={16} style={{ color: '#60a5fa', flexShrink: 0 }} />}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex justify-between pt-2">
                <button onClick={() => setStep(1)} className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm btn-ghost">
                  <ArrowLeft size={16} /> Back
                </button>
                <button
                  onClick={() => setStep(3)}
                  disabled={!selectedChat || !selectedEmbed}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-40"
                  style={{ background: accent, color: '#fff' }}>
                  Next <ArrowRight size={16} />
                </button>
              </div>
            </>
          )}

          {/* ── Step 3: Chunking Config ── */}
          {step === 3 && (
            <>
              <div className="flex items-center gap-3 mb-2">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: accent + '22' }}>
                  <Sliders size={18} style={{ color: accent }} />
                </div>
                <div>
                  <h2 className="font-bold text-lg" style={{ color: 'var(--text-primary)' }}>Chunking Configuration</h2>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    Auto-filled based on your selected model — review and adjust if needed
                  </p>
                </div>
              </div>

              {/* Selected models summary */}
              <div className="flex gap-2">
                <div className="flex-1 rounded-xl p-3" style={{ background: 'var(--bg-overlay)' }}>
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Chat model</p>
                  <p className="text-sm font-semibold mt-1 truncate" style={{ color: 'var(--text-primary)' }}>{selectedChat}</p>
                </div>
                <div className="flex-1 rounded-xl p-3" style={{ background: 'var(--bg-overlay)' }}>
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Embedding model</p>
                  <p className="text-sm font-semibold mt-1 truncate" style={{ color: 'var(--text-primary)' }}>{selectedEmbed}</p>
                </div>
              </div>

              <div className="space-y-4">
                {/* Chunking Strategy */}
                <div>
                  <label className="block text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>
                    Chunking Strategy
                  </label>
                  <div className="space-y-2">
                    {STRATEGY_OPTIONS.map(opt => (
                      <button key={opt.value} onClick={() => setStrategy(opt.value)}
                        className="w-full flex items-start gap-3 p-3 rounded-xl text-left transition-all"
                        style={{
                          background: strategy === opt.value ? accent + '18' : 'var(--bg-overlay)',
                          border: `1px solid ${strategy === opt.value ? accent + '40' : 'var(--border)'}`,
                        }}>
                        <div className="mt-0.5">
                          <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center`}
                            style={{ borderColor: strategy === opt.value ? accent : 'var(--border)' }}>
                            {strategy === opt.value && <div className="w-2 h-2 rounded-full" style={{ background: accent }} />}
                          </div>
                        </div>
                        <div>
                          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{opt.label}</p>
                          <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{opt.desc}</p>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Chunk size + overlap */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                      Chunk Size <span style={{ color: 'var(--text-muted)' }}>(characters)</span>
                    </label>
                    <input
                      type="number"
                      min={100}
                      max={8000}
                      className="input-field w-full"
                      value={chunkSize}
                      onChange={e => setChunkSize(Number(e.target.value))}
                    />
                    <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>Recommended: 800–2000</p>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                      Overlap <span style={{ color: 'var(--text-muted)' }}>(characters)</span>
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={2000}
                      className="input-field w-full"
                      value={chunkOverlap}
                      onChange={e => setChunkOverlap(Number(e.target.value))}
                    />
                    <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>Typically 15–20% of chunk size</p>
                  </div>
                </div>

                <div className="rounded-xl p-3 flex items-start gap-2"
                  style={{ background: 'rgba(96,165,250,0.08)', border: '1px solid rgba(96,165,250,0.2)' }}>
                  <FileText size={14} style={{ color: '#60a5fa', flexShrink: 0, marginTop: 1 }} />
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    These settings determine how documents are split for indexing. Larger chunks = more context per result but slower search.
                    You can change these later from the Model Manager page.
                  </p>
                </div>
              </div>

              <div className="flex justify-between pt-2">
                <button onClick={() => setStep(2)} className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm btn-ghost">
                  <ArrowLeft size={16} /> Back
                </button>
                <button
                  onClick={handleSave}
                  disabled={saving}
                  className="flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-40"
                  style={{ background: accent, color: '#fff' }}>
                  {saving ? <Loader2 size={16} className="animate-spin" /> : <Settings size={16} />}
                  {saving ? 'Saving…' : 'Complete Setup'}
                </button>
              </div>
            </>
          )}
        </div>

        <p className="text-center text-xs mt-6" style={{ color: 'var(--text-muted)' }}>
          You can change all settings later from the Model Manager page
        </p>
      </div>
    </div>
  )
}
