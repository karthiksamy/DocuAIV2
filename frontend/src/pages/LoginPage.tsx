import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Eye, EyeOff, FileText, Lock, User, Loader2, ShieldCheck, Zap, Brain } from 'lucide-react'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore } from '../store/settingsStore'
import { authApi } from '../services/api'
import toast from 'react-hot-toast'

export default function LoginPage() {
  const [form, setForm] = useState({ username: '', password: '' })
  const [showPass, setShowPass] = useState(false)
  const [loading, setLoading] = useState(false)
  const { setAuth } = useAuthStore()
  const { settings } = useSettingsStore()
  const navigate = useNavigate()

  const accent = settings.primary_color || '#7C6AF5'

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.username || !form.password) return
    setLoading(true)
    try {
      const res = await authApi.login(form.username, form.password)
      const { access_token, refresh_token, must_change_password } = res.data

      useAuthStore.getState().setAuth(null as any, access_token, refresh_token)
      const meRes = await authApi.me()
      useAuthStore.getState().setUser(meRes.data)
      setAuth(meRes.data, access_token, refresh_token)

      toast.success(`Welcome back, ${meRes.data.full_name || meRes.data.username}!`)

      if (must_change_password) {
        navigate('/change-password?forced=1')
      } else if (res.data.needs_model_setup) {
        navigate('/setup')
      } else {
        navigate('/dashboard')
      }
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Login failed')
    } finally {
      setLoading(false)
    }
  }

  const features = [
    { icon: Brain, label: 'AI-Powered Q&A', desc: 'Ask questions across all your documents' },
    { icon: ShieldCheck, label: '100% On-Premise', desc: 'No data ever leaves your server' },
    { icon: Zap, label: 'Instant Answers', desc: 'OCR, summarise, and extract in seconds' },
  ]

  return (
    <div className="min-h-screen flex" style={{ background: 'var(--bg-base)' }}>

      {/* ── Left panel ── */}
      <div className="hidden lg:flex flex-col justify-between w-[52%] p-12 relative overflow-hidden"
        style={{ background: 'var(--bg-surface)', borderRight: '1px solid var(--border-subtle)' }}>

        {/* decorative blobs */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden">
          <div className="absolute -top-32 -left-32 w-96 h-96 rounded-full blur-3xl opacity-20"
            style={{ background: accent }} />
          <div className="absolute bottom-0 right-0 w-[28rem] h-[28rem] rounded-full blur-3xl opacity-10"
            style={{ background: accent }} />
          <div className="absolute inset-0"
            style={{
              backgroundImage: 'radial-gradient(circle at 1px 1px, var(--border) 1px, transparent 0)',
              backgroundSize: '28px 28px',
              opacity: 0.25,
            }} />
        </div>

        {/* top logo */}
        <div className="relative flex items-center gap-3">
          {settings.logo_url ? (
            <img src={settings.logo_url} alt="logo" className="h-9 w-auto object-contain" />
          ) : (
            <div className="w-9 h-9 rounded-xl flex items-center justify-center shadow-lg"
              style={{ background: accent }}>
              <FileText size={18} className="text-white" />
            </div>
          )}
          <span className="text-xl font-bold tracking-tight"
            style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            {settings.app_name}
          </span>
        </div>

        {/* hero text */}
        <div className="relative space-y-8">
          <div>
            <h1 className="text-4xl font-bold leading-snug mb-3"
              style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              {settings.tagline
                ? settings.tagline
                : <>Your documents,<br /><span style={{ color: accent }}>intelligently</span><br />understood.</>}
            </h1>
            <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Upload policies, contracts, reports and chat with them instantly using local AI.
            </p>
          </div>

          {/* feature cards */}
          <div className="space-y-3">
            {features.map(({ icon: Icon, label, desc }) => (
              <div key={label} className="flex items-start gap-3 rounded-xl p-3"
                style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                  style={{ background: accent + '22' }}>
                  <Icon size={15} style={{ color: accent }} />
                </div>
                <div>
                  <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{label}</p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* bottom badge */}
        <div className="relative flex items-center gap-2">
          <div className="w-2 h-2 rounded-full animate-pulse" style={{ background: '#22c55e' }} />
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            All processing runs locally — your data stays private
          </span>
        </div>
      </div>

      {/* ── Right panel ── */}
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="w-full max-w-sm">

          {/* mobile logo */}
          <div className="lg:hidden flex items-center gap-2 mb-8">
            {settings.logo_url ? (
              <img src={settings.logo_url} alt="logo" className="h-8 w-auto object-contain" />
            ) : (
              <div className="w-8 h-8 rounded-lg flex items-center justify-center"
                style={{ background: accent }}>
                <FileText size={15} className="text-white" />
              </div>
            )}
            <span className="font-bold text-lg" style={{ fontFamily: 'Syne, sans-serif' }}>
              {settings.app_name}
            </span>
          </div>

          {/* heading */}
          <div className="mb-8">
            <h2 className="text-2xl font-bold mb-1"
              style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              Sign in
            </h2>
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              Enter your credentials to access {settings.app_name}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">

            {/* Username */}
            <div>
              <label className="block text-xs font-medium mb-1.5"
                style={{ color: 'var(--text-secondary)' }}>
                Username
              </label>
              <div className="relative">
                <User size={14} className="absolute left-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  className="input-field pl-9"
                  placeholder="your_username"
                  value={form.username}
                  onChange={e => setForm(f => ({ ...f, username: e.target.value }))}
                  autoFocus
                />
              </div>
            </div>

            {/* Password */}
            <div>
              <label className="block text-xs font-medium mb-1.5"
                style={{ color: 'var(--text-secondary)' }}>
                Password
              </label>
              <div className="relative">
                <Lock size={14} className="absolute left-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }} />
                <input
                  type={showPass ? 'text' : 'password'}
                  className="input-field pl-9 pr-10"
                  placeholder="••••••••"
                  value={form.password}
                  onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
                />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => setShowPass(s => !s)}
                >
                  {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || !form.username || !form.password}
              className="btn-primary w-full flex items-center justify-center gap-2 py-3 mt-2 transition-opacity disabled:opacity-50"
              style={{ background: accent }}
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : null}
              {loading ? 'Signing in…' : 'Sign in'}
            </button>
          </form>

          {settings.support_email && (
            <p className="text-center text-xs mt-6" style={{ color: 'var(--text-muted)' }}>
              Need help?{' '}
              <a href={`mailto:${settings.support_email}`}
                className="underline hover:opacity-80" style={{ color: accent }}>
                Contact support
              </a>
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
