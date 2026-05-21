import { useState, useEffect, useRef } from 'react'
import { useParams, useSearchParams, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from 'react-query'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Send, Plus, MessageSquare, Trash2, Bot, User, FileText, Globe,
  Loader2, Copy, Zap, ChevronRight, Search, Layers, Tag, ChevronDown,
  Archive, ArchiveRestore, BookOpen, ChevronUp, X as XIcon, Square, CheckCircle2, Image as ImageIcon,
  ThumbsUp, ThumbsDown, Download, Presentation, Table2, Files, FileDown
} from 'lucide-react'
import { chatApi, documentsApi, divisionsApi, streamChat } from '../services/api'
import { useAuthStore } from '../store/authStore'
import toast from 'react-hot-toast'
import type { ChatMessage, ChatSession, Source, Division, DocumentCategory, DocumentSubCategory } from '../types'
import clsx from 'clsx'

interface FileAttachment {
  filename: string
  mime: string
  data: string   // base64
  format: string
  size: number
}

interface LocalMessage {
  id?: number
  role: 'user' | 'assistant'
  content: string
  sources?: Source[]
  isStreaming?: boolean
  created_at?: string
  image?: string
  fileAttachment?: FileAttachment
}

// ── Download helper ───────────────────────────────────────────────────────────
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

// ── Format icon + colour map ──────────────────────────────────────────────────
const FMT_META: Record<string, { icon: React.ElementType; color: string; bg: string }> = {
  docx: { icon: FileText,     color: '#2563EB', bg: 'rgba(37,99,235,0.10)'   },
  pptx: { icon: Presentation, color: '#D97706', bg: 'rgba(217,119,6,0.10)'   },
  xlsx: { icon: Table2,       color: '#059669', bg: 'rgba(5,150,105,0.10)'   },
  pdf:  { icon: FileText,     color: '#DC2626', bg: 'rgba(220,38,38,0.10)'   },
}

// ── File download card ────────────────────────────────────────────────────────
function FileDownloadCard({ attachment }: { attachment: FileAttachment }) {
  const meta  = FMT_META[attachment.format] || FMT_META.docx
  const Icon  = meta.icon
  const sizeKb = (attachment.size / 1024).toFixed(1)

  return (
    <div
      className="flex items-center gap-3 mt-2 px-4 py-3 rounded-xl"
      style={{ background: meta.bg, border: `1px solid ${meta.color}40` }}
    >
      <div
        className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
        style={{ background: meta.color + '20', border: `1px solid ${meta.color}50` }}
      >
        <Icon size={18} style={{ color: meta.color }} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold truncate" style={{ color: meta.color }}>
          {attachment.filename}
        </p>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
          {attachment.format.toUpperCase()} · {sizeKb} KB — ready to download
        </p>
      </div>
      <button
        onClick={() => triggerDownload(attachment.data, attachment.mime, attachment.filename)}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex-shrink-0"
        style={{ background: meta.color, color: 'white' }}
      >
        <Download size={12} /> Download
      </button>
    </div>
  )
}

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

// Render assistant content with inline citation markers [1], [2] highlighted
// Parse citation markers from text and replace with clickable superscripts
function renderWithCitations(
  content: string,
  sources: any[],
  activeSrc: number | null,
  onCitationClick: (idx: number) => void
): React.ReactNode {
  if (!sources || sources.length === 0) {
    return <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
  }
  // Split on [N] markers
  const parts = content.split(/(\[\d+\])/g)
  const nodes: React.ReactNode[] = []
  let textBuffer = ''

  parts.forEach((part, i) => {
    const match = part.match(/^\[(\d+)\]$/)
    if (match) {
      const idx = parseInt(match[1]) - 1
      if (idx >= 0 && idx < sources.length) {
        if (textBuffer) {
          nodes.push(<ReactMarkdown key={`t${i}`} remarkPlugins={[remarkGfm]}>{textBuffer}</ReactMarkdown>)
          textBuffer = ''
        }
        nodes.push(
          <button
            key={`c${i}`}
            onClick={() => onCitationClick(idx)}
            className="inline-flex items-center justify-center text-[10px] font-bold rounded-full mx-0.5 transition-all"
            style={{
              minWidth: '16px', height: '16px', padding: '0 3px',
              background: activeSrc === idx ? 'var(--accent)' : 'var(--accent)25',
              color: activeSrc === idx ? 'white' : 'var(--accent)',
              border: `1px solid var(--accent)${activeSrc === idx ? '' : '50'}`,
              verticalAlign: 'super',
            }}
            title={sources[idx]?.filename || `Source ${idx + 1}`}
          >
            {idx + 1}
          </button>
        )
        return
      }
    }
    textBuffer += part
  })
  if (textBuffer) {
    nodes.push(<ReactMarkdown key="last" remarkPlugins={[remarkGfm]}>{textBuffer}</ReactMarkdown>)
  }
  return <>{nodes}</>
}

