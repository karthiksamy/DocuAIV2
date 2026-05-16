import { useState, useEffect, useRef, useCallback } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from 'react-query'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Send, Plus, Trash2, Bot, User, Loader2, Copy, Mail,
  FileUp, X as XIcon, Square, CheckCircle2, Paperclip,
  FileText, Download, PenLine, Clipboard, Wand2, ChevronDown,
  MessageSquareReply, Info, BarChart2, Star, RotateCcw,
  ArrowLeftRight, Library,
} from 'lucide-react'
import { letterAssistApi, streamLetter, streamRephrase, exportApi } from '../services/api'
import { useAuthStore } from '../store/authStore'
import toast from 'react-hot-toast'
import clsx from 'clsx'

interface LocalMessage {
  id?: number
  role: 'user' | 'assistant'
  content: string
  attachment_name?: string
  isStreaming?: boolean
  created_at?: string
}

interface DraftFile {
  name: string
  text: string
  truncated: boolean
}

interface SmartReplyOption {
  strategy: string
  subject: string
  opening: string
}

interface KeyInfo {
  people: string[]
  organisations: string[]
  dates: string[]
  deadlines: string[]
  reference_numbers: string[]
  addresses: string[]
  amounts: string[]
  key_facts: string[]
}

interface ToneResult {
  formality: { score: number; label: string }
  sentiment: { label: string; detail: string }
  reading_grade: { level: string; detail: string }
  suggestions: string[]
}

// ── Template library data ─────────────────────────────────────────────────────

const TEMPLATE_LIBRARY: Record<string, { label: string; prompt: string }[]> = {
  'Immigration & Visa': [
    { label: 'Visitor Visa Application', prompt: 'Draft a formal visitor visa application letter. I am applying to visit [country] for [purpose] from [start date] to [end date]. My name is [name], passport number [number].' },
    { label: 'Student Visa Support Letter', prompt: 'Draft a support letter for a student visa application. The applicant is [name], enrolled at [institution] for [course], starting [date].' },
    { label: 'Sponsor Letter (Family Visit)', prompt: 'Draft a sponsorship letter for a family member visiting. I am [your name], residing at [address], and I am sponsoring [relative name and relationship] to visit from [date] to [date].' },
    { label: 'Character Reference (Visa)', prompt: 'Draft a character reference letter for a visa application for [name]. I have known them for [duration] in the capacity of [relationship].' },
  ],
  'Legal & Government': [
    { label: 'Statutory Declaration', prompt: 'Draft a formal statutory declaration. I, [full name], residing at [address], solemnly declare the following facts: [key facts].' },
    { label: 'Freedom of Information Request', prompt: 'Draft a Freedom of Information request letter to [department/authority] requesting access to documents relating to [topic/reference].' },
    { label: 'Formal Complaint Letter', prompt: 'Draft a formal complaint letter to [organisation] regarding [issue]. The incident occurred on [date]. I have already attempted to resolve this by [previous steps].' },
    { label: 'Legal Demand / Notice', prompt: 'Draft a formal legal demand letter to [recipient] regarding [matter]. I require [action/payment/remedy] by [deadline].' },
  ],
  'Employment': [
    { label: 'Employment Verification Letter', prompt: 'Draft an employment verification letter confirming that [employee name] is employed at [company] as [position] since [start date] with a salary of [amount].' },
    { label: 'Resignation Letter', prompt: 'Draft a professional resignation letter from [name] to [manager/company]. Last working day to be [date]. Include thanks for the opportunity.' },
    { label: 'Job Application Cover Letter', prompt: 'Draft a cover letter applying for the position of [job title] at [company]. My background is in [field] with [years] of experience in [skills].' },
    { label: 'Reference Letter (Employee)', prompt: 'Draft a reference letter for [employee name] who worked at [company] as [role] from [dates]. Highlight their skills in [skills].' },
  ],
  'Tenancy & Property': [
    { label: 'Rental Application Letter', prompt: 'Draft a rental application letter for [property address]. I am [name], employed as [job] earning [income], and I am looking for a [term] tenancy.' },
    { label: 'Notice to Vacate (Tenant)', prompt: 'Draft a notice to vacate from tenant [name] to landlord [name] for property [address]. Vacating on [date] as per [notice period] requirement.' },
    { label: 'Maintenance Request Letter', prompt: 'Draft a formal maintenance request letter to [landlord/agent] for property [address] regarding [issue]. The problem started on [date].' },
    { label: 'Tenancy Dispute Letter', prompt: 'Draft a formal letter disputing [bond deduction/rent increase/maintenance refusal] from [landlord name] regarding property [address].' },
  ],
  'Business': [
    { label: 'Business Proposal Letter', prompt: 'Draft a business proposal letter to [company name] proposing [service/product/partnership]. Our company [your company] can offer [value proposition].' },
    { label: 'Invoice Dispute Letter', prompt: 'Draft a formal letter disputing invoice [number] from [supplier] dated [date] for [amount]. The dispute is regarding [reason].' },
    { label: 'Contract Termination Letter', prompt: 'Draft a contract termination letter to [company] for contract [reference/description]. Termination effective [date] as per clause [clause] of the agreement.' },
    { label: 'Letter of Intent', prompt: 'Draft a letter of intent for [purpose: purchase/partnership/employment]. The key terms are [terms]. Subject to formal agreement by [date].' },
  ],
}

// ── Simple word-diff utility ──────────────────────────────────────────────────

function computeWordDiff(original: string, improved: string): { word: string; status: 'same' | 'removed' | 'added' }[] {
  const origWords = original.split(/(\s+)/)
  const impWords  = improved.split(/(\s+)/)
  // LCS-based diff — keep it lightweight for in-browser use
  const m = origWords.length, n = impWords.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    dp[i][j] = origWords[i - 1] === impWords[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1])
  }
  const result: { word: string; status: 'same' | 'removed' | 'added' }[] = []
  let i = m, j = n
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && origWords[i - 1] === impWords[j - 1]) {
      result.unshift({ word: origWords[i - 1], status: 'same' }); i--; j--
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.unshift({ word: impWords[j - 1], status: 'added' }); j--
    } else {
      result.unshift({ word: origWords[i - 1], status: 'removed' }); i--
    }
  }
  return result
}

// ── Typing dots ───────────────────────────────────────────────────────────────

function TypingIndicator() {
  return (
    <div className="flex gap-1.5 items-center px-1">
      {[0, 1, 2].map(i => (
        <div key={i} className="typing-dot w-1.5 h-1.5 rounded-full"
          style={{ background: 'var(--accent)', animationDelay: `${i * 0.15}s` }} />
      ))}
    </div>
  )
}

// ── Message bubble ────────────────────────────────────────────────────────────

