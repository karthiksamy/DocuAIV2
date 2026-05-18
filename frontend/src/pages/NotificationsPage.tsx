import { useQuery, useMutation, useQueryClient } from 'react-query'
import { Bell, CheckCheck, Trash2, ExternalLink, Loader2 } from 'lucide-react'
import { notificationsApi } from '../services/api'
import { format } from 'date-fns'
import toast from 'react-hot-toast'
import { Link } from 'react-router-dom'

interface Notification {
  id: number
  user_id: number
  type: string
  title: string
  message: string
  link: string | null
  is_read: boolean
  created_at: string
}

const TYPE_STYLE: Record<string, { color: string }> = {
  expiry_warning: { color: '#fb923c' },
  recrawl_done:   { color: '#34d399' },
  system:         { color: '#60a5fa' },
}

export default function NotificationsPage() {
  const qc = useQueryClient()

  const { data, isFetching, refetch } = useQuery(
    'notifications-all',
    () => notificationsApi.list({ page: 1 }).then(r => r.data),
    { refetchInterval: 30_000 },
  )

  const notifications: Notification[] = data?.items ?? []
  const unreadCount: number = data?.unread_count ?? 0

  const markReadMut = useMutation(
    (id: number) => notificationsApi.markRead(id),
    { onSuccess: () => { qc.invalidateQueries('notifications-all'); qc.invalidateQueries('notifications-unread-count') } }
  )

  const markAllMut = useMutation(
    () => notificationsApi.markAllRead(),
    { onSuccess: () => { toast.success('All marked as read.'); qc.invalidateQueries('notifications-all'); qc.invalidateQueries('notifications-unread-count') } }
  )

  const deleteMut = useMutation(
    (id: number) => notificationsApi.delete(id),
    { onSuccess: () => { qc.invalidateQueries('notifications-all'); qc.invalidateQueries('notifications-unread-count') } }
  )

  return (
    <div className="h-full flex flex-col p-6 gap-4" style={{ background: 'var(--bg-base)' }}>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>Notifications</h1>
          <p className="text-sm mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {unreadCount > 0 ? `${unreadCount} unread` : 'All caught up!'}
          </p>
        </div>
        {unreadCount > 0 && (
          <button
            onClick={() => markAllMut.mutate()}
            disabled={markAllMut.isLoading}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border transition-colors"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            {markAllMut.isLoading ? <Loader2 size={12} className="animate-spin" /> : <CheckCheck size={12} />}
            Mark all read
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto space-y-2 pr-1">
        {isFetching && notifications.length === 0 && (
          <div className="flex items-center justify-center h-24" style={{ color: 'var(--text-muted)' }}>
            <Loader2 size={20} className="animate-spin" />
          </div>
        )}
        {!isFetching && notifications.length === 0 && (
          <div className="flex flex-col items-center justify-center h-48 gap-2"
            style={{ color: 'var(--text-muted)' }}>
            <Bell size={28} className="opacity-30" />
            <p className="text-sm">No notifications yet.</p>
          </div>
        )}

        {notifications.map(n => {
          const style = TYPE_STYLE[n.type] ?? { color: 'var(--accent)' }
          return (
            <div
              key={n.id}
              className="flex items-start gap-3 rounded-xl border p-4 transition-colors"
              style={{
                background: n.is_read ? 'var(--bg-surface)' : 'var(--bg-elevated)',
                borderColor: n.is_read ? 'var(--border-subtle)' : style.color + '44',
              }}
            >
              <div className="w-2 h-2 rounded-full mt-1.5 flex-shrink-0"
                style={{ background: n.is_read ? 'var(--text-muted)' : style.color }} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{n.title}</p>
                <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {n.message}
                </p>
                <div className="flex items-center gap-3 mt-1.5">
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {format(new Date(n.created_at), 'dd MMM yyyy HH:mm')}
                  </p>
                  {n.link && (
                    <Link to={n.link}
                      className="flex items-center gap-0.5 text-xs"
                      style={{ color: style.color }}>
                      <ExternalLink size={10} /> View
                    </Link>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                {!n.is_read && (
                  <button onClick={() => markReadMut.mutate(n.id)}
                    className="p-1 rounded" style={{ color: 'var(--text-muted)' }} title="Mark as read">
                    <CheckCheck size={13} />
                  </button>
                )}
                <button onClick={() => deleteMut.mutate(n.id)}
                  className="p-1 rounded hover:text-red-400" style={{ color: 'var(--text-muted)' }} title="Delete">
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