function MessageBubble({ msg, prevMsg, sessionId, onCopy }: { msg: LocalMessage; prevMsg?: LocalMessage; sessionId: number | null; onCopy: (text: string) => void }) {
  const isUser = msg.role === 'user'
  const [showSources, setShowSources] = useState(false)
  const [activeSrc, setActiveSrc] = useState<number | null>(null)

  const [feedbackState, setFeedbackState] = useState<'idle' | 'liked' | 'disliked' | 'submitted'>('idle')
  const [remarks, setRemarks] = useState('')

  const hasSources = !isUser && msg.sources && msg.sources.length > 0

  const handleFeedback = async (isLike: boolean) => {
    if (feedbackState === 'submitted' || !sessionId) return
    if (isLike) {
      setFeedbackState('liked')
      try {
        await chatApi.submitFeedback({
          session_id: sessionId,
          question: prevMsg?.content || '',
          answer: msg.content,
          is_like: true
        })
        setFeedbackState('submitted')
        toast.success('Thanks for the feedback!')
      } catch (e) {
        setFeedbackState('idle')
      }
    } else {
      setFeedbackState('disliked')
    }
  }

  const submitDislike = async () => {
    if (!sessionId || !remarks.trim()) return
    try {
      await chatApi.submitFeedback({
        session_id: sessionId,
        question: prevMsg?.content || '',
        answer: msg.content,
        is_like: false,
        remarks: remarks.trim()
      })
      setFeedbackState('submitted')
      toast.success('Correction saved for future reference')
    } catch (e) {
      toast.error('Failed to submit feedback')
    }
  }

  return (
    <div className={clsx('flex gap-3 group animate-slide-up', isUser && 'flex-row-reverse')}>
      {/* Avatar */}
      <div className={clsx('w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5',
        isUser ? 'bg-gradient-to-br from-purple-500 to-pink-500' : '')}
        style={!isUser ? { background: 'var(--bg-overlay)', border: '1px solid var(--border)' } : {}}>
        {isUser ? <User size={13} className="text-white" /> : <Bot size={13} style={{ color: 'var(--accent)' }} />}
      </div>

      {/* Content */}
      <div className={clsx('max-w-2xl flex-1', isUser && 'flex flex-col items-end')}>
        <div className={clsx('rounded-2xl px-4 py-3',
          isUser ? 'rounded-tr-sm' : 'rounded-tl-sm'
        )} style={isUser
          ? { background: 'var(--accent)', color: 'white' }
          : { background: 'var(--bg-elevated)', border: '1px solid var(--border)' }
        }>
          {msg.isStreaming && !msg.content ? (
            <TypingIndicator />
          ) : (
            <div className={clsx('chat-content text-sm', isUser && 'text-white')}>
              {isUser && msg.image && (
                <img src={msg.image} alt="User upload" className="max-w-xs rounded-lg mb-2 border" style={{ borderColor: 'var(--border)' }} />
              )}
              {isUser ? (
                <p>{msg.content}</p>
              ) : (
                renderWithCitations(msg.content, msg.sources || [], activeSrc, (idx) => setActiveSrc(activeSrc === idx ? null : idx))
              )}
              {!isUser && msg.fileAttachment && (
                <FileDownloadCard attachment={msg.fileAttachment} />
              )}
            </div>
          )}
        </div>

        {/* Actions row */}
        {!isUser && msg.content && !msg.isStreaming && (
          <div className="flex flex-col gap-2 mt-1.5">
            <div className="flex items-center gap-1">
              <button onClick={() => onCopy(msg.content)}
                className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs transition-colors opacity-0 group-hover:opacity-100"
                style={{ color: 'var(--text-muted)', background: 'transparent' }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-overlay)')}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                <Copy size={11} /> Copy
              </button>
              {hasSources && (
                <button
                  onClick={() => { setShowSources(s => !s); setActiveSrc(null) }}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs transition-colors"
                  style={{
                    background: showSources ? 'var(--accent)18' : 'transparent',
                    color: showSources ? 'var(--accent)' : 'var(--text-muted)',
                    border: showSources ? '1px solid var(--accent)30' : '1px solid transparent',
                  }}
                  onMouseEnter={e => { if (!showSources) e.currentTarget.style.background = 'var(--bg-overlay)' }}
                  onMouseLeave={e => { if (!showSources) e.currentTarget.style.background = 'transparent' }}>
                  <BookOpen size={11} />
                  {showSources ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
                  {msg.sources!.length} source{msg.sources!.length !== 1 ? 's' : ''}
                </button>
              )}
              
              {/* Feedback buttons */}
              {feedbackState !== 'submitted' && (
                <div className="flex items-center gap-1 ml-2 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button onClick={() => handleFeedback(true)}
                    className="p-1.5 rounded-lg transition-colors"
                    style={{ color: feedbackState === 'liked' ? '#10b981' : 'var(--text-muted)', background: 'transparent' }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-overlay)')}
                    onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                    title="Good response">
                    <ThumbsUp size={12} />
                  </button>
                  <button onClick={() => handleFeedback(false)}
                    className="p-1.5 rounded-lg transition-colors"
                    style={{ color: feedbackState === 'disliked' ? '#ef4444' : 'var(--text-muted)', background: 'transparent' }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-overlay)')}
                    onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                    title="Bad response">
                    <ThumbsDown size={12} />
                  </button>
                </div>
              )}
            </div>

            {/* Dislike input */}
            {feedbackState === 'disliked' && (
              <div className="flex items-center gap-2 mt-1 w-full max-w-sm animate-fade-in">
                <input 
                  type="text" 
                  value={remarks}
                  onChange={e => setRemarks(e.target.value)}
                  placeholder="Please provide the correct response or remarks"
                  className="input-field text-xs flex-1 py-1.5"
                  onKeyDown={e => e.key === 'Enter' && submitDislike()}
                />
                <button 
                  onClick={submitDislike}
                  disabled={!remarks.trim()}
                  className="btn-primary text-xs px-2.5 py-1.5 rounded-lg">
                  Submit
                </button>
              </div>
            )}
          </div>
        )}

        {/* Sources panel */}
        {hasSources && showSources && (
          <div className="mt-2 space-y-1.5">
            <div className="flex flex-wrap gap-1.5">
              {msg.sources!.map((src: any, i: number) => (
                src.type === 'web' ? (
                  <a key={i} href={src.url} target="_blank" rel="noreferrer"
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs transition-colors hover:opacity-80"
                    style={{ background: 'rgba(96,165,250,0.1)', border: '1px solid rgba(96,165,250,0.25)', color: '#60a5fa' }}>
                    <Globe size={10} />
                    <span className="max-w-40 truncate">{src.title || src.url}</span>
                    <span className="opacity-50">{Math.round(src.score * 100)}%</span>
                  </a>
                ) : (
                  <button key={i}
                    onClick={() => setActiveSrc(activeSrc === i ? null : i)}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs transition-colors"
                    style={{
                      background: activeSrc === i ? 'var(--accent)18' : 'var(--bg-overlay)',
                      border: activeSrc === i ? '1px solid var(--accent)40' : '1px solid var(--border)',
                      color: activeSrc === i ? 'var(--accent)' : 'var(--text-muted)',
                    }}>
                    <FileText size={10} />
                    <span className="max-w-32 truncate">{src.filename}</span>
                    <span className="opacity-50">{Math.round(src.score * 100)}%</span>
                  </button>
                )
              ))}
            </div>

            {/* Highlighted chunk content */}
            {activeSrc !== null && msg.sources![activeSrc]?.content && (
              <div className="rounded-xl p-3 text-xs relative"
                style={{ background: 'var(--accent)0d', border: '1px solid var(--accent)25' }}>
                <button
                  onClick={() => setActiveSrc(null)}
                  className="absolute top-2 right-2 p-0.5 rounded"
                  style={{ color: 'var(--text-muted)' }}>
                  <XIcon size={11} />
                </button>
                <p className="font-medium mb-1.5 pr-4" style={{ color: 'var(--accent)' }}>
                  {msg.sources![activeSrc].filename}
                  <span className="ml-2 opacity-60 font-normal">
                    {Math.round(msg.sources![activeSrc].score * 100)}% match
                  </span>
                </p>
                <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {msg.sources![activeSrc].content}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export default function ChatPage() {
  const { sessionId } = useParams()
  const [searchParams] = useSearchParams()
  const docId = searchParams.get('doc')
  const navigate = useNavigate()
  const qc = useQueryClient()
  const user = useAuthStore(s => s.user)

  const [input, setInput] = useState('')
  const [messages, setMessages] = useState<LocalMessage[]>([])
  const [activeSession, setActiveSession] = useState<number | null>(null)
  const [selectedModel, setSelectedModel] = useState<string>('')
  const [selectedDoc, setSelectedDoc] = useState<number | null>(docId ? parseInt(docId) : null)
  const [selectedDocs, setSelectedDocs] = useState<number[]>([])  // multi-doc mode
  const [multiDocMode, setMultiDocMode] = useState(false)
  const [selectedDivision, setSelectedDivision] = useState<number | null>(null)
  const [selectedCategory, setSelectedCategory] = useState<number | null>(null)
  const [selectedSubcategory, setSelectedSubcategory] = useState<number | null>(null)
  const [isStreaming, setIsStreaming] = useState(false)
  const [sidebarSearch, setSidebarSearch] = useState('')
  const [searchResults, setSearchResults] = useState<{ sessions: any[]; messages: any[] } | null>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false)
  const [selectedImage, setSelectedImage] = useState<string | null>(null)
  
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const modelDropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setModelDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const { data: models } = useQuery('chat-models', () => chatApi.models().then(r => r.data), {
    onSuccess: (data) => { if (!selectedModel && data.default) setSelectedModel(data.default) }
  })
  const { data: sessions = [], refetch: refetchSessions } = useQuery(
    'chat-sessions', () => chatApi.sessions().then(r => r.data)
  )
  const { data: archivedSessions = [], refetch: refetchArchived } = useQuery(
    'chat-sessions-archived', () => chatApi.archivedSessions().then(r => r.data),
    { enabled: showArchived }
  )
  const { data: docs = [] } = useQuery('docs-list', () =>
    documentsApi.list({ limit: 100 }).then(r => r.data))
  const { data: divisions = [] } = useQuery<Division[]>(
    'divisions-list', () => divisionsApi.list().then(r => r.data)
  )
  const { data: divCategories = [] } = useQuery<DocumentCategory[]>(
    ['chat-categories', selectedDivision],
    () => divisionsApi.categories(selectedDivision!).then(r => r.data),
    { enabled: !!selectedDivision }
  )
  const { data: chatSubcategories = [] } = useQuery<DocumentSubCategory[]>(
    ['chat-subcategories', selectedCategory],
    () => divisionsApi.subcategories(selectedCategory!).then((r: { data: DocumentSubCategory[] }) => r.data),
    { enabled: !!selectedCategory, staleTime: 0 }
  )

  // Load session messages
  useEffect(() => {
    if (sessionId) {
      const id = parseInt(sessionId)
      setActiveSession(id)
      chatApi.messages(id).then(r => {
        setMessages(r.data.map((m: ChatMessage) => ({
          id: m.id,
          role: m.role as 'user' | 'assistant',
          content: m.content,
          sources: m.sources,
          created_at: m.created_at,
        })))
      })
    } else {
      setMessages([])
      setActiveSession(null)
    }
  }, [sessionId])

  // Auto-scroll
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // Debounced server-side history search
  useEffect(() => {
    if (!sidebarSearch || sidebarSearch.length < 2) {
      setSearchResults(null)
      return
    }
    const timer = setTimeout(async () => {
      setSearchLoading(true)
      try {
        const res = await chatApi.searchHistory(sidebarSearch)
        setSearchResults(res.data)
      } catch {
        setSearchResults(null)
      } finally {
        setSearchLoading(false)
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [sidebarSearch])

  const handleSend = () => {
    if ((!input.trim() && !selectedImage) || isStreaming) return
    const userText = input.trim()
    const currentImage = selectedImage
    setInput('')
    setSelectedImage(null)

    setMessages(prev => [...prev, { role: 'user', content: userText, image: currentImage || undefined }])
    setMessages(prev => [...prev, { role: 'assistant', content: '', isStreaming: true }])
    setIsStreaming(true)

    abortControllerRef.current = streamChat(
      {
        session_id: activeSession || undefined,
        document_id: (!multiDocMode && selectedDoc) ? selectedDoc : undefined,
        document_ids: (multiDocMode && selectedDocs.length > 0) ? selectedDocs : undefined,
        division_id: selectedDivision || undefined,
        category_id: selectedCategory || undefined,
        subcategory_id: selectedSubcategory || undefined,
        message: userText,
        model: selectedModel,
        image: currentImage || undefined,
      },
      (token) => {
        setMessages(prev => {
          const updated = [...prev]
          const lastIdx = updated.length - 1
          if (updated[lastIdx]?.role === 'assistant') {
            updated[lastIdx] = { ...updated[lastIdx], content: updated[lastIdx].content + token, isStreaming: true }
          }
          return updated
        })
      },
      (data) => {
        setMessages(prev => {
          const updated = [...prev]
          const lastIdx = updated.length - 1
          if (updated[lastIdx]?.role === 'assistant') {
            updated[lastIdx] = {
              ...updated[lastIdx],
              isStreaming: false,
              sources: data.sources,
            }
          }
          return updated
        })
        if (data.session_id && !activeSession) {
          setActiveSession(data.session_id)
          navigate(`/chat/${data.session_id}`, { replace: true })
          refetchSessions()
        }
        setIsStreaming(false)
        abortControllerRef.current = null
      },
      (err) => {
        toast.error(err)
        setMessages(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'assistant') {
            updated[updated.length - 1] = { ...last, content: 'Sorry, an error occurred.', isStreaming: false }
          }
          return updated
        })
        setIsStreaming(false)
        abortControllerRef.current = null
      },
      // onFileReady — auto-download and attach card to the assistant message
      (fileData) => {
        triggerDownload(fileData.data, fileData.mime, fileData.filename)
        setMessages(prev => {
          const updated = [...prev]
          const lastIdx = updated.length - 1
          if (updated[lastIdx]?.role === 'assistant') {
            updated[lastIdx] = { ...updated[lastIdx], fileAttachment: fileData }
          }
          return updated
        })
      },
    )
  }

  const handleStop = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      setMessages(prev => {
        const updated = [...prev]
        const last = updated[updated.length - 1]
        if (last?.role === 'assistant' && last.isStreaming) {
          updated[updated.length - 1] = { ...last, isStreaming: false }
        }
        return updated
      })
      setIsStreaming(false)
      abortControllerRef.current = null
    }
  }

  const handleNewChat = () => {
    setMessages([])
    setActiveSession(null)
    navigate('/chat')
  }

  const handleDeleteSession = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation()
    await chatApi.deleteSession(id)
    refetchSessions()
    if (activeSession === id) handleNewChat()
  }

  const handleArchiveSession = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation()
    await chatApi.archiveSession(id)
    refetchSessions()
    if (activeSession === id) handleNewChat()
  }

  const handleUnarchiveSession = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation()
    await chatApi.unarchiveSession(id)
    refetchArchived()
    refetchSessions()
  }

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text)
    toast.success('Copied to clipboard')
  }

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setSelectedImage(reader.result as string)
    reader.readAsDataURL(file)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const exportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const handleExport = async (fmt: 'txt' | 'md' | 'docx') => {
    if (!activeSession) return
    setExporting(true)
    setExportOpen(false)
    try {
      const res = await chatApi.exportSession(activeSession, fmt)
      const blob = res.data instanceof Blob ? res.data : new Blob([res.data])
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const title = sessions.find((s: ChatSession) => s.id === activeSession)?.title || `Chat_${activeSession}`
      a.href = url
      a.download = `${title}.${fmt}`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      toast.error('Export failed')
    } finally {
      setExporting(false)
    }
  }

  // ── Date-group the session list ────────────────────────────────────────────
  type SessionGroup = { label: string; sessions: ChatSession[] }

  const groupSessionsByDate = (list: ChatSession[]): SessionGroup[] => {
    const now = new Date()
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const yesterdayStart = new Date(todayStart.getTime() - 86400000)
    const weekStart = new Date(todayStart.getTime() - 6 * 86400000)

    const groups: Record<string, ChatSession[]> = { Today: [], Yesterday: [], 'This Week': [], Older: [] }
    for (const s of list) {
      const d = new Date(s.updated_at || s.created_at)
      if (d >= todayStart) groups['Today'].push(s)
      else if (d >= yesterdayStart) groups['Yesterday'].push(s)
      else if (d >= weekStart) groups['This Week'].push(s)
      else groups['Older'].push(s)
    }
    return Object.entries(groups)
      .filter(([, ss]) => ss.length > 0)
      .map(([label, ss]) => ({ label, sessions: ss }))
  }

  const filteredSessions = sessions.filter((s: ChatSession) =>
    !sidebarSearch || s.title?.toLowerCase().includes(sidebarSearch.toLowerCase())
  )

  // Active session pinned at top; rest date-grouped
  const activeSessionObj = activeSession ? sessions.find((s: ChatSession) => s.id === activeSession) : null
  const otherSessions = filteredSessions.filter((s: ChatSession) => s.id !== activeSession)
  const sessionGroups = groupSessionsByDate(otherSessions)

  const selectedDocName = docs.find((d: any) => d.id === selectedDoc)?.title ||
    docs.find((d: any) => d.id === selectedDoc)?.original_filename

  return (
    <div className="flex h-full" style={{ height: 'calc(100vh - 3.5rem)' }}>
      {/* Sessions sidebar */}
      <div className="w-64 flex-shrink-0 flex flex-col border-r hidden md:flex"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
        <div className="p-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <button onClick={handleNewChat} className="btn-primary w-full flex items-center justify-center gap-2 text-sm py-2">
            <Plus size={14} /> New Chat
          </button>
        </div>

        <div className="p-2">
          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
            <input className="input-field pl-7 pr-7 text-xs py-1.5" placeholder="Search chats…"
              value={sidebarSearch} onChange={e => setSidebarSearch(e.target.value)} />
            {searchLoading && (
              <Loader2 size={11} className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin" style={{ color: 'var(--text-muted)' }} />
            )}
            {sidebarSearch && !searchLoading && (
              <button className="absolute right-2.5 top-1/2 -translate-y-1/2" onClick={() => { setSidebarSearch(''); setSearchResults(null) }}>
                <XIcon size={11} style={{ color: 'var(--text-muted)' }} />
              </button>
            )}
          </div>
        </div>

        {/* Server search results */}
        {searchResults && (
          <div className="px-2 pb-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            {searchResults.sessions.length === 0 && searchResults.messages.length === 0 ? (
              <p className="text-xs text-center py-3" style={{ color: 'var(--text-muted)' }}>No results found</p>
            ) : (
              <div className="space-y-0.5 max-h-60 overflow-y-auto">
                {searchResults.sessions.map((s: any) => (
                  <div key={`ss-${s.id}`}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer transition-all hover:bg-white/[0.03]"
                    onClick={() => { navigate(`/chat/${s.id}`); setSidebarSearch(''); setSearchResults(null) }}>
                    <MessageSquare size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <span className="text-xs truncate">{s.title || 'Untitled'}</span>
                  </div>
                ))}
                {searchResults.messages.map((m: any) => (
                  <div key={`sm-${m.id}`}
                    className="flex flex-col gap-0.5 px-3 py-2 rounded-lg cursor-pointer transition-all hover:bg-white/[0.03]"
                    onClick={() => { navigate(`/chat/${m.session_id}`); setSidebarSearch(''); setSearchResults(null) }}>
                    <span className="text-xs font-medium truncate" style={{ color: 'var(--text-secondary)' }}>{m.session_title || 'Session'}</span>
                    <span className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                      {m.role === 'user' ? '❯ ' : '● '}{m.excerpt}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {!searchResults && filteredSessions.length === 0 && (
            <p className="text-xs text-center py-6" style={{ color: 'var(--text-muted)' }}>No conversations</p>
          )}

          {/* Active session pinned at top */}
          {!searchResults && activeSessionObj && (
            <div key={activeSessionObj.id}
              className="flex items-center gap-2 px-3 py-2.5 rounded-lg cursor-pointer transition-all group text-white"
              style={{ background: 'var(--accent)' }}
              onClick={() => navigate(`/chat/${activeSessionObj.id}`)}>
              <MessageSquare size={13} className="flex-shrink-0" />
              <span className="text-xs font-medium truncate flex-1">{activeSessionObj.title || 'Untitled'}</span>
              <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-0.5">
                <button onClick={e => handleArchiveSession(activeSessionObj.id, e)} className="p-0.5 rounded" title="Archive"
                  style={{ color: 'rgba(255,255,255,0.7)' }}><Archive size={11} /></button>
                <button onClick={e => handleDeleteSession(activeSessionObj.id, e)} className="p-0.5 rounded" title="Delete"
                  style={{ color: 'rgba(255,255,255,0.7)' }}><Trash2 size={11} /></button>
              </div>
            </div>
          )}

          {/* Date-grouped sessions */}
          {!searchResults && sessionGroups.map(({ label, sessions: groupSessions }) => (
            <div key={label}>
              <p className="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wide"
                style={{ color: 'var(--text-muted)', fontSize: '0.65rem' }}>{label}</p>
              {groupSessions.map((s: ChatSession) => (
                <div key={s.id}
                  className="flex items-center gap-2 px-3 py-2.5 rounded-lg cursor-pointer transition-all group hover:bg-white/[0.03]"
                  onClick={() => navigate(`/chat/${s.id}`)}>
                  <MessageSquare size={13} className="flex-shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <span className="text-xs font-medium truncate flex-1" style={{ color: 'var(--text-secondary)' }}>{s.title || 'Untitled'}</span>
                  <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-0.5">
                    <button onClick={e => handleArchiveSession(s.id, e)} className="p-0.5 rounded" title="Archive"
                      style={{ color: 'var(--text-muted)' }}><Archive size={11} /></button>
                    <button onClick={e => handleDeleteSession(s.id, e)} className="p-0.5 rounded" title="Delete"
                      style={{ color: 'var(--text-muted)' }}><Trash2 size={11} /></button>
                  </div>
                </div>
              ))}
            </div>
          ))}

          {/* Archived section toggle */}
          <button
            onClick={() => setShowArchived(s => !s)}
            className="w-full flex items-center gap-2 px-3 py-2 mt-2 rounded-lg text-xs transition-colors"
            style={{ color: 'var(--text-muted)', background: showArchived ? 'var(--bg-overlay)' : 'transparent' }}>
            <Archive size={11} />
            <span className="flex-1 text-left">Archived</span>
            <ChevronDown size={11} className={clsx('transition-transform', showArchived && 'rotate-180')} />
          </button>

          {showArchived && (
            <div className="space-y-0.5 mt-0.5">
              {(archivedSessions as ChatSession[]).length === 0 && (
                <p className="text-xs text-center py-3 px-3" style={{ color: 'var(--text-muted)' }}>No archived chats</p>
              )}
              {(archivedSessions as ChatSession[]).map((s: ChatSession) => (
                <div key={s.id}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer transition-all group opacity-60 hover:opacity-100"
                  style={{ background: 'var(--bg-overlay)' }}
                  onClick={() => navigate(`/chat/${s.id}`)}>
                  <Archive size={11} className="flex-shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <span className="text-xs truncate flex-1" style={{ color: 'var(--text-secondary)' }}>{s.title || 'Untitled'}</span>
                  <button
                    onClick={e => handleUnarchiveSession(s.id, e)}
                    className="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 rounded"
                    title="Unarchive"
                    style={{ color: 'var(--text-muted)' }}>
                    <ArchiveRestore size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Main chat area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Chat header */}
        <div className="flex items-center gap-3 px-4 py-3 border-b flex-shrink-0"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
          <Bot size={16} style={{ color: 'var(--accent)' }} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {activeSession
                ? sessions.find((s: ChatSession) => s.id === activeSession)?.title || 'Chat'
                : 'New Chat'}
            </p>
            {selectedDocName && (
              <p className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                <FileText size={10} className="inline mr-1" />{selectedDocName}
              </p>
            )}
          </div>

          {/* Export chat */}
          {activeSession && messages.length > 0 && (
            <div className="relative flex-shrink-0" ref={exportRef}>
              <button
                onClick={() => setExportOpen(o => !o)}
                disabled={exporting}
                title="Export chat"
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all border"
                style={{
                  background: 'var(--bg-elevated)',
                  borderColor: exportOpen ? 'var(--accent)' : 'var(--border)',
                  color: 'var(--text-secondary)',
                }}>
                {exporting ? <Loader2 size={11} className="animate-spin" /> : <FileDown size={11} />}
                <span className="hidden sm:inline">Export</span>
                <ChevronDown size={10} className={clsx('transition-transform', exportOpen && 'rotate-180')} style={{ opacity: 0.6 }} />
              </button>
              {exportOpen && (
                <div className="absolute right-0 top-full mt-1.5 rounded-xl overflow-hidden border shadow-xl z-50"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)', minWidth: '160px' }}>
                  <p className="px-3 py-2 text-xs font-semibold border-b" style={{ color: 'var(--text-muted)', borderColor: 'var(--border-subtle)' }}>
                    Export as
                  </p>
                  {([
                    { fmt: 'txt', label: 'Plain Text (.txt)', icon: FileText },
                    { fmt: 'md',  label: 'Markdown (.md)',    icon: BookOpen },
                    { fmt: 'docx',label: 'Word Doc (.docx)',  icon: Files },
                  ] as { fmt: 'txt' | 'md' | 'docx'; label: string; icon: React.ElementType }[]).map(({ fmt, label, icon: Icon }) => (
                    <button key={fmt}
                      onClick={() => handleExport(fmt)}
                      className="w-full flex items-center gap-2.5 px-3 py-2.5 text-xs transition-colors hover:bg-white/[0.04] text-left"
                      style={{ color: 'var(--text-secondary)' }}>
                      <Icon size={12} style={{ flexShrink: 0 }} />
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Model selector */}
          <div className="relative flex-shrink-0" ref={modelDropdownRef}>
            <button
              onClick={() => setModelDropdownOpen((o: boolean) => !o)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all border"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: modelDropdownOpen ? 'var(--accent)' : 'var(--border)',
                color: 'var(--text-secondary)',
              }}>
              <Bot size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span className="max-w-[140px] truncate font-mono">{selectedModel || 'Select model'}</span>
              <ChevronDown size={10} className={clsx('transition-transform flex-shrink-0', modelDropdownOpen && 'rotate-180')}
                style={{ opacity: 0.6 }} />
            </button>

            {modelDropdownOpen && (
              <div className="absolute right-0 top-full mt-1.5 rounded-xl overflow-hidden border shadow-xl z-50"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)', minWidth: '200px', maxWidth: '280px' }}>
                <p className="px-3 py-2 text-xs font-semibold border-b" style={{ color: 'var(--text-muted)', borderColor: 'var(--border-subtle)' }}>
                  Available models
                </p>
                <div className="p-1.5 space-y-0.5 max-h-60 overflow-y-auto">
                  {(models?.models?.length ? models.models : [models?.default || 'llama3.2']).map((m: string) => (
                    <button key={m}
                      onClick={() => { setSelectedModel(m); setModelDropdownOpen(false) }}
                      className={clsx(
                        'w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors text-left',
                        m !== selectedModel && 'hover:bg-white/[0.04]'
                      )}
                      style={m === selectedModel
                        ? { background: 'var(--accent)20', color: 'var(--accent)' }
                        : { color: 'var(--text-secondary)' }}>
                      {m === selectedModel
                        ? <CheckCircle2 size={11} style={{ flexShrink: 0 }} />
                        : <Bot size={11} style={{ flexShrink: 0, opacity: 0.4 }} />}
                      <span className="truncate font-mono">{m}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.length === 0 && (
            <div className="flex flex-col items-center justify-center h-full text-center py-16 animate-fade-in">
              <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4"
                style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                <Bot size={28} style={{ color: 'var(--accent)' }} />
              </div>
              <h2 className="text-xl font-bold mb-2"
                style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
                Ask anything about your documents
              </h2>
              <p className="text-sm max-w-md mb-8" style={{ color: 'var(--text-secondary)' }}>
                Chat with your policies, leases, contracts and more. I'll retrieve relevant information and answer with citations.
              </p>

              {/* Context selectors */}
              <div className="w-full max-w-md space-y-3">
                {/* Division + Category row */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <p className="text-xs mb-1.5 text-left flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <Layers size={10} /> Division
                    </p>
                    <select className="input-field text-sm w-full"
                      value={selectedDivision || ''}
                      onChange={e => {
                        setSelectedDivision(e.target.value ? parseInt(e.target.value) : null)
                        setSelectedCategory(null)
                      }}>
                      <option value="">All divisions</option>
                      {divisions.map((d: Division) => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <p className="text-xs mb-1.5 text-left flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <Tag size={10} /> Category
                    </p>
                    <select className="input-field text-sm w-full"
                      value={selectedCategory || ''}
                      onChange={e => { setSelectedCategory(e.target.value ? parseInt(e.target.value) : null); setSelectedSubcategory(null) }}
                      disabled={!selectedDivision}>
                      <option value="">All categories</option>
                      {divCategories.map((c: DocumentCategory) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Sub-category — shown when a category is selected and has subcategories */}
                {selectedCategory && chatSubcategories.length > 0 && (
                  <div>
                    <p className="text-xs mb-1.5 text-left flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <Tag size={10} /> Sub-category
                    </p>
                    <select className="input-field text-sm w-full"
                      value={selectedSubcategory || ''}
                      onChange={e => setSelectedSubcategory(e.target.value ? parseInt(e.target.value) : null)}>
                      <option value="">All sub-categories</option>
                      {chatSubcategories.map((s: DocumentSubCategory) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Doc selector — single or multi mode */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <p className="text-xs flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <FileText size={10} /> {multiDocMode ? 'Select documents (multi-focus)' : 'Specific document (optional)'}
                    </p>
                    <button
                      onClick={() => { setMultiDocMode(m => !m); setSelectedDocs([]); setSelectedDoc(null) }}
                      className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-lg transition-all"
                      style={{
                        background: multiDocMode ? 'var(--accent)20' : 'var(--bg-overlay)',
                        color: multiDocMode ? 'var(--accent)' : 'var(--text-muted)',
                        border: `1px solid ${multiDocMode ? 'var(--accent)40' : 'var(--border)'}`,
                      }}
                      title="Toggle multi-document mode">
                      <Files size={9} /> Multi
                    </button>
                  </div>
                  {!multiDocMode ? (
                    <select className="input-field text-sm w-full"
                      value={selectedDoc || ''}
                      onChange={e => setSelectedDoc(e.target.value ? parseInt(e.target.value) : null)}>
                      <option value="">All documents</option>
                      {docs.map((d: any) => (
                        <option key={d.id} value={d.id}>{d.title || d.original_filename}</option>
                      ))}
                    </select>
                  ) : (
                    <div className="rounded-xl border p-2 space-y-1 max-h-36 overflow-y-auto"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}>
                      {docs.length === 0 && (
                        <p className="text-xs text-center py-2" style={{ color: 'var(--text-muted)' }}>No documents available</p>
                      )}
                      {docs.map((d: any) => {
                        const checked = selectedDocs.includes(d.id)
                        return (
                          <label key={d.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer transition-all hover:bg-white/[0.03]">
                            <input type="checkbox" checked={checked}
                              onChange={() => setSelectedDocs(prev =>
                                checked ? prev.filter(id => id !== d.id) : [...prev, d.id]
                              )}
                              className="w-3 h-3 accent-purple-500 rounded" />
                            <span className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                              {d.title || d.original_filename}
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  )}
                  {multiDocMode && selectedDocs.length > 0 && (
                    <p className="text-xs mt-1" style={{ color: 'var(--accent)' }}>
                      <Files size={9} className="inline mr-1" />{selectedDocs.length} document{selectedDocs.length !== 1 ? 's' : ''} selected
                    </p>
                  )}
                </div>

                {/* Active context pill */}
                {(selectedDivision || selectedCategory || selectedSubcategory) && (
                  <div className="flex items-center gap-2 flex-wrap">
                    {selectedDivision && (
                      <span className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-full"
                        style={{ background: 'var(--accent)18', color: 'var(--accent)', border: '1px solid var(--accent)33' }}>
                        <Layers size={9} />
                        {divisions.find((d: Division) => d.id === selectedDivision)?.name}
                      </span>
                    )}
                    {selectedCategory && (
                      <span className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-full"
                        style={{ background: 'rgba(52,211,153,0.12)', color: '#34d399', border: '1px solid rgba(52,211,153,0.3)' }}>
                        <Tag size={9} />
                        {divCategories.find((c: DocumentCategory) => c.id === selectedCategory)?.name}
                      </span>
                    )}
                    {selectedSubcategory && (
                      <span className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-full"
                        style={{ background: 'rgba(96,165,250,0.12)', color: '#60a5fa', border: '1px solid rgba(96,165,250,0.3)' }}>
                        <Tag size={9} />
                        {chatSubcategories.find((s: DocumentSubCategory) => s.id === selectedSubcategory)?.name}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Starter prompts */}
              <div className="grid grid-cols-2 gap-2 mt-6 w-full max-w-lg">
                {[
                  'Summarize the key points of this lease',
                  'What are the payment terms?',
                  'List all compliance requirements',
                  'What are the termination conditions?',
                ].map(prompt => (
                  <button key={prompt}
                    onClick={() => { setInput(prompt); textareaRef.current?.focus() }}
                    className="text-left px-3 py-2.5 rounded-xl text-xs transition-all hover:border-purple-500/40"
                    style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                    <ChevronRight size={10} className="inline mr-1" style={{ color: 'var(--accent)' }} />
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg, i) => (
            <MessageBubble 
              key={i} 
              msg={msg} 
              prevMsg={i > 0 ? messages[i-1] : undefined}
              sessionId={activeSession}
              onCopy={handleCopy} 
            />
          ))}
          <div ref={messagesEndRef} />
        </div>

        {/* Input area */}
        <div className="px-4 pb-4 flex-shrink-0">
          {/* Active context pills during chat */}
          {messages.length > 0 && (selectedDivision || selectedCategory || selectedSubcategory || selectedDoc || selectedDocs.length > 0) && (
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              {selectedDivision && (
                <span className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
                  style={{ background: 'var(--accent)18', color: 'var(--accent)', border: '1px solid var(--accent)30' }}>
                  <Layers size={9} />
                  {divisions.find((d: Division) => d.id === selectedDivision)?.name || 'Division'}
                </span>
              )}
              {selectedCategory && (
                <span className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
                  style={{ background: 'rgba(52,211,153,0.1)', color: '#34d399', border: '1px solid rgba(52,211,153,0.25)' }}>
                  <Tag size={9} />
                  {divCategories.find((c: DocumentCategory) => c.id === selectedCategory)?.name || 'Category'}
                </span>
              )}
              {selectedSubcategory && (
                <span className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
                  style={{ background: 'rgba(96,165,250,0.1)', color: '#60a5fa', border: '1px solid rgba(96,165,250,0.25)' }}>
                  <Tag size={9} />
                  {chatSubcategories.find((s: DocumentSubCategory) => s.id === selectedSubcategory)?.name || 'Sub-category'}
                </span>
              )}
              {!multiDocMode && selectedDocName && (
                <span className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
                  style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                  <FileText size={9} /> {selectedDocName}
                </span>
              )}
              {multiDocMode && selectedDocs.length > 0 && (
                <span className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg"
                  style={{ background: 'var(--accent)18', color: 'var(--accent)', border: '1px solid var(--accent)30' }}>
                  <Files size={9} /> {selectedDocs.length} docs focused
                </span>
              )}
            </div>
          )}
          
          {selectedImage && (
            <div className="relative mb-2 inline-block">
              <img src={selectedImage} alt="Preview" className="h-16 rounded border" style={{ borderColor: 'var(--border)' }} />
              <button onClick={() => setSelectedImage(null)} className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-0.5">
                <XIcon size={12} />
              </button>
            </div>
          )}

          <div className="flex items-end gap-2 rounded-2xl p-2"
            style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
            <button 
              onClick={() => fileInputRef.current?.click()}
              className="w-9 h-9 flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              title="Attach image"
              style={{ color: 'var(--text-muted)' }}
            >
              <ImageIcon size={18} />
            </button>
            <input 
              type="file" 
              accept="image/*" 
              className="hidden" 
              ref={fileInputRef} 
              onChange={handleImageUpload} 
            />
            <textarea
              ref={textareaRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKey}
              rows={1}
              placeholder="Ask a question about your documents…"
              className="flex-1 resize-none outline-none text-sm bg-transparent px-2 py-1.5 max-h-32"
              style={{ color: 'var(--text-primary)', minHeight: '2.5rem' }}
              disabled={isStreaming}
            />
            {isStreaming ? (
              <button
                onClick={handleStop}
                className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 transition-all"
                style={{ background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.45)', color: '#ef4444' }}
                title="Stop generation">
                <Square size={14} fill="currentColor" />
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={!input.trim() && !selectedImage}
                className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 transition-all"
                style={{
                  background: (input.trim() || selectedImage) ? 'var(--accent)' : 'var(--bg-overlay)',
                  color: (input.trim() || selectedImage) ? 'white' : 'var(--text-muted)',
                }}>
                <Send size={16} />
              </button>
            )}
          </div>
          <p className="text-center text-xs mt-2" style={{ color: 'var(--text-muted)' }}>
            <Zap size={9} className="inline mr-1" />
            Responses are AI-generated. Always verify important information.
          </p>
        </div>
      </div>
    </div>
  )
}