function MessageBubble({
  msg, msgIdx, onCopy, onExport, onAnalyzeTone, onStar, onSaveVersion, isStarred,
}: {
  msg: LocalMessage
  msgIdx: number
  onCopy: (text: string) => void
  onExport?: (text: string) => void
  onAnalyzeTone?: (text: string) => void
  onStar?: (idx: number) => void
  onSaveVersion?: (text: string) => void
  isStarred?: boolean
}) {
  const isUser = msg.role === 'user'

  return (
    <div className={clsx('flex gap-3 group', isUser ? 'flex-row-reverse' : 'flex-row')}>
      {/* Avatar */}
      <div className={clsx(
        'flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center',
        isUser ? 'text-white' : 'text-white',
      )} style={{ background: isUser ? 'var(--accent)' : 'linear-gradient(135deg, #059669, #10b981)' }}>
        {isUser ? <User size={14} /> : <Bot size={14} />}
      </div>

      {/* Bubble */}
      <div className={clsx(
        'max-w-[82%] rounded-2xl px-4 py-3 text-sm relative',
        isUser ? 'rounded-tr-sm' : 'rounded-tl-sm',
      )} style={{
        background: isUser ? 'var(--accent)' : 'var(--bg-surface)',
        color: isUser ? '#fff' : 'var(--text-primary)',
        border: isUser ? 'none' : `1px solid ${isStarred ? 'rgba(250,204,21,0.5)' : 'var(--border-subtle)'}`,
        boxShadow: isStarred ? '0 0 0 2px rgba(250,204,21,0.2)' : undefined,
      }}>
        {/* Attachment badge */}
        {msg.attachment_name && isUser && (
          <div className="flex items-center gap-1.5 mb-2 px-2 py-1 rounded-md text-xs"
            style={{ background: 'rgba(255,255,255,0.15)' }}>
            <Paperclip size={11} />
            <span className="truncate max-w-[180px]">{msg.attachment_name}</span>
          </div>
        )}

        {isUser ? (
          <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
        ) : msg.isStreaming && !msg.content ? (
          <TypingIndicator />
        ) : (
          <div className="prose prose-sm max-w-none letter-prose">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
          </div>
        )}

        {/* Action buttons for assistant messages */}
        {!isUser && msg.content && !msg.isStreaming && (
          <div className="flex flex-wrap items-center gap-1 mt-2 pt-2 border-t"
            style={{ borderColor: 'var(--border-subtle)' }}>
            <button onClick={() => onCopy(msg.content)}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors hover:bg-black/5"
              style={{ color: 'var(--text-muted)' }} title="Copy text">
              <Copy size={11} /> Copy
            </button>
            {onExport && (
              <button onClick={() => onExport(msg.content)}
                className="flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors hover:bg-black/5"
                style={{ color: 'var(--text-muted)' }} title="Download as Word document">
                <Download size={11} /> DOCX
              </button>
            )}
            {onAnalyzeTone && (
              <button onClick={() => onAnalyzeTone(msg.content)}
                className="flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors hover:bg-black/5"
                style={{ color: 'var(--text-muted)' }} title="Analyze tone & formality">
                <BarChart2 size={11} /> Tone
              </button>
            )}
            {onSaveVersion && (
              <button onClick={() => onSaveVersion(msg.content)}
                className="flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors hover:bg-black/5"
                style={{ color: 'var(--text-muted)' }} title="Save as version snapshot">
                <RotateCcw size={11} /> Save ver.
              </button>
            )}
            {onStar && (
              <button onClick={() => onStar(msgIdx)}
                className="flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors hover:bg-black/5"
                style={{ color: isStarred ? '#f59e0b' : 'var(--text-muted)' }}
                title={isStarred ? 'Unpin message' : 'Pin as final version'}>
                <Star size={11} fill={isStarred ? '#f59e0b' : 'none'} />
                {isStarred ? 'Pinned' : 'Pin'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function LetterAssistPage() {
  const { sessionId: paramSessionId } = useParams<{ sessionId?: string }>()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const currentUser = useAuthStore(s => s.user)

  const [messages, setMessages]       = useState<LocalMessage[]>([])
  const [input, setInput]             = useState('')
  const [sessionId, setSessionId]     = useState<number | null>(
    paramSessionId ? parseInt(paramSessionId, 10) : null
  )
  const [isStreaming, setIsStreaming]  = useState(false)
  const [abortCtrl, setAbortCtrl]     = useState<AbortController | null>(null)

  // Draft file state
  const [draft, setDraft]             = useState<DraftFile | null>(null)
  const [uploadingDraft, setUploadingDraft] = useState(false)

  // Paste & rephrase mode
  const [pasteMode, setPasteMode]     = useState(false)
  const [pasteContent, setPasteContent] = useState('')

  // Smart Reply
  const [smartReplies, setSmartReplies]       = useState<SmartReplyOption[] | null>(null)
  const [loadingSmartReply, setLoadingSmartReply] = useState(false)

  // Key Info Extractor
  const [keyInfo, setKeyInfo]         = useState<KeyInfo | null>(null)
  const [loadingKeyInfo, setLoadingKeyInfo] = useState(false)
  const [keyInfoOpen, setKeyInfoOpen] = useState(false)

  // Tone Analyzer
  const [toneResult, setToneResult]   = useState<ToneResult | null>(null)
  const [loadingTone, setLoadingTone] = useState(false)
  const [toneOpen, setToneOpen]       = useState(false)

  // Starred (pinned) messages
  const [starred, setStarred]         = useState<Set<number>>(new Set())

  // Version history per session: map of index → content snapshots
  const [versions, setVersions]       = useState<string[]>([])
  const [showVersions, setShowVersions] = useState(false)

  // Side-by-side diff after rephrase
  const [diffOriginal, setDiffOriginal]   = useState<string>('')
  const [diffImproved, setDiffImproved]   = useState<string>('')
  const [showDiff, setShowDiff]           = useState(false)

  // Template Library
  const [showTemplates, setShowTemplates] = useState(false)
  const [templateCategory, setTemplateCategory] = useState<string | null>(null)

  const fileInputRef     = useRef<HTMLInputElement>(null)
  const pasteTextareaRef = useRef<HTMLTextAreaElement>(null)
  const bottomRef      = useRef<HTMLDivElement>(null)
  const textareaRef    = useRef<HTMLTextAreaElement>(null)

  // ── Sessions list ──────────────────────────────────────────────────────────
  const { data: sessions = [], refetch: refetchSessions } = useQuery(
    'letter-sessions',
    () => letterAssistApi.sessions().then(r => r.data),
    { refetchOnWindowFocus: false }
  )

  // ── Load messages when sessionId changes ──────────────────────────────────
  useEffect(() => {
    if (!sessionId) { setMessages([]); return }
    letterAssistApi.messages(sessionId).then(r => {
      setMessages(r.data.map((m: any) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        attachment_name: m.attachment_name,
        created_at: m.created_at,
      })))
    }).catch(() => {})
  }, [sessionId])

  // ── Sync URL param → state ─────────────────────────────────────────────────
  useEffect(() => {
    const id = paramSessionId ? parseInt(paramSessionId, 10) : null
    setSessionId(id)
    setDraft(null)
  }, [paramSessionId])

  // ── Auto-scroll ────────────────────────────────────────────────────────────
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // ── Auto-resize textarea ───────────────────────────────────────────────────
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`
  }, [input])

  // ── File upload ────────────────────────────────────────────────────────────
  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''

    setUploadingDraft(true)
    setSmartReplies(null)
    setKeyInfo(null)
    setToneResult(null)
    try {
      const res = await letterAssistApi.extractText(file)
      const { text, filename, truncated } = res.data
      setDraft({ name: filename, text, truncated })
      if (truncated) toast('File was truncated to 12 000 characters to fit the context window.', { icon: '⚠️' })
      else toast.success(`Draft loaded: ${filename}`)

      // Auto-run Key Info Extractor in background
      letterAssistApi.extractInfo(text).then(r => {
        setKeyInfo(r.data)
        setKeyInfoOpen(true)
      }).catch(() => {})
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to read file')
    } finally {
      setUploadingDraft(false)
    }
  }, [])

  // ── Rephrase quick action — pure LLM, no session history, no RAG ─────────
  const handleQuickAction = useCallback((action: string) => {
    if (!pasteContent.trim() || isStreaming) return

    const text = pasteContent.trim()
    setDiffOriginal(text)
    setDiffImproved('')
    setShowDiff(false)

    const userMsg: LocalMessage = { role: 'user', content: `**${action}**\n\n${text}`, attachment_name: undefined }
    setMessages(prev => [...prev, userMsg, { role: 'assistant', content: '', isStreaming: true }])
    setIsStreaming(true)
    setPasteMode(false)
    setPasteContent('')

    let accumulated = ''
    const ctrl = streamRephrase(
      { text, instruction: action },
      (token) => {
        accumulated += token
        setMessages(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'assistant') updated[updated.length - 1] = { ...last, content: last.content + token, isStreaming: true }
          return updated
        })
      },
      () => {
        setIsStreaming(false)
        setMessages(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'assistant') updated[updated.length - 1] = { ...last, isStreaming: false }
          return updated
        })
        if (accumulated.trim()) {
          setDiffImproved(accumulated.trim())
          setShowDiff(true)
        }
        setAbortCtrl(null)
      },
      (err) => {
        setIsStreaming(false)
        setMessages(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'assistant') updated[updated.length - 1] = { ...last, content: `Error: ${err}`, isStreaming: false }
          return updated
        })
        setAbortCtrl(null)
      }
    )
    setAbortCtrl(ctrl)
  }, [pasteContent, isStreaming])

  // ── Send ──────────────────────────────────────────────────────────────────
  const handleSend = useCallback(() => {
    const text = input.trim()
    if (!text || isStreaming) return

    const userMsg: LocalMessage = {
      role: 'user',
      content: text,
      attachment_name: draft?.name,
    }
    setMessages(prev => [...prev, userMsg])

    const assistantMsg: LocalMessage = { role: 'assistant', content: '', isStreaming: true }
    setMessages(prev => [...prev, assistantMsg])

    setInput('')
    setDraft(null)
    setIsStreaming(true)

    const ctrl = streamLetter(
      {
        session_id: sessionId ?? undefined,
        message: text,
        draft_text: draft?.text,
        attachment_name: draft?.name,
      },
      (token) => {
        setMessages(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'assistant') {
            updated[updated.length - 1] = { ...last, content: last.content + token, isStreaming: true }
          }
          return updated
        })
      },
      ({ session_id }) => {
        setIsStreaming(false)
        setMessages(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'assistant') {
            updated[updated.length - 1] = { ...last, isStreaming: false }
            // Auto-save version for rephrase-style prompts
            const userMsg = updated[updated.length - 2]
            const lowerMsg = (userMsg?.content || '').toLowerCase()
            if (lowerMsg.includes('rephrase') || lowerMsg.includes('improve') ||
                lowerMsg.includes('rewrite') || lowerMsg.includes('correct') ||
                lowerMsg.includes('fix grammar')) {
              setVersions(v => [...v, last.content + (last.content ? '' : '')])
            }
          }
          return updated
        })
        if (session_id && !sessionId) {
          setSessionId(session_id)
          navigate(`/letter-assist/${session_id}`, { replace: true })
          refetchSessions()
        } else {
          refetchSessions()
        }
        setAbortCtrl(null)
      },
      (err) => {
        setIsStreaming(false)
        setMessages(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'assistant') {
            updated[updated.length - 1] = { ...last, content: `Error: ${err}`, isStreaming: false }
          }
          return updated
        })
        setAbortCtrl(null)
      }
    )

    setAbortCtrl(ctrl)
  }, [input, isStreaming, sessionId, draft, navigate, refetchSessions])

  // ── Stop ──────────────────────────────────────────────────────────────────
  const handleStop = () => {
    abortCtrl?.abort()
    setIsStreaming(false)
    setMessages(prev => {
      const updated = [...prev]
      const last = updated[updated.length - 1]
      if (last?.role === 'assistant') {
        updated[updated.length - 1] = { ...last, isStreaming: false }
      }
      return updated
    })
    setAbortCtrl(null)
  }

  // ── Copy ──────────────────────────────────────────────────────────────────
  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text)
    toast.success('Copied to clipboard')
  }

  // ── Smart Reply ───────────────────────────────────────────────────────────
  const handleSmartReply = useCallback(async () => {
    if (!draft || loadingSmartReply) return
    setLoadingSmartReply(true)
    setSmartReplies(null)
    try {
      const res = await letterAssistApi.smartReply(draft.text)
      setSmartReplies(res.data.replies || [])
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Smart Reply failed')
    } finally {
      setLoadingSmartReply(false)
    }
  }, [draft, loadingSmartReply])

  const handleUseReply = useCallback((reply: SmartReplyOption) => {
    const prompt = `Subject: ${reply.subject}\n\n${reply.opening}`
    setInput(prompt)
    setSmartReplies(null)
    setTimeout(() => textareaRef.current?.focus(), 50)
  }, [])

  // ── Key Info Extractor ────────────────────────────────────────────────────
  const handleExtractInfo = useCallback(async () => {
    if (!draft || loadingKeyInfo) return
    setLoadingKeyInfo(true)
    try {
      const res = await letterAssistApi.extractInfo(draft.text)
      setKeyInfo(res.data)
      setKeyInfoOpen(true)
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Info extraction failed')
    } finally {
      setLoadingKeyInfo(false)
    }
  }, [draft, loadingKeyInfo])

  const handleInsertInfo = useCallback((item: string) => {
    setInput(prev => prev ? `${prev} ${item}` : item)
    setTimeout(() => textareaRef.current?.focus(), 50)
  }, [])

  // ── Tone Analyzer ─────────────────────────────────────────────────────────
  const handleAnalyzeTone = useCallback(async (text: string) => {
    if (loadingTone) return
    setLoadingTone(true)
    setToneOpen(false)
    try {
      const res = await letterAssistApi.analyzeTone(text)
      setToneResult(res.data)
      setToneOpen(true)
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Tone analysis failed')
    } finally {
      setLoadingTone(false)
    }
  }, [loadingTone])

  // ── Star / Pin message ────────────────────────────────────────────────────
  const handleToggleStar = useCallback((idx: number) => {
    setStarred(prev => {
      const next = new Set(prev)
      if (next.has(idx)) next.delete(idx)
      else next.add(idx)
      return next
    })
  }, [])

  // ── Version History ───────────────────────────────────────────────────────
  const handleSaveVersion = useCallback((content: string) => {
    setVersions(prev => [...prev, content])
    toast.success('Version saved')
  }, [])

  const handleRestoreVersion = useCallback((content: string) => {
    setMessages(prev => {
      const updated = [...prev]
      // Insert the restored version as a new assistant message
      updated.push({ role: 'assistant', content, isStreaming: false })
      return updated
    })
    setShowVersions(false)
    toast.success('Version restored')
  }, [])

  // ── Export as DOCX ────────────────────────────────────────────────────────
  const handleExport = async (content: string) => {
    try {
      const title = sessions.find((s: any) => s.id === sessionId)?.title || 'Letter'
      const res = await exportApi.generate(content, 'docx', title)
      const url = URL.createObjectURL(new Blob([res.data]))
      const a   = document.createElement('a')
      a.href    = url
      a.download = `${title.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.docx`
      a.click()
      URL.revokeObjectURL(url)
      toast.success('DOCX downloaded')
    } catch {
      toast.error('Export failed')
    }
  }

  // ── New session ───────────────────────────────────────────────────────────
  const handleNewSession = () => {
    setSessionId(null)
    setMessages([])
    setDraft(null)
    setInput('')
    navigate('/letter-assist', { replace: true })
  }

  // ── Delete session ────────────────────────────────────────────────────────
  const handleDeleteSession = async (id: number, e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!confirm('Delete this letter session?')) return
    try {
      await letterAssistApi.deleteSession(id)
      refetchSessions()
      if (sessionId === id) handleNewSession()
      toast.success('Session deleted')
    } catch {
      toast.error('Failed to delete session')
    }
  }

  // ── Key handler ───────────────────────────────────────────────────────────
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const isEmpty = messages.length === 0

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="flex h-full" style={{ background: 'var(--bg-base)' }}>

      {/* ── Left sidebar ─────────────────────────────────────────────────── */}
      <aside className="hidden lg:flex flex-col w-64 flex-shrink-0 border-r"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>

        {/* Header */}
        <div className="flex items-center gap-2 p-4 border-b flex-shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="w-7 h-7 rounded-lg flex items-center justify-center text-white"
            style={{ background: 'linear-gradient(135deg, #059669, #10b981)' }}>
            <Mail size={14} />
          </div>
          <span className="font-bold text-sm" style={{ color: 'var(--text-primary)' }}>LetterAssist</span>
          <button
            onClick={handleNewSession}
            className="ml-auto p-1.5 rounded-lg transition-colors"
            style={{ color: 'var(--text-muted)' }}
            title="New letter"
          >
            <Plus size={16} />
          </button>
        </div>

        {/* Session list */}
        <nav className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {(sessions as any[]).length === 0 && (
            <p className="text-xs px-3 py-4 text-center" style={{ color: 'var(--text-muted)' }}>
              No sessions yet. Start writing!
            </p>
          )}
          {(sessions as any[]).map((s: any) => (
            <button
              key={s.id}
              onClick={() => navigate(`/letter-assist/${s.id}`)}
              className={clsx(
                'w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-left text-xs font-medium group transition-all',
                sessionId === s.id ? 'text-white' : 'hover:text-white'
              )}
              style={sessionId === s.id
                ? { background: 'linear-gradient(135deg, #059669, #10b981)', color: 'white' }
                : { color: 'var(--text-secondary)' }
              }
            >
              <PenLine size={12} className="flex-shrink-0" />
              <span className="flex-1 truncate">{s.title || 'Untitled'}</span>
              <span
                onClick={e => handleDeleteSession(s.id, e)}
                className={clsx(
                  'hidden group-hover:flex p-0.5 rounded transition-colors',
                  sessionId === s.id ? 'text-white/70 hover:text-white' : 'text-red-400'
                )}
                title="Delete"
              >
                <Trash2 size={11} />
              </span>
            </button>
          ))}
        </nav>

        {/* Footer hint */}
        <div className="p-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            All letters are composed locally — no data leaves your server.
          </p>
        </div>
      </aside>

      {/* ── Main area ────────────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0">

        {/* Mobile header */}
        <div className="lg:hidden flex items-center gap-3 px-4 py-3 border-b flex-shrink-0"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
          <div className="w-7 h-7 rounded-lg flex items-center justify-center text-white"
            style={{ background: 'linear-gradient(135deg, #059669, #10b981)' }}>
            <Mail size={14} />
          </div>
          <span className="font-bold text-sm flex-1" style={{ color: 'var(--text-primary)' }}>LetterAssist</span>
          <button onClick={handleNewSession} className="p-1.5 rounded-lg" style={{ color: 'var(--text-muted)' }}>
            <Plus size={16} />
          </button>
        </div>

        {/* ── Messages ─────────────────────────────────────────────────── */}
        <div className="flex-1 overflow-y-auto">
          {isEmpty ? (
            /* Welcome / empty state */
            <div className="flex flex-col items-center justify-center h-full px-6 text-center gap-8">
              <div>
                <div className="w-16 h-16 rounded-2xl mx-auto mb-4 flex items-center justify-center shadow-lg"
                  style={{ background: 'linear-gradient(135deg, #059669, #10b981)' }}>
                  <Mail size={28} className="text-white" />
                </div>
                <h2 className="text-xl font-bold mb-2" style={{ color: 'var(--text-primary)' }}>
                  LetterAssist
                </h2>
                <p className="text-sm max-w-sm" style={{ color: 'var(--text-muted)' }}>
                  Draft, edit, and improve professional letters and emails — all locally, nothing shared online.
                </p>
              </div>

              {/* Mode cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-xl">
                {[
                  {
                    icon: FileUp,
                    label: 'Use uploaded letter format',
                    sub: 'Upload a template, then ask to fill / complete it',
                    prompt: '',
                    upload: true,
                  },
                  {
                    icon: FileText,
                    label: 'Draft from a reference document',
                    sub: 'Upload any document, then ask to prepare a reply or letter',
                    prompt: 'Prepare a formal reply letter based on the uploaded document.',
                    upload: true,
                  },
                  {
                    icon: PenLine,
                    label: 'Correct / improve pasted content',
                    sub: 'Paste text and ask to correct grammar, tone, or clarity',
                    prompt: 'Please correct and improve the tone and clarity of the following content:\n\n',
                    upload: false,
                  },
                  {
                    icon: Mail,
                    label: 'Prepare a letter from scratch',
                    sub: 'Searches your uploaded documents for relevant context automatically',
                    prompt: 'Prepare a formal letter regarding ',
                    upload: false,
                  },
                ].map(({ icon: Icon, label, sub, prompt, upload }) => (
                  <button
                    key={label}
                    onClick={() => {
                      if (upload) fileInputRef.current?.click()
                      if (prompt) setInput(prompt)
                    }}
                    className="flex items-start gap-3 p-3 rounded-xl text-left text-xs transition-all hover:scale-[1.01]"
                    style={{
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Icon size={14} className="flex-shrink-0 mt-0.5" style={{ color: '#10b981' }} />
                    <div>
                      <p className="font-medium" style={{ color: 'var(--text-primary)' }}>{label}</p>
                      <p className="mt-0.5 opacity-70">{sub}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto px-4 py-6 space-y-5">
              {messages.map((msg, i) => (
                <MessageBubble
                  key={i}
                  msg={msg}
                  msgIdx={i}
                  onCopy={handleCopy}
                  onExport={msg.role === 'assistant' ? handleExport : undefined}
                  onAnalyzeTone={msg.role === 'assistant' ? handleAnalyzeTone : undefined}
                  onStar={msg.role === 'assistant' ? handleToggleStar : undefined}
                  onSaveVersion={msg.role === 'assistant' ? handleSaveVersion : undefined}
                  isStarred={starred.has(i)}
                />
              ))}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {/* ── Input area ───────────────────────────────────────────────── */}
        <div className="flex-shrink-0 border-t px-4 py-3"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>

          {/* Paste & Rephrase panel */}
          {pasteMode && (
            <div className="mb-3 rounded-xl overflow-hidden"
              style={{ border: '1px solid rgba(124,106,245,0.4)', background: 'var(--bg-overlay)' }}>
              {/* Panel header */}
              <div className="flex items-center justify-between px-3 py-2 border-b"
                style={{ borderColor: 'rgba(124,106,245,0.2)', background: 'rgba(124,106,245,0.06)' }}>
                <div className="flex items-center gap-2">
                  <Wand2 size={13} style={{ color: '#7C6AF5' }} />
                  <span className="text-xs font-semibold" style={{ color: '#7C6AF5' }}>Paste &amp; Rephrase</span>
                </div>
                <button onClick={() => { setPasteMode(false); setPasteContent('') }}
                  style={{ color: 'var(--text-muted)' }}>
                  <XIcon size={14} />
                </button>
              </div>

              {/* Paste textarea */}
              <textarea
                ref={pasteTextareaRef}
                value={pasteContent}
                onChange={e => setPasteContent(e.target.value)}
                placeholder="Paste your text here — then choose a quick action below or type your own instruction…"
                rows={5}
                className="w-full p-3 text-sm resize-y bg-transparent focus:outline-none"
                style={{ color: 'var(--text-primary)', minHeight: '100px', maxHeight: '240px' }}
              />

              {/* Quick action chips */}
              <div className="flex flex-wrap gap-1.5 px-3 pb-3 pt-1 border-t"
                style={{ borderColor: 'rgba(124,106,245,0.15)' }}>
                <span className="text-xs self-center mr-1" style={{ color: 'var(--text-muted)' }}>Quick actions:</span>
                {[
                  { label: 'Rephrase',       instruction: 'Rephrase this text to sound more natural, fluent, and clear while keeping the same meaning.' },
                  { label: 'Fix Grammar',    instruction: 'Correct all grammar, spelling, and punctuation errors in this text. Return the corrected version.' },
                  { label: 'Make Formal',    instruction: 'Rewrite this text in a formal, professional tone suitable for official correspondence.' },
                  { label: 'Make Concise',   instruction: 'Make this text more concise and to the point without losing any key information.' },
                  { label: 'Expand',         instruction: 'Expand this text with more detail, depth, and supporting points while maintaining the same tone.' },
                  { label: 'Summarise',      instruction: 'Summarise this text in 2–3 clear sentences capturing the main points.' },
                  { label: 'Improve Tone',   instruction: 'Improve the overall tone, flow, and clarity of this text to make it more persuasive and professional.' },
                  { label: 'Translate to English', instruction: 'Translate this text into clear, professional English.' },
                ].map(({ label, instruction }) => (
                  <button
                    key={label}
                    onClick={() => handleQuickAction(instruction)}
                    disabled={!pasteContent.trim() || isStreaming}
                    className="px-2.5 py-1 rounded-full text-xs font-medium transition-all disabled:opacity-40"
                    style={{
                      background: 'rgba(124,106,245,0.12)',
                      border: '1px solid rgba(124,106,245,0.3)',
                      color: '#7C6AF5',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Custom instruction input */}
              {pasteContent.trim() && (
                <div className="flex items-center gap-2 px-3 pb-3">
                  <input
                    className="flex-1 text-xs px-3 py-1.5 rounded-lg focus:outline-none"
                    style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                    placeholder="Or type a custom instruction and press Enter…"
                    onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLInputElement).value.trim()) { handleQuickAction((e.target as HTMLInputElement).value.trim()); (e.target as HTMLInputElement).value = '' } }}
                  />
                </div>
              )}
            </div>
          )}

          {/* ── Side-by-side Diff panel ───────────────────────────────────── */}
          {showDiff && diffOriginal && diffImproved && (
            <div className="mb-3 rounded-xl overflow-hidden"
              style={{ border: '1px solid rgba(99,102,241,0.4)', background: 'var(--bg-overlay)' }}>
              <div className="flex items-center justify-between px-3 py-2 border-b"
                style={{ borderColor: 'rgba(99,102,241,0.2)', background: 'rgba(99,102,241,0.06)' }}>
                <div className="flex items-center gap-2">
                  <ArrowLeftRight size={13} style={{ color: '#6366f1' }} />
                  <span className="text-xs font-semibold" style={{ color: '#6366f1' }}>Side-by-side Diff — original vs improved</span>
                </div>
                <button onClick={() => setShowDiff(false)} style={{ color: 'var(--text-muted)' }}>
                  <XIcon size={14} />
                </button>
              </div>
              <div className="grid grid-cols-2 divide-x text-xs" style={{ divideColor: 'rgba(99,102,241,0.2)' }}>
                {/* Original */}
                <div className="p-3">
                  <p className="font-semibold mb-2 text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>Original</p>
                  <p className="leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
                    {computeWordDiff(diffOriginal, diffImproved).map((t, i) =>
                      t.status === 'same' ? (
                        <span key={i}>{t.word}</span>
                      ) : t.status === 'removed' ? (
                        <span key={i} style={{ background: 'rgba(239,68,68,0.2)', color: '#ef4444', textDecoration: 'line-through', borderRadius: '2px' }}>{t.word}</span>
                      ) : null
                    )}
                  </p>
                </div>
                {/* Improved */}
                <div className="p-3">
                  <p className="font-semibold mb-2 text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>Improved</p>
                  <p className="leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>
                    {computeWordDiff(diffOriginal, diffImproved).map((t, i) =>
                      t.status === 'same' ? (
                        <span key={i}>{t.word}</span>
                      ) : t.status === 'added' ? (
                        <span key={i} style={{ background: 'rgba(16,185,129,0.2)', color: '#10b981', borderRadius: '2px' }}>{t.word}</span>
                      ) : null
                    )}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ── Template Library panel ─────────────────────────────────────── */}
          {showTemplates && (
            <div className="mb-3 rounded-xl overflow-hidden"
              style={{ border: '1px solid rgba(234,88,12,0.4)', background: 'var(--bg-overlay)' }}>
              <div className="flex items-center justify-between px-3 py-2 border-b"
                style={{ borderColor: 'rgba(234,88,12,0.2)', background: 'rgba(234,88,12,0.06)' }}>
                <div className="flex items-center gap-2">
                  <Library size={13} style={{ color: '#ea580c' }} />
                  <span className="text-xs font-semibold" style={{ color: '#ea580c' }}>
                    {templateCategory ? templateCategory : 'Template Library — pick a category'}
                  </span>
                  {templateCategory && (
                    <button onClick={() => setTemplateCategory(null)} className="text-[10px] px-1.5 py-0.5 rounded"
                      style={{ background: 'rgba(234,88,12,0.15)', color: '#ea580c' }}>← Back</button>
                  )}
                </div>
                <button onClick={() => { setShowTemplates(false); setTemplateCategory(null) }} style={{ color: 'var(--text-muted)' }}>
                  <XIcon size={14} />
                </button>
              </div>
              {!templateCategory ? (
                /* Category grid */
                <div className="p-3 grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {Object.keys(TEMPLATE_LIBRARY).map(cat => (
                    <button key={cat} onClick={() => setTemplateCategory(cat)}
                      className="flex items-center gap-2 p-3 rounded-xl text-left text-xs transition-all hover:scale-[1.01]"
                      style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-primary)' }}>
                      <FileText size={13} style={{ color: '#ea580c', flexShrink: 0 }} />
                      <span className="font-medium">{cat}</span>
                    </button>
                  ))}
                </div>
              ) : (
                /* Templates in category */
                <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(TEMPLATE_LIBRARY[templateCategory] || []).map(tpl => (
                    <button key={tpl.label}
                      onClick={() => {
                        setInput(tpl.prompt)
                        setShowTemplates(false)
                        setTemplateCategory(null)
                        setTimeout(() => textareaRef.current?.focus(), 50)
                      }}
                      className="text-left p-3 rounded-xl text-xs transition-all hover:scale-[1.01]"
                      style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-primary)' }}>
                      <p className="font-semibold mb-1" style={{ color: '#ea580c' }}>{tpl.label}</p>
                      <p className="leading-relaxed text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {tpl.prompt.slice(0, 90)}…
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── Smart Reply panel ──────────────────────────────────────────── */}
          {(smartReplies || loadingSmartReply) && (
            <div className="mb-3 rounded-xl overflow-hidden"
              style={{ border: '1px solid rgba(59,130,246,0.4)', background: 'var(--bg-overlay)' }}>
              <div className="flex items-center justify-between px-3 py-2 border-b"
                style={{ borderColor: 'rgba(59,130,246,0.2)', background: 'rgba(59,130,246,0.06)' }}>
                <div className="flex items-center gap-2">
                  <MessageSquareReply size={13} style={{ color: '#3b82f6' }} />
                  <span className="text-xs font-semibold" style={{ color: '#3b82f6' }}>Smart Reply — choose a starting point</span>
                </div>
                <button onClick={() => setSmartReplies(null)} style={{ color: 'var(--text-muted)' }}>
                  <XIcon size={14} />
                </button>
              </div>
              {loadingSmartReply ? (
                <div className="flex items-center gap-2 px-4 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 size={12} className="animate-spin" /> Generating reply options…
                </div>
              ) : (
                <div className="p-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(smartReplies || []).map(r => (
                    <button key={r.strategy} onClick={() => handleUseReply(r)}
                      className="text-left p-3 rounded-xl text-xs transition-all hover:scale-[1.01]"
                      style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-primary)' }}>
                      <p className="font-semibold mb-1" style={{ color: '#3b82f6' }}>{r.strategy}</p>
                      <p className="text-[10px] mb-1.5 italic" style={{ color: 'var(--text-muted)' }}>Re: {r.subject}</p>
                      <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{r.opening}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── Key Info panel ─────────────────────────────────────────────── */}
          {(keyInfo || loadingKeyInfo) && (
            <div className="mb-3 rounded-xl overflow-hidden"
              style={{ border: '1px solid rgba(245,158,11,0.4)', background: 'var(--bg-overlay)' }}>
              <button className="w-full flex items-center justify-between px-3 py-2 border-b"
                style={{ borderColor: 'rgba(245,158,11,0.2)', background: 'rgba(245,158,11,0.06)' }}
                onClick={() => setKeyInfoOpen(o => !o)}>
                <div className="flex items-center gap-2">
                  <Info size={13} style={{ color: '#f59e0b' }} />
                  <span className="text-xs font-semibold" style={{ color: '#f59e0b' }}>
                    Key Info {loadingKeyInfo ? '— extracting…' : '— click items to insert'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {loadingKeyInfo
                    ? <Loader2 size={11} className="animate-spin" style={{ color: '#f59e0b' }} />
                    : <button onClick={e => { e.stopPropagation(); handleExtractInfo() }} title="Re-extract" style={{ color: 'var(--text-muted)' }}><RotateCcw size={11} /></button>
                  }
                  <ChevronDown size={14} style={{ color: 'var(--text-muted)', transform: keyInfoOpen ? 'rotate(180deg)' : undefined, transition: 'transform 0.2s' }} />
                  <button onClick={e => { e.stopPropagation(); setKeyInfo(null) }} style={{ color: 'var(--text-muted)' }}>
                    <XIcon size={13} />
                  </button>
                </div>
              </button>
              {keyInfoOpen && keyInfo && (
                <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {([
                    ['People', keyInfo.people],
                    ['Organisations', keyInfo.organisations],
                    ['Dates', keyInfo.dates],
                    ['Deadlines', keyInfo.deadlines],
                    ['Reference Numbers', keyInfo.reference_numbers],
                    ['Amounts', keyInfo.amounts],
                    ['Addresses', keyInfo.addresses],
                    ['Key Facts', keyInfo.key_facts],
                  ] as [string, string[]][]).map(([label, items]) =>
                    items && items.length > 0 ? (
                      <div key={label} className="rounded-lg p-2" style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                        <p className="font-semibold mb-1" style={{ color: '#f59e0b' }}>{label}</p>
                        <div className="flex flex-wrap gap-1">
                          {items.map((item, j) => (
                            <button key={j} onClick={() => handleInsertInfo(item)}
                              className="px-2 py-0.5 rounded-full text-[11px] hover:opacity-80 transition-opacity"
                              style={{ background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.3)', color: 'var(--text-primary)' }}>
                              {item}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── Tone Analyzer panel ────────────────────────────────────────── */}
          {(toneResult || loadingTone) && toneOpen && (
            <div className="mb-3 rounded-xl overflow-hidden"
              style={{ border: '1px solid rgba(139,92,246,0.4)', background: 'var(--bg-overlay)' }}>
              <div className="flex items-center justify-between px-3 py-2 border-b"
                style={{ borderColor: 'rgba(139,92,246,0.2)', background: 'rgba(139,92,246,0.06)' }}>
                <div className="flex items-center gap-2">
                  <BarChart2 size={13} style={{ color: '#8b5cf6' }} />
                  <span className="text-xs font-semibold" style={{ color: '#8b5cf6' }}>Tone Analysis</span>
                </div>
                <button onClick={() => setToneOpen(false)} style={{ color: 'var(--text-muted)' }}>
                  <XIcon size={14} />
                </button>
              </div>
              {loadingTone ? (
                <div className="flex items-center gap-2 px-4 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 size={12} className="animate-spin" /> Analyzing…
                </div>
              ) : toneResult && (
                <div className="p-3 space-y-3">
                  {/* Formality bar */}
                  <div>
                    <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                      <span>Formality</span>
                      <span className="font-semibold" style={{ color: '#8b5cf6' }}>{toneResult.formality.label} ({toneResult.formality.score}/10)</span>
                    </div>
                    <div className="h-2 rounded-full" style={{ background: 'var(--border)' }}>
                      <div className="h-2 rounded-full transition-all" style={{ width: `${toneResult.formality.score * 10}%`, background: 'linear-gradient(90deg, #8b5cf6, #a78bfa)' }} />
                    </div>
                  </div>
                  {/* Sentiment + Reading */}
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg p-2" style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                      <p className="font-semibold mb-0.5" style={{ color: '#8b5cf6' }}>Sentiment</p>
                      <p className="font-medium">{toneResult.sentiment.label}</p>
                      <p style={{ color: 'var(--text-muted)' }} className="mt-0.5 leading-tight">{toneResult.sentiment.detail}</p>
                    </div>
                    <div className="rounded-lg p-2" style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                      <p className="font-semibold mb-0.5" style={{ color: '#8b5cf6' }}>Reading Grade</p>
                      <p className="font-medium">{toneResult.reading_grade.level}</p>
                      <p style={{ color: 'var(--text-muted)' }} className="mt-0.5 leading-tight">{toneResult.reading_grade.detail}</p>
                    </div>
                  </div>
                  {/* Suggestions */}
                  {toneResult.suggestions.length > 0 && (
                    <div>
                      <p className="text-xs font-semibold mb-1" style={{ color: '#8b5cf6' }}>Suggestions</p>
                      <ul className="space-y-1">
                        {toneResult.suggestions.map((s, i) => (
                          <li key={i} className="text-xs flex gap-1.5 items-start" style={{ color: 'var(--text-secondary)' }}>
                            <span style={{ color: '#8b5cf6' }}>•</span>{s}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {/* Nudge buttons */}
                  <div className="flex gap-2 pt-1">
                    <button onClick={() => setInput('Make this letter more formal and professional.')}
                      className="flex-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-all"
                      style={{ background: 'rgba(139,92,246,0.1)', border: '1px solid rgba(139,92,246,0.3)', color: '#8b5cf6' }}>
                      Make More Formal
                    </button>
                    <button onClick={() => setInput('Make this letter slightly more conversational and approachable while staying professional.')}
                      className="flex-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-all"
                      style={{ background: 'rgba(139,92,246,0.1)', border: '1px solid rgba(139,92,246,0.3)', color: '#8b5cf6' }}>
                      Make Less Formal
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── Version History panel ──────────────────────────────────────── */}
          {showVersions && versions.length > 0 && (
            <div className="mb-3 rounded-xl overflow-hidden"
              style={{ border: '1px solid rgba(16,185,129,0.4)', background: 'var(--bg-overlay)' }}>
              <div className="flex items-center justify-between px-3 py-2 border-b"
                style={{ borderColor: 'rgba(16,185,129,0.2)', background: 'rgba(16,185,129,0.06)' }}>
                <div className="flex items-center gap-2">
                  <RotateCcw size={13} style={{ color: '#10b981' }} />
                  <span className="text-xs font-semibold" style={{ color: '#10b981' }}>Version History ({versions.length} saved)</span>
                </div>
                <button onClick={() => setShowVersions(false)} style={{ color: 'var(--text-muted)' }}>
                  <XIcon size={14} />
                </button>
              </div>
              <div className="p-3 space-y-2 max-h-48 overflow-y-auto">
                {versions.slice().reverse().map((v, i) => (
                  <div key={i} className="flex items-start gap-2 p-2 rounded-lg"
                    style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                    <div className="flex-1 min-w-0">
                      <p className="text-[10px] mb-1" style={{ color: 'var(--text-muted)' }}>Version {versions.length - i}</p>
                      <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>{v.slice(0, 120)}…</p>
                    </div>
                    <button onClick={() => handleRestoreVersion(v)}
                      className="flex-shrink-0 px-2 py-1 rounded text-[11px] font-medium"
                      style={{ background: 'rgba(16,185,129,0.15)', color: '#10b981' }}>
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Draft badge */}
          {draft && (
            <div className="flex items-center gap-2 mb-2 px-3 py-1.5 rounded-lg text-xs"
              style={{ background: 'color-mix(in srgb, #10b981 15%, transparent)', border: '1px solid color-mix(in srgb, #10b981 30%, transparent)' }}>
              <Paperclip size={12} style={{ color: '#10b981' }} />
              <span className="flex-1 truncate font-medium" style={{ color: '#10b981' }}>
                Draft loaded: {draft.name}
                {draft.truncated && <span className="ml-1 text-[10px] opacity-70">(truncated)</span>}
              </span>
              <button onClick={() => setDraft(null)} style={{ color: '#10b981' }}>
                <XIcon size={12} />
              </button>
            </div>
          )}

          {/* Upload progress */}
          {uploadingDraft && (
            <div className="flex items-center gap-2 mb-2 px-3 py-1.5 rounded-lg text-xs"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
              <Loader2 size={12} className="animate-spin" />
              <span>Reading document…</span>
            </div>
          )}

          <div className="flex items-end gap-2">
            {/* File upload button */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.doc,.docx,.txt,.text,.rtf,.odt,.md,.csv,.xlsx,.xls"
              className="hidden"
              onChange={handleFileChange}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isStreaming || uploadingDraft}
              className="flex-shrink-0 p-2.5 rounded-xl transition-all"
              style={{
                background: 'var(--bg-overlay)',
                color: draft ? '#10b981' : 'var(--text-muted)',
                border: `1px solid ${draft ? 'color-mix(in srgb, #10b981 40%, transparent)' : 'var(--border)'}`,
                opacity: (isStreaming || uploadingDraft) ? 0.5 : 1,
              }}
              title="Upload document (PDF, DOCX, TXT, XLSX, RTF…)"
            >
              <FileUp size={16} />
            </button>

            {/* Template Library */}
            <button
              onClick={() => { setShowTemplates(t => !t); setTemplateCategory(null) }}
              disabled={isStreaming}
              className="flex-shrink-0 flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-all"
              style={{
                background: showTemplates ? 'rgba(234,88,12,0.15)' : 'var(--bg-overlay)',
                color: showTemplates ? '#ea580c' : 'var(--text-muted)',
                border: `1px solid ${showTemplates ? 'rgba(234,88,12,0.4)' : 'var(--border)'}`,
                opacity: isStreaming ? 0.5 : 1,
              }}
              title="Choose a letter template"
            >
              <Library size={13} />
              <span className="hidden sm:inline">Templates</span>
            </button>

            {/* Paste & Rephrase toggle */}
            <button
              onClick={() => { setPasteMode(m => !m); setTimeout(() => pasteTextareaRef.current?.focus(), 50) }}
              disabled={isStreaming}
              className="flex-shrink-0 flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-all"
              style={{
                background: pasteMode ? 'rgba(124,106,245,0.15)' : 'var(--bg-overlay)',
                color: pasteMode ? '#7C6AF5' : 'var(--text-muted)',
                border: `1px solid ${pasteMode ? 'rgba(124,106,245,0.4)' : 'var(--border)'}`,
                opacity: isStreaming ? 0.5 : 1,
              }}
              title="Paste text and rephrase / correct / rewrite"
            >
              <Wand2 size={13} />
              <span className="hidden sm:inline">Rephrase</span>
            </button>

            {/* Smart Reply button — shown when a draft is loaded */}
            {draft && (
              <button
                onClick={handleSmartReply}
                disabled={isStreaming || loadingSmartReply}
                className="flex-shrink-0 flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-all"
                style={{
                  background: smartReplies ? 'rgba(59,130,246,0.15)' : 'var(--bg-overlay)',
                  color: smartReplies ? '#3b82f6' : 'var(--text-muted)',
                  border: `1px solid ${smartReplies ? 'rgba(59,130,246,0.4)' : 'var(--border)'}`,
                  opacity: (isStreaming || loadingSmartReply) ? 0.5 : 1,
                }}
                title="Generate 3 smart reply options for this document"
              >
                {loadingSmartReply ? <Loader2 size={13} className="animate-spin" /> : <MessageSquareReply size={13} />}
                <span className="hidden sm:inline">Smart Reply</span>
              </button>
            )}

            {/* Version History button */}
            {versions.length > 0 && (
              <button
                onClick={() => setShowVersions(v => !v)}
                className="flex-shrink-0 flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-all"
                style={{
                  background: showVersions ? 'rgba(16,185,129,0.15)' : 'var(--bg-overlay)',
                  color: showVersions ? '#10b981' : 'var(--text-muted)',
                  border: `1px solid ${showVersions ? 'rgba(16,185,129,0.4)' : 'var(--border)'}`,
                }}
                title="View saved version history"
              >
                <RotateCcw size={13} />
                <span className="hidden sm:inline">Versions ({versions.length})</span>
              </button>
            )}

            {/* Textarea */}
            <div className="flex-1 relative">
              <textarea
                ref={textareaRef}
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={draft
                  ? `Describe what to do with "${draft.name}" — e.g. "Prepare a formal reply" or "Fill this template with my details"`
                  : `Ask to draft a letter, correct pasted content, or describe the topic — I'll search your documents automatically…`}
                rows={1}
                disabled={isStreaming}
                className="w-full resize-none px-4 py-2.5 rounded-xl text-sm leading-relaxed outline-none"
                style={{
                  background: 'var(--bg-overlay)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border)',
                  maxHeight: '160px',
                  overflowY: 'auto',
                }}
              />
            </div>

            {/* Send / Stop */}
            {isStreaming ? (
              <button
                onClick={handleStop}
                className="flex-shrink-0 p-2.5 rounded-xl transition-all"
                style={{ background: 'var(--danger)', color: '#fff' }}
                title="Stop generation"
              >
                <Square size={16} />
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={!input.trim()}
                className="flex-shrink-0 p-2.5 rounded-xl transition-all"
                style={{
                  background: input.trim() ? 'linear-gradient(135deg, #059669, #10b981)' : 'var(--bg-overlay)',
                  color: input.trim() ? '#fff' : 'var(--text-muted)',
                  border: `1px solid ${input.trim() ? 'transparent' : 'var(--border)'}`,
                }}
                title="Send (Enter)"
              >
                <Send size={16} />
              </button>
            )}
          </div>

          <p className="text-[10px] mt-1.5 text-center" style={{ color: 'var(--text-muted)' }}>
            Enter to send · Shift+Enter for new line · Upload PDF/DOCX/TXT/XLSX to use as format or reference
          </p>
        </div>
      </div>
    </div>
  )
}
