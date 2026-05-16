import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { AppSettings, PublicSettings } from '../types'

const DEFAULTS: AppSettings = {
  app_name: 'DocuAI',
  tagline: 'Your documents, intelligently understood.',
  logo_url: null,
  favicon_url: null,
  primary_color: '#7C6AF5',
  support_email: null,
  password_expiry_days: 90,
  default_model: 'llama3.2',
  embedding_model: 'nomic-embed-text',
  chunk_size: 1000,
  chunk_overlap: 200,
  embed_dim: 768,
  chunking_strategy: 'recursive',
  ocr_engine: 'easyocr',
  llm_correction_enabled: false,
  chat_backend: 'ollama' as const,
  embedding_backend: 'ollama' as const,
  correction_backend: 'ollama' as const,
  vllm_host: null,
  vllm_chat_model: null,
  vllm_embedding_model: null,
  anythingllm_host: null,
  anythingllm_api_key: null,
  anythingllm_chat_model: null,
  anythingllm_embedding_model: null,
  localai_host: null,
  localai_api_key: null,
  localai_chat_model: null,
  localai_embedding_model: null,
  lmstudio_host: null,
  lmstudio_api_key: null,
  lmstudio_chat_model: null,
  lmstudio_embedding_model: null,
  llamacpp_host: null,
  llamacpp_chat_model: null,
  llamacpp_embedding_model: null,
  text_correction_enabled: false,
  text_correction_backend: 'ollama',
  text_correction_model: null,
  text_correction_host: null,
  text_correction_api_key: null,
  letter_assist_for_user: true,
  letter_assist_for_viewer: true,
  doc_gen_for_user: true,
  doc_gen_for_viewer: true,
}

interface SettingsState {
  settings: AppSettings
  loaded: boolean
  setPublicSettings: (s: PublicSettings) => void
  setSettings: (s: AppSettings) => void
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      settings: DEFAULTS,
      loaded: false,
      // Merges only branding fields — called before login
      setPublicSettings: (s: PublicSettings) =>
        set(state => ({
          settings: { ...state.settings, ...s },
        })),
      // Replaces all settings — called after login
      setSettings: (s: AppSettings) => set({ settings: s, loaded: true }),
    }),
    {
      name: 'docuai-app-settings',
      partialize: (state) => ({ settings: state.settings }),
    }
  )
)
