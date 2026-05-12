import { useState, useEffect, useRef, useCallback } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from 'react-query'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Send, Plus, Trash2, Bot, User, Loader2, Copy, Mail,
  FileUp, X as XIcon, Square, CheckCircle2, Paperclip,
  FileText, Download, PenLine, ChevronLeft, AlertCircle,
} from 'lucide-react'
import { letterAssistApi, streamLetter, exportApi } from '../services/api'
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
  msg, onCopy, onExport,
}: {
  msg: LocalMessage
  onCopy: (text: string) => void
  onExport?: (text: string) => void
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
        isUser
          ? 'rounded-tr-sm'
          : 'rounded-tl-sm',
      )} style={{
        background: isUser ? 'var(--accent)' : 'var(--bg-surface)',
        color: isUser ? '#fff' : 'var(--text-primary)',
        border: isUser ? 'none' : '1px solid var(--border-subtle)',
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
          <div className="flex items-center gap-1 mt-2 pt-2 border-t"
            style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              onClick={() => onCopy(msg.content)}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors"
              style={{ color: 'var(--text-muted)' }}
              title="Copy text"
            >
              <Copy size={11} /> Copy
            </button>
            {onExport && (
              <button
                onClick={() => onExport(msg.content)}
                className="flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors"
                style={{ color: 'var(--text-muted)' }}
                title="Download as Word document"
              >
                <Download size={11} /> Download DOCX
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

  const fileInputRef   = useRef<HTMLInputElement>(null)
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
    try {
      const res = await letterAssistApi.extractText(file)
      const { text, filename, truncated } = res.data
      setDraft({ name: filename, text, truncated })
      if (truncated) toast('File was truncated to 12 000 characters to fit the context window.', { icon: '⚠️' })
      else toast.success(`Draft loaded: ${filename}`)
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to read file')
    } finally {
      setUploadingDraft(false)
    }
  }, [])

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

              {/* Quick-start cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-xl">
                {[
                  { icon: Mail,     label: 'Draft a migration email',    prompt: 'Draft a formal email requesting a status update on my pending migration application. The reference number is [REF_NO]. Keep a professional tone.' },
                  { icon: FileText, label: 'Write a cover letter',       prompt: 'Write a formal cover letter for a skilled worker visa application. The applicant has 5 years of experience in software engineering.' },
                  { icon: PenLine,  label: 'Improve an existing draft',  prompt: 'Please review and improve the tone and clarity of the following draft letter:' },
                  { icon: CheckCircle2, label: 'Request document extension', prompt: 'Draft a formal letter to request an extension of the document submission deadline for my immigration case.' },
                ].map(({ icon: Icon, label, prompt }) => (
                  <button
                    key={label}
                    onClick={() => setInput(prompt)}
                    className="flex items-start gap-3 p-3 rounded-xl text-left text-xs transition-all hover:scale-[1.01]"
                    style={{
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Icon size={14} className="flex-shrink-0 mt-0.5" style={{ color: '#10b981' }} />
                    <span>{label}</span>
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
                  onCopy={handleCopy}
                  onExport={msg.role === 'assistant' ? handleExport : undefined}
                />
              ))}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {/* ── Input area ───────────────────────────────────────────────── */}
        <div className="flex-shrink-0 border-t px-4 py-3"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>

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
              accept=".pdf,.doc,.docx,.txt,.text"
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
              title="Upload draft (PDF, DOCX, TXT)"
            >
              <FileUp size={16} />
            </button>

            {/* Textarea */}
            <div className="flex-1 relative">
              <textarea
                ref={textareaRef}
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={draft
                  ? `Describe what changes or improvements you want to make to "${draft.name}"…`
                  : 'Ask me to draft, improve, or modify a letter or email…'}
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
            Enter to send · Shift+Enter for new line · Upload a PDF/DOCX draft for editing
          </p>
        </div>
      </div>
    </div>
  )
}
