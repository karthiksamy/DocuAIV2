export interface User {
  id: number
  email: string
  username: string
  full_name: string | null
  role: 'admin' | 'division_admin' | 'user' | 'viewer'
  division_id: number | null
  is_active: boolean
  created_at: string
  last_login?: string
}

export interface Division {
  id: number
  name: string
  description: string | null
  color: string
  icon: string | null
  is_active: boolean
  created_at: string
}

export interface DocumentCategory {
  id: number
  division_id: number
  name: string
  description: string | null
  color: string
  is_active: boolean
  created_at: string
}

export interface DocumentSubCategory {
  id: number
  category_id: number
  name: string
  description: string | null
  color: string
  is_active: boolean
  created_at: string
}

export interface Document {
  id: number
  filename: string
  original_filename: string
  file_size: number | null
  page_count: number | null
  doc_type: 'policy' | 'lease' | 'contract' | 'invoice' | 'other' | null
  division_id: number | null
  category_id: number | null
  subcategory_id: number | null
  title: string | null
  description: string | null
  tags: string[]
  is_indexed: boolean
  is_public: boolean
  index_status: string | null
  unclear_pages?: string | null
  created_at: string
}

export interface ChatSession {
  id: number
  title: string | null
  document_id: number | null
  model_used: string | null
  is_archived: boolean
  created_at: string
  updated_at: string | null
  message_count?: number
}

export interface ChatMessage {
  id: number
  session_id: number
  role: 'user' | 'assistant' | 'system'
  content: string
  sources: Source[]
  created_at: string
}

export interface Source {
  content: string
  document_id: number
  filename: string
  score: number
}

export interface DocumentStats {
  total: number
  indexed: number
  pending: number
  total_size_mb: number
}

export interface AdminStats {
  users: number
  documents: number
  indexed_documents: number
  chat_sessions: number
  chat_messages: number
  total_storage_mb: number
}

export interface TokenResponse {
  access_token: string
  refresh_token: string
  token_type: string
  must_change_password: boolean
  needs_model_setup: boolean
}

export interface PublicSettings {
  app_name: string
  tagline: string | null
  logo_url: string | null
  favicon_url: string | null
  primary_color: string
  support_email: string | null
}

export interface AppSettings extends PublicSettings {
  password_expiry_days: number
  default_model: string
  embedding_model: string
  chunk_size: number
  chunk_overlap: number
  embed_dim: number
  chunking_strategy: string
  ocr_engine: string
  llm_correction_enabled: boolean
  // vLLM backend selection
  chat_backend: 'ollama' | 'vllm' | 'anythingllm' | 'localai' | 'lmstudio' | 'llamacpp'
  embedding_backend: 'ollama' | 'vllm' | 'anythingllm' | 'localai' | 'lmstudio' | 'llamacpp'
  correction_backend: 'ollama' | 'vllm' | 'anythingllm' | 'localai' | 'lmstudio' | 'llamacpp'
  vllm_host: string | null
  vllm_chat_model: string | null
  vllm_embedding_model: string | null
  anythingllm_host: string | null
  anythingllm_api_key: string | null
  anythingllm_chat_model: string | null
  anythingllm_embedding_model: string | null
  localai_host: string | null
  localai_api_key: string | null
  localai_chat_model: string | null
  localai_embedding_model: string | null
  lmstudio_host: string | null
  lmstudio_api_key: string | null
  lmstudio_chat_model: string | null
  lmstudio_embedding_model: string | null
  llamacpp_host: string | null
  llamacpp_chat_model: string | null
  llamacpp_embedding_model: string | null
  // Text Corrector dedicated backend
  text_correction_enabled: boolean
  text_correction_backend: string
  text_correction_model: string | null
  text_correction_host: string | null
  text_correction_api_key: string | null
  // Feature access per role
  letter_assist_for_user: boolean
  letter_assist_for_viewer: boolean
  doc_gen_for_user: boolean
  doc_gen_for_viewer: boolean
}

export interface TextCorrectionJob {
  id: number
  original_filename: string
  file_type: string | null
  file_size: number | null
  page_count: number | null
  status: 'pending' | 'extracting' | 'correcting' | 'exporting' | 'completed' | 'error'
  error_message: string | null
  llm_correction_applied: boolean
  has_pdf: boolean
  has_docx: boolean
  has_txt: boolean
  created_at: string
  updated_at: string | null
}

export interface ModelDefaults {
  chunk_size: number
  chunk_overlap: number
  chunking_strategy: string
}

export interface HubModel {
  hub: string
  name: string
  display_name: string
  description: string
  size_gb: number
  category: string
  tags: string[]
  recommended_for: string[]
  context_length: number | null
  parameter_size?: string
  quantization?: string
  family?: string
  hf_repo?: string
  installed: boolean
  downloads?: number
}

export type ChunkingStrategy = 'fixed' | 'recursive' | 'sentence'
