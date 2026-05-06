import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Eye, EyeOff, Lock, Loader2, ShieldCheck } from 'lucide-react'
import { userApi } from '../services/api'
import { useSettingsStore } from '../store/settingsStore'
import toast from 'react-hot-toast'

export default function ChangePasswordPage() {
  const [form, setForm] = useState({ current: '', next: '', confirm: '' })
  const [show, setShow] = useState({ current: false, next: false, confirm: false })
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const forced = params.get('forced') === '1'
  const { settings } = useSettingsStore()

  const validate = () => {
    const e: Record<string, string> = {}
    if (!form.current) e.current = 'Current password is required'
    if (form.next.length < 8) e.next = 'Must be at least 8 characters'
    if (form.next === form.current) e.next = 'New password must differ from current'
    if (form.next !== form.confirm) e.confirm = 'Passwords do not match'
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!validate()) return
    setLoading(true)
    try {
      await userApi.changePassword(form.current, form.next)
      toast.success('Password changed successfully')
      navigate('/dashboard')
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to change password')
    } finally {
      setLoading(false)
    }
  }

  const accentColor = settings.primary_color || '#7C6AF5'

  return (
    <div className="min-h-screen flex items-center justify-center p-6"
      style={{ background: 'var(--bg-base)' }}>
      <div className="w-full max-w-md">

        {/* Logo / App name */}
        <div className="flex items-center gap-3 mb-8 justify-center">
          {settings.logo_url ? (
            <img src={settings.logo_url} alt="logo" className="h-9 w-auto object-contain" />
          ) : (
            <div className="w-9 h-9 rounded-xl flex items-center justify-center"
              style={{ background: accentColor }}>
              <Lock size={18} className="text-white" />
            </div>
          )}
          <span className="text-xl font-bold" style={{ fontFamily: 'Syne, sans-serif' }}>
            {settings.app_name}
          </span>
        </div>

        <div className="rounded-2xl p-8 space-y-6"
          style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>

          {/* Header */}
          <div className="text-center space-y-1">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center mx-auto mb-3"
              style={{ background: accentColor + '20' }}>
              <ShieldCheck size={24} style={{ color: accentColor }} />
            </div>
            <h1 className="text-xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              {forced ? 'Password Expired' : 'Change Password'}
            </h1>
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              {forced
                ? 'Your password has expired. Please set a new password to continue.'
                : 'Update your account password below.'}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Current password */}
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Current Password
              </label>
              <div className="relative">
                <input
                  type={show.current ? 'text' : 'password'}
                  className="input-field pr-10"
                  placeholder="••••••••"
                  value={form.current}
                  onChange={e => setForm(f => ({ ...f, current: e.target.value }))}
                  autoFocus
                />
                <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => setShow(s => ({ ...s, current: !s.current }))}>
                  {show.current ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              {errors.current && <p className="text-xs mt-1" style={{ color: '#ef4444' }}>{errors.current}</p>}
            </div>

            {/* New password */}
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                New Password
              </label>
              <div className="relative">
                <input
                  type={show.next ? 'text' : 'password'}
                  className="input-field pr-10"
                  placeholder="••••••••"
                  value={form.next}
                  onChange={e => setForm(f => ({ ...f, next: e.target.value }))}
                />
                <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => setShow(s => ({ ...s, next: !s.next }))}>
                  {show.next ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              {errors.next && <p className="text-xs mt-1" style={{ color: '#ef4444' }}>{errors.next}</p>}
              {/* Strength hints */}
              {form.next.length > 0 && (
                <div className="flex gap-1 mt-2">
                  {[8, 12, 16].map((len, i) => (
                    <div key={i} className="h-1 flex-1 rounded-full transition-colors"
                      style={{ background: form.next.length >= len ? accentColor : 'var(--border)' }} />
                  ))}
                </div>
              )}
            </div>

            {/* Confirm */}
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Confirm New Password
              </label>
              <div className="relative">
                <input
                  type={show.confirm ? 'text' : 'password'}
                  className="input-field pr-10"
                  placeholder="••••••••"
                  value={form.confirm}
                  onChange={e => setForm(f => ({ ...f, confirm: e.target.value }))}
                />
                <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => setShow(s => ({ ...s, confirm: !s.confirm }))}>
                  {show.confirm ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              {errors.confirm && <p className="text-xs mt-1" style={{ color: '#ef4444' }}>{errors.confirm}</p>}
            </div>

            <button
              type="submit"
              disabled={loading}
              className="btn-primary w-full flex items-center justify-center gap-2 py-3 mt-2"
              style={{ background: accentColor }}
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
              {loading ? 'Saving…' : 'Change Password'}
            </button>
          </form>

          {!forced && (
            <p className="text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              <button onClick={() => navigate(-1)} className="underline hover:opacity-80">
                Cancel
              </button>
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
