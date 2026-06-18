import { Outlet, NavLink, useNavigate, Link } from 'react-router-dom'
import { useState } from 'react'
import { useQuery } from 'react-query'
import {
  LayoutDashboard, FileText, MessageSquare, Mail,
  Shield, LogOut, ChevronLeft, ChevronRight, Bot, Menu, Cpu, Globe, Cloud, Sun, Moon,
  Database, Wand2, ScanText, Search, BookOpen, BarChart2, ClipboardList, Copy,
  GitCompare, Bell, LineChart,
} from 'lucide-react'
import { useAuthStore } from '../../store/authStore'
import { useThemeStore } from '../../store/themeStore'
import { useSettingsStore } from '../../store/settingsStore'
import { authApi, notificationsApi } from '../../services/api'
import { SessionCountdownBadge } from '../SessionTimeoutManager'
import clsx from 'clsx'

export default function AppLayout() {
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const { user, logout } = useAuthStore()
  const { theme, toggleTheme } = useThemeStore()
  const { settings } = useSettingsStore()
  const navigate = useNavigate()

  const { data: notifData } = useQuery(
    'notifications-unread-count',
    () => notificationsApi.list({ unread_only: true, page: 1 }).then(r => r.data),
    { refetchInterval: 60_000 },   // poll every minute
  )
  const unreadCount: number = notifData?.unread_count ?? 0

  // Resolve which features this user's role can access
  const role = user?.role ?? 'viewer'
  const isAdminLike = role === 'admin' || role === 'division_admin'
  const canLetterAssist = isAdminLike
    || (role === 'user'   && settings.letter_assist_for_user)
    || (role === 'viewer' && settings.letter_assist_for_viewer)
  const canDocGen = isAdminLike
    || (role === 'user'   && settings.doc_gen_for_user)
    || (role === 'viewer' && settings.doc_gen_for_viewer)

  // adminOnly: visible to admin + division_admin
  // centralAdminOnly: visible only to central admin (admin role)
  const navItems = [
    { to: '/dashboard',      icon: LayoutDashboard, label: 'Dashboard',     adminOnly: true,  centralAdminOnly: false },
    { to: '/documents',      icon: FileText,        label: 'Documents',     adminOnly: true,  centralAdminOnly: false },
    { to: '/chat',           icon: MessageSquare,   label: 'Chat',          adminOnly: false, centralAdminOnly: false },
    { to: '/letter-assist',  icon: Mail,            label: 'LetterAssist',  adminOnly: false, centralAdminOnly: false, featureEnabled: canLetterAssist },
    { to: '/mail-merge',     icon: Copy,            label: 'Mail Merge',    adminOnly: false, centralAdminOnly: false, featureEnabled: canLetterAssist },
    { to: '/doc-gen',        icon: Wand2,           label: 'DocGen',        adminOnly: false, centralAdminOnly: false, featureEnabled: canDocGen },
    { to: '/text-corrector', icon: ScanText,        label: 'Text Corrector',adminOnly: false, centralAdminOnly: false },
    { to: '/search',         icon: Search,          label: 'Search',        adminOnly: false, centralAdminOnly: false },
    { to: '/compare',        icon: GitCompare,      label: 'Compare Docs',  adminOnly: false, centralAdminOnly: false },
    { to: '/knowledge-base', icon: BookOpen,        label: 'Knowledge Base',adminOnly: false, centralAdminOnly: false },
    { to: '/data-analysis',  icon: LineChart,       label: 'Data Analysis', adminOnly: false, centralAdminOnly: false },
    { to: '/analytics',      icon: BarChart2,       label: 'Analytics',     adminOnly: true,  centralAdminOnly: false },
    { to: '/audit-log',      icon: ClipboardList,   label: 'Audit Log',     adminOnly: true,  centralAdminOnly: true  },
    { to: '/models',         icon: Cpu,             label: 'Models',        adminOnly: true,  centralAdminOnly: true  },
    { to: '/web-sources',    icon: Globe,           label: 'Web Sources',   adminOnly: true,  centralAdminOnly: true  },
    { to: '/cloud-sync',     icon: Cloud,           label: 'Cloud Sync',    adminOnly: true,  centralAdminOnly: true  },
    { to: '/extraction',     icon: Database,        label: 'Extraction',    adminOnly: true,  centralAdminOnly: true  },
  ]

  const handleLogout = async () => {
    try { await authApi.logout() } catch {}
    logout()
    navigate('/login')
  }

  const initials = user?.full_name
    ? user.full_name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)
    : user?.username?.slice(0, 2).toUpperCase() || 'U'

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: 'var(--bg-base)' }}>
      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={clsx(
          'fixed lg:relative z-50 flex flex-col h-full transition-all duration-300',
          'border-r',
          collapsed ? 'w-16' : 'w-60',
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}
      >
        {/* Logo */}
        <div className={clsx(
          'flex items-center h-14 px-4 border-b flex-shrink-0',
        )} style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2.5 overflow-hidden">
            <div className="flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center"
              style={{ background: 'var(--accent)' }}>
              <Bot size={14} className="text-white" />
            </div>
            {!collapsed && (
              <span className="font-bold text-base tracking-tight truncate"
                style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
                DocuAI
              </span>
            )}
          </div>
          <button
            onClick={() => setCollapsed(c => !c)}
            className="hidden lg:flex ml-auto p-1 rounded-md transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        </div>

        {/* Session timer */}
        <div className="px-3 py-2 flex-shrink-0">
          <SessionCountdownBadge />
        </div>

        {/* Nav */}
        <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto">
          {navItems.filter(item => {
            if (item.centralAdminOnly) return role === 'admin'
            if (item.adminOnly) return isAdminLike
            if ('featureEnabled' in item) return item.featureEnabled
            return true
          }).map(({ to, icon: Icon, label }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) => clsx(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-150',
                isActive
                  ? 'text-white'
                  : 'hover:text-white'
              )}
              style={({ isActive }) => isActive
                ? { background: 'var(--accent)', color: 'white' }
                : { color: 'var(--text-secondary)' }
              }
              onClick={() => setMobileOpen(false)}
            >
              <Icon size={17} className="flex-shrink-0" />
              {!collapsed && <span className="truncate">{label}</span>}
            </NavLink>
          ))}

          {isAdminLike && (
            <NavLink
              to="/admin"
              className={({ isActive }) => clsx(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-150',
              )}
              style={({ isActive }) => isActive
                ? { background: 'var(--accent)', color: 'white' }
                : { color: 'var(--text-secondary)' }
              }
              onClick={() => setMobileOpen(false)}
            >
              <Shield size={17} className="flex-shrink-0" />
              {!collapsed && <span>Admin</span>}
            </NavLink>
          )}
        </nav>

        {/* User section */}
        <div className="p-2 border-t flex-shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className={clsx(
            'flex items-center gap-2.5 px-2 py-2 rounded-lg',
          )}>
            <div className="flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white"
              style={{ background: 'linear-gradient(135deg, var(--accent), #9b59f5)' }}>
              {initials}
            </div>
            {!collapsed && (
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                  {user?.full_name || user?.username}
                </p>
                <p className="text-xs truncate capitalize" style={{ color: 'var(--text-muted)' }}>
                  {user?.role}
                </p>
              </div>
            )}
            {!collapsed && (
              <div className="flex items-center gap-1">
                <Link
                  to="/notifications"
                  className="relative p-1.5 rounded-md transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                  title="Notifications"
                >
                  <Bell size={14} />
                  {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full text-white flex items-center justify-center text-[8px] font-bold"
                      style={{ background: '#f87171' }}>
                      {unreadCount > 9 ? '9+' : unreadCount}
                    </span>
                  )}
                </Link>
                <button
                  onClick={toggleTheme}
                  className="p-1.5 rounded-md transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                  title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                >
                  {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
                </button>
                <button
                  onClick={handleLogout}
                  className="p-1.5 rounded-md transition-colors hover:bg-red-500/10 hover:text-red-400"
                  style={{ color: 'var(--text-muted)' }}
                  title="Logout"
                >
                  <LogOut size={14} />
                </button>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Mobile top bar */}
        <div className="lg:hidden flex items-center h-14 px-4 border-b flex-shrink-0"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
          <button onClick={() => setMobileOpen(true)} style={{ color: 'var(--text-secondary)' }}>
            <Menu size={20} />
          </button>
          <span className="ml-3 font-bold flex-1" style={{ fontFamily: 'Syne, sans-serif' }}>DocuAI</span>
          <button
            onClick={toggleTheme}
            className="p-1.5 rounded-md transition-colors"
            style={{ color: 'var(--text-muted)' }}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        </div>

        <main className="flex-1 overflow-auto">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
