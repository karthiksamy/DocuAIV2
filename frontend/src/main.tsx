import React, { useEffect } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from 'react-query'
import { BrowserRouter } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import App from './App'
import './index.css'
import { useThemeStore } from './store/themeStore'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
})

function ThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = useThemeStore((s) => s.theme)

  useEffect(() => {
    const html = document.documentElement
    if (theme === 'light') {
      html.classList.add('light')
    } else {
      html.classList.remove('light')
    }
  }, [theme])

  const toastStyle =
    theme === 'light'
      ? {
          background: '#ffffff',
          color: '#1a1d2e',
          border: '1px solid #d0d3e8',
          borderRadius: '10px',
          fontFamily: 'DM Sans, sans-serif',
          fontSize: '14px',
        }
      : {
          background: '#1a1d2e',
          color: '#e8e9f0',
          border: '1px solid #2a2d3e',
          borderRadius: '10px',
          fontFamily: 'DM Sans, sans-serif',
          fontSize: '14px',
        }

  return (
    <>
      {children}
      <Toaster position="top-right" toastOptions={{ style: toastStyle }} />
    </>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>
)
