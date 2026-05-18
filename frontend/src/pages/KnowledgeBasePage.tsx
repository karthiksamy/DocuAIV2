import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import {
  BookOpen, Plus, Edit3, Trash2, Eye, Tag, Search, X, ChevronLeft, ChevronRight,
  CheckCircle2, Loader2,
} from 'lucide-react'
import { kbApi } from '../services/api'
import { useAuthStore } from '../store/authStore'
import toast from 'react-hot-toast'
import { format } from 'date-fns'

interface KBArticle {
  id: number
  question: string
  answer: string
  tags: string[]
  division_id: number | null
  is_active: boolean
  view_count: number
  created_by: number
  created_at: string
}

function ArticleModal({ article, onClose }: {
  article?: KBArticle
  onClose: () => void
}) {
  const qc = useQueryClient()
  const [question, setQuestion] = useState(article?.question ?? '')
  const [answer, setAnswer]     = useState(article?.answer ?? '')
  const [tagInput, setTagInput] = useState(article?.tags.join(', ') ?? '')

  const createMut = useMutation(
    (data: any) => kbApi.create(data),
    { onSuccess: () => { toast.success('Article created.'); qc.invalidateQueries('kb-articles'); onClose() } }
  )
  const updateMut = useMutation(
    (data: any) => kbApi.update(article!.id, data),
    { onSuccess: () => { toast.success('Article updated.'); qc.invalidateQueries('kb-articles'); onClose() } }
  )

  const handleSave = () => {
    if (!question.trim() || !answer.trim()) return toast.error('Question and answer are required.')
    const tags = tagInput.split(',').map(t => t.trim()).filter(Boolean)
    const payload = { question: question.trim(), answer: answer.trim(), tags }
    if (article) updateMut.mutate(payload)
    else createMut.mutate(payload)
  }

  const saving = createMut.isLoading || updateMut.isLoading

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-2xl rounded-2xl border p-6 space-y-4"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between">
          <h2 className="font-semibold" style={{ color: 'var(--text-primary)' }}>
            {article ? 'Edit Article' : 'New KB Article'}
          </h2>
          <button onClick={onClose} style={{ color: 'var(--text-muted)' }}><X size={16} /></button>
        </div>
        <div className="space-y-3">
          <div>
            <label className="text-xs font-medium block mb-1" style={{ color: 'var(--text-muted)' }}>Question</label>
            <input
              value={question}
              onChange={e => setQuestion(e.target.value)}
              placeholder="What is the question?"
              className="w-full px-3 py-2 text-sm rounded-lg border focus:outline-none"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
          <div>
            <label className="text-xs font-medium block mb-1" style={{ color: 'var(--text-muted)' }}>Answer</label>
            <textarea
              value={answer}
              onChange={e => setAnswer(e.target.value)}
              placeholder="Detailed answer…"
              rows={6}
              className="w-full px-3 py-2 text-sm rounded-lg border focus:outline-none resize-none"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
          <div>
            <label className="text-xs font-medium block mb-1" style={{ color: 'var(--text-muted)' }}>Tags (comma-separated)</label>
            <input
              value={tagInput}
              onChange={e => setTagInput(e.target.value)}
              placeholder="visa, migration, renewal"
              className="w-full px-3 py-2 text-sm rounded-lg border focus:outline-none"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-2 text-sm rounded-lg text-white"
            style={{ background: 'var(--accent)' }}
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
            {article ? 'Update' : 'Create'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ArticleViewModal({ article, onClose }: { article: KBArticle; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-2xl rounded-2xl border p-6 space-y-3 max-h-[80vh] overflow-y-auto"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-start justify-between gap-3">
          <h2 className="font-semibold leading-snug" style={{ color: 'var(--text-primary)' }}>{article.question}</h2>
          <button onClick={onClose} style={{ color: 'var(--text-muted)' }}><X size={16} /></button>
        </div>
        <p className="text-sm leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
          {article.answer}
        </p>
        {article.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-1">
            {article.tags.map(t => (
              <span key={t} className="text-xs px-2 py-0.5 rounded-full"
                style={{ background: 'var(--accent)1a', color: 'var(--accent)' }}>{t}</span>
            ))}
          </div>
        )}
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {article.view_count} views · Added {format(new Date(article.created_at), 'dd MMM yyyy')}
        </p>
      </div>
    </div>
  )
}

export default function KnowledgeBasePage() {
  const user = useAuthStore(s => s.user)
  const isAdmin = user?.role === 'admin' || user?.role === 'division_admin'
  const qc = useQueryClient()

  const [search, setSearch] = useState('')
  const [page, setPage]     = useState(1)
  const [editing, setEditing]   = useState<KBArticle | undefined>()
  const [creating, setCreating] = useState(false)
  const [viewing, setViewing]   = useState<KBArticle | undefined>()
  const pageSize = 20

  const { data, isFetching } = useQuery(
    ['kb-articles', search, page],
    () => kbApi.list({ search: search || undefined, page, page_size: pageSize }).then(r => r.data),
    { keepPreviousData: true },
  )

  const articles: KBArticle[] = data?.items ?? []
  const total = data?.total ?? 0
  const pages = Math.ceil(total / pageSize)

  const deleteMut = useMutation(
    (id: number) => kbApi.delete(id),
    {
      onSuccess: () => { toast.success('Article deleted.'); qc.invalidateQueries('kb-articles') },
      onError: () => toast.error('Failed to delete.'),
    }
  )

  return (
    <div className="h-full flex flex-col p-6 gap-4" style={{ background: 'var(--bg-base)' }}>
      {(creating || editing) && (
        <ArticleModal
          article={editing}
          onClose={() => { setEditing(undefined); setCreating(false) }}
        />
      )}
      {viewing && <ArticleViewModal article={viewing} onClose={() => setViewing(undefined)} />}

      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>Knowledge Base</h1>
          <p className="text-sm mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Frequently asked questions and answers.
          </p>
        </div>
        {isAdmin && (
          <button
            onClick={() => setCreating(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg text-white"
            style={{ background: 'var(--accent)' }}
          >
            <Plus size={14} /> New Article
          </button>
        )}
      </div>

      {/* Search */}
      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
        <input
          value={search}
          onChange={e => { setSearch(e.target.value); setPage(1) }}
          placeholder="Search questions and answers…"
          className="w-full pl-9 pr-4 py-2 text-sm rounded-lg border focus:outline-none"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
        />
      </div>

      {/* Articles */}
      <div className="flex-1 overflow-y-auto space-y-3 pr-1">
        {isFetching && articles.length === 0 && (
          <div className="flex items-center justify-center h-24" style={{ color: 'var(--text-muted)' }}>
            <Loader2 size={20} className="animate-spin" />
          </div>
        )}
        {!isFetching && articles.length === 0 && (
          <div className="flex flex-col items-center justify-center h-48 gap-2" style={{ color: 'var(--text-muted)' }}>
            <BookOpen size={28} className="opacity-30" />
            <p className="text-sm">No KB articles yet.</p>
            {isAdmin && <button onClick={() => setCreating(true)} className="text-sm font-medium" style={{ color: 'var(--accent)' }}>
              + Create the first article
            </button>}
          </div>
        )}
        {articles.map(a => (
          <div key={a.id}
            className="rounded-xl border p-4 space-y-2 transition-colors"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-start gap-2">
              <p className="flex-1 text-sm font-medium leading-snug" style={{ color: 'var(--text-primary)' }}>
                {a.question}
              </p>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button onClick={() => setViewing(a)} className="p-1 rounded" style={{ color: 'var(--text-muted)' }} title="View">
                  <Eye size={13} />
                </button>
                {isAdmin && <>
                  <button onClick={() => setEditing(a)} className="p-1 rounded" style={{ color: 'var(--text-muted)' }} title="Edit">
                    <Edit3 size={13} />
                  </button>
                  <button
                    onClick={() => { if (confirm('Delete this article?')) deleteMut.mutate(a.id) }}
                    className="p-1 rounded hover:text-red-400"
                    style={{ color: 'var(--text-muted)' }} title="Delete"
                  >
                    <Trash2 size={13} />
                  </button>
                </>}
              </div>
            </div>
            <p className="text-xs line-clamp-2 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {a.answer}
            </p>
            {a.tags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {a.tags.map(t => (
                  <span key={t} className="flex items-center gap-0.5 text-xs px-1.5 py-0.5 rounded-full"
                    style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}>
                    <Tag size={9} />{t}
                  </span>
                ))}
              </div>
            )}
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {a.view_count} views · {format(new Date(a.created_at), 'dd MMM yyyy')}
            </p>
          </div>
        ))}
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1}
            className="p-1 rounded disabled:opacity-30" style={{ color: 'var(--text-secondary)' }}>
            <ChevronLeft size={16} />
          </button>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>Page {page} of {pages}</span>
          <button onClick={() => setPage(p => Math.min(pages, p + 1))} disabled={page >= pages}
            className="p-1 rounded disabled:opacity-30" style={{ color: 'var(--text-secondary)' }}>
            <ChevronRight size={16} />
          </button>
        </div>
      )}
    </div>
  )
}
