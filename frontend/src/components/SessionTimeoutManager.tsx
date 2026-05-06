import { useEffect, useState, useRef, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { Clock, RefreshCw, LogOut, AlertTriangle } from 'lucide-react'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore } from '../store/settingsStore'
import { authApi } from '../services/api'
import toast from 'react-hot-toast'

const WARNING_BEFORE_MS = 5 * 60 * 1000    // show popup 5 min before expiry
const EXTENSION_MINUTES = 15
const MAX_EXTENSIONS = 4
const TICK_INTERVAL_MS = 10_000             // check every 10 s

function formatRemaining(ms: number): string {
  if (ms <= 0) return '0:00'
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export default function SessionTimeoutManager() {
  const navigate = useNavigate()
  const { accessToken, tokenExpiresAt, sessionExtensionsUsed, logout, setAccessToken } = useAuthStore()
  const { settings } = useSettingsStore()
  const accent = settings.primary_color || '#7C6AF5'

  const [showWarning, setShowWarning] = useState(false)
  const [remaining, setRemaining] = useState<number>(0)
  const [extending, setExtending] = useState(false)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const handleLogout = useCallback(() => {
    logout()
    navigate('/login')
  }, [logout, navigate])

  const handleExtend = useCallback(async () => {
    if (sessionExtensionsUsed >= MAX_EXTENSIONS) {
      toast.error('Maximum session extensions reached. Please log in again.')
      handleLogout()
      return
    }
    setExtending(true)
    try {
      const res = await authApi.extendSession()
      setAccessToken(res.data.access_token)
      setShowWarning(false)
      const remaining = res.data.extensions_remaining
      toast.success(
        `Session extended by ${EXTENSION_MINUTES} min. ${remaining} extension${remaining !== 1 ? 's' : ''} remaining.`
      )
    } catch (err: any) {
      const detail = err.response?.data?.detail || ''
      if (detail.includes('Maximum') || err.response?.status === 401) {
        toast.error('Maximum session extensions reached. Please log in again.')
        handleLogout()
      } else {
        toast.error('Failed to extend session')
      }
    } finally {
      setExtending(false)
    }
  }, [sessionExtensionsUsed, setAccessToken, handleLogout])

  useEffect(() => {
    if (!accessToken || !tokenExpiresAt) {
      setShowWarning(false)
      return
    }

    const check = () => {
      const now = Date.now()
      const ms = tokenExpiresAt - now
      setRemaining(ms)

      if (ms <= 0) {
        // Expired
        setShowWarning(false)
        toast.error('Your session has expired. Please log in again.')
        handleLogout()
        return
      }

      if (ms <= WARNING_BEFORE_MS) {
        setShowWarning(true)
      } else {
        setShowWarning(false)
      }
    }

    check()
    intervalRef.current = setInterval(check, TICK_INTERVAL_MS)
    return () => { if (intervalRef.current) clearInterval(intervalRef.current) }
  }, [accessToken, tokenExpiresAt, handleLogout])

  if (!showWarning) return null

  const isLastExtension = sessionExtensionsUsed >= MAX_EXTENSIONS - 1
  const extensionsLeft = MAX_EXTENSIONS - sessionExtensionsUsed

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}>
      <div className="w-full max-w-sm rounded-2xl overflow-hidden shadow-2xl animate-slide-up"
        style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>

        {/* Warning banner */}
        <div className="px-6 pt-6 pb-4 text-center">
          <div className="w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-4"
            style={{ background: isLastExtension ? 'rgba(239,68,68,0.12)' : 'rgba(245,158,11,0.12)' }}>
            {isLastExtension
              ? <AlertTriangle size={28} style={{ color: '#ef4444' }} />
              : <Clock size={28} style={{ color: '#f59e0b' }} />
            }
          </div>

          <h3 className="text-lg font-bold mb-1"
            style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            {isLastExtension ? 'Last Extension Available' : 'Session Expiring Soon'}
          </h3>

          <p className="text-sm mb-3" style={{ color: 'var(--text-secondary)' }}>
            Your session will expire in{' '}
            <span className="font-bold" style={{ color: isLastExtension ? '#ef4444' : '#f59e0b' }}>
              {formatRemaining(remaining)}
            </span>
          </p>

          {isLastExtension && (
            <p className="text-xs px-3 py-2 rounded-lg mb-2"
              style={{ background: 'rgba(239,68,68,0.08)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.2)' }}>
              This is your last extension. After this you must log in again.
            </p>
          )}

          {!isLastExtension && (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {extensionsLeft} extension{extensionsLeft !== 1 ? 's' : ''} remaining
            </p>
          )}
        </div>

        {/* Timer bar */}
        <div className="px-6 pb-4">
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-overlay)' }}>
            <div
              className="h-full rounded-full transition-all duration-1000"
              style={{
                width: `${Math.min((remaining / WARNING_BEFORE_MS) * 100, 100)}%`,
                background: isLastExtension ? '#ef4444' : '#f59e0b',
              }}
            />
          </div>
        </div>

        {/* Actions */}
        <div className="px-6 pb-6 flex gap-2">
          <button
            onClick={handleLogout}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium transition-all btn-ghost"
          >
            <LogOut size={14} /> Log out
          </button>

          <button
            onClick={handleExtend}
            disabled={extending}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-50"
            style={{ background: accent, color: '#fff' }}
          >
            {extending
              ? <><RefreshCw size={14} className="animate-spin" /> Extending…</>
              : <><RefreshCw size={14} /> Extend +{EXTENSION_MINUTES}m</>
            }
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Session Countdown Badge (shown in sidebar nav) ────────────────────────────
export function SessionCountdownBadge() {
  const { tokenExpiresAt, accessToken } = useAuthStore()
  const [remaining, setRemaining] = useState<number | null>(null)

  useEffect(() => {
    if (!tokenExpiresAt) return
    const update = () => setRemaining(Math.max(tokenExpiresAt - Date.now(), 0))
    update()
    const id = setInterval(update, 10_000)
    return () => clearInterval(id)
  }, [tokenExpiresAt, accessToken])

  if (!tokenExpiresAt || remaining === null) return null

  const isUrgent  = remaining < 5 * 60 * 1000
  const isWarning = remaining < 30 * 60 * 1000

  // For long durations show h:mm, for short show m:ss
  const formatBadge = (ms: number) => {
    if (ms <= 0) return '0:00'
    const totalSec = Math.floor(ms / 1000)
    const h = Math.floor(totalSec / 3600)
    const m = Math.floor((totalSec % 3600) / 60)
    const s = totalSec % 60
    if (h > 0) return `${h}h ${m}m`
    return `${m}:${s.toString().padStart(2, '0')}`
  }

  return (
    <div
      className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs w-full"
      style={{
        background: isUrgent
          ? 'rgba(239,68,68,0.12)'
          : isWarning
          ? 'rgba(245,158,11,0.1)'
          : 'rgba(124,106,245,0.08)',
        color: isUrgent ? '#ef4444' : isWarning ? '#f59e0b' : 'var(--text-muted)',
        border: `1px solid ${isUrgent ? 'rgba(239,68,68,0.2)' : isWarning ? 'rgba(245,158,11,0.2)' : 'var(--border)'}`,
      }}
    >
      <Clock size={11} className="flex-shrink-0" />
      <span className="flex-1">Session</span>
      <span className="font-mono font-medium">{formatBadge(remaining)}</span>
    </div>
  )
}
