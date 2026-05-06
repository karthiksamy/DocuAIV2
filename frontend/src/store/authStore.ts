import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { User } from '../types'

interface AuthState {
  user: User | null
  accessToken: string | null
  refreshToken: string | null
  isAuthenticated: boolean
  tokenExpiresAt: number | null        // Unix timestamp (ms)
  sessionExtensionsUsed: number        // 0-4, max 4 extensions allowed
  setAuth: (user: User, accessToken: string, refreshToken: string) => void
  logout: () => void
  setUser: (user: User) => void
  setAccessToken: (token: string) => void
  incrementExtension: () => void
  resetExtensions: () => void
}

function parseTokenExpiry(token: string | null): number | null {
  if (!token) return null
  try {
    const payload = JSON.parse(atob(token.split('.')[1]))
    return payload.exp ? payload.exp * 1000 : null
  } catch {
    return null
  }
}

function getExtCount(token: string | null): number {
  if (!token) return 0
  try {
    const payload = JSON.parse(atob(token.split('.')[1]))
    return payload.ext ?? 0
  } catch {
    return 0
  }
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      refreshToken: null,
      isAuthenticated: false,
      tokenExpiresAt: null,
      sessionExtensionsUsed: 0,

      setAuth: (user, accessToken, refreshToken) =>
        set({
          user,
          accessToken,
          refreshToken,
          isAuthenticated: true,
          tokenExpiresAt: parseTokenExpiry(accessToken),
          sessionExtensionsUsed: getExtCount(accessToken),
        }),

      logout: () =>
        set({
          user: null,
          accessToken: null,
          refreshToken: null,
          isAuthenticated: false,
          tokenExpiresAt: null,
          sessionExtensionsUsed: 0,
        }),

      setUser: (user) => set({ user }),

      setAccessToken: (token) =>
        set({
          accessToken: token,
          tokenExpiresAt: parseTokenExpiry(token),
          sessionExtensionsUsed: getExtCount(token),
        }),

      incrementExtension: () =>
        set((s) => ({ sessionExtensionsUsed: s.sessionExtensionsUsed + 1 })),

      resetExtensions: () => set({ sessionExtensionsUsed: 0 }),
    }),
    {
      name: 'docuai-auth',
      partialize: (state) => ({
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        user: state.user,
        isAuthenticated: state.isAuthenticated,
        tokenExpiresAt: state.tokenExpiresAt,
        sessionExtensionsUsed: state.sessionExtensionsUsed,
      }),
    }
  )
)
