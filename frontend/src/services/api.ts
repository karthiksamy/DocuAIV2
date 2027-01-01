import axios from 'axios'
import { sha512 } from 'js-sha512'
import { useAuthStore } from '../store/authStore'

const BASE_URL = import.meta.env.VITE_API_URL || ''

export const api = axios.create({
  baseURL: `${BASE_URL}`,
  headers: { 'Content-Type': 'application/json' },
})

// Attach token
api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().accessToken
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// Handle 401
api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      useAuthStore.getState().logout()
      window.location.href = '/login'
    }
    return Promise.reject(err)
  }
)

function hashPassword(message: string): string {
  return sha512(message)
}

// Auth
export const authApi = {
  login: async (username: string, password: string) => {
    const form = new FormData()
    form.append('username', username)
    form.append('password', hashPassword(password))
    return api.post('/auth/login', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  },
  me: () => api.get('/auth/me'),
  logout: () => api.post('/auth/logout'),
  extendSession: () => api.post('/auth/extend-session'),
}

// Documents
export const documentsApi = {
  list: (params?: { doc_type?: string; division_id?: number; category_id?: number; subcategory_id?: number; search?: string; skip?: number; limit?: number }) =>
    api.get('/documents/', { params }),
  get: (id: number) => api.get(`/documents/${id}`),
  stats: () => api.get('/documents/stats'),
  upload: (formData: FormData) =>
    api.post('/documents/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),
  delete: (id: number) => api.delete(`/documents/${id}`),
  reindex: (id: number) => api.post(`/documents/${id}/reindex`),
  chunks: (id: number, page = 1, limit = 20) =>
    api.get(`/documents/${id}/chunks`, { params: { page, limit } }),
  updateChunk: (docId: number, chunkId: string, content: string) =>
    api.put(`/documents/${docId}/chunks/${chunkId}`, { content }),
  // Versioning
  versions: (id: number) => api.get(`/documents/${id}/versions`),
  createVersionSnapshot: (id: number) => api.post(`/documents/${id}/versions`),
  // Expiry
  setExpiry: (id: number, expires_at: string | null) =>
    api.patch(`/documents/${id}/expiry`, { expires_at }),
  listExpired: () => api.get('/documents/expired'),
  // Per-document access control
  listAccess: (id: number) => api.get(`/documents/${id}/access`),
  grantAccess: (id: number, user_id: number, can_read = true, can_chat = true) =>
    api.post(`/documents/${id}/access`, { user_id, can_read, can_chat }),
  revokeAccess: (id: number, user_id: number) =>
    api.delete(`/documents/${id}/access/${user_id}`),
}

// Divisions & Categories
export const divisionsApi = {
  list: () => api.get('/divisions/'),
  categories: (divisionId: number) => api.get(`/divisions/${divisionId}/categories`),
  allCategories: () => api.get('/divisions/categories/all'),
  subcategories: (categoryId: number) => api.get(`/divisions/categories/${categoryId}/subcategories`),
}

export const adminDivisionsApi = {
  listDivisions: () => api.get('/admin/divisions'),
  createDivision: (data: { name: string; description?: string; color?: string; icon?: string }) =>
    api.post('/admin/divisions', data),
  updateDivision: (id: number, data: any) => api.patch(`/admin/divisions/${id}`, data),
  deleteDivision: (id: number) => api.delete(`/admin/divisions/${id}`),
  listCategories: (divisionId: number) => api.get(`/admin/divisions/${divisionId}/categories`),
  createCategory: (divisionId: number, data: { name: string; description?: string; color?: string }) =>
    api.post(`/admin/divisions/${divisionId}/categories`, data),
  updateCategory: (id: number, data: any) => api.patch(`/admin/categories/${id}`, data),
  deleteCategory: (id: number) => api.delete(`/admin/categories/${id}`),
  listSubCategories: (categoryId: number) => api.get(`/admin/categories/${categoryId}/subcategories`),
  createSubCategory: (categoryId: number, data: { name: string; description?: string; color?: string }) =>
    api.post(`/admin/categories/${categoryId}/subcategories`, data),
  updateSubCategory: (id: number, data: any) => api.patch(`/admin/subcategories/${id}`, data),
  deleteSubCategory: (id: number) => api.delete(`/admin/subcategories/${id}`),
}

// Chat
export const chatApi = {
  models: () => api.get('/chat/models'),
  sessions: () => api.get('/chat/sessions'),
  archivedSessions: () => api.get('/chat/sessions/archived'),
  createSession: (data?: { document_id?: number; title?: string; model?: string }) =>
    api.post('/chat/sessions', null, { params: data }),
  deleteSession: (id: number) => api.delete(`/chat/sessions/${id}`),
  archiveSession: (id: number) => api.patch(`/chat/sessions/${id}/archive`),
  unarchiveSession: (id: number) => api.patch(`/chat/sessions/${id}/unarchive`),
  messages: (sessionId: number) => api.get(`/chat/sessions/${sessionId}/messages`),
  exportSession: (sessionId: number, fmt: 'txt' | 'md' | 'docx') =>
    api.get(`/chat/sessions/${sessionId}/export`, { params: { fmt }, responseType: 'blob' }),
  submitFeedback: (data: { session_id: number; question: string; answer: string; is_like: boolean; remarks?: string }) =>
    api.post('/chat/feedback', data),
  searchHistory: (q: string) => api.get('/chat/search', { params: { q } }),
  knowledgeGaps: (resolved = false) => api.get('/chat/knowledge-gaps', { params: { resolved } }),
  resolveGap: (gapId: number, note?: string) =>
    api.patch(`/chat/knowledge-gaps/${gapId}/resolve`, null, { params: note ? { note } : {} }),
}


// LetterAssist
export const letterAssistApi = {
  sessions: () => api.get('/letter-assist/sessions'),
  createSession: (title?: string) => api.post('/letter-assist/sessions', null, { params: title ? { title } : {} }),
  deleteSession: (id: number) => api.delete(`/letter-assist/sessions/${id}`),
  messages: (sessionId: number) => api.get(`/letter-assist/sessions/${sessionId}/messages`),
  extractText: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return api.post('/letter-assist/extract-text', form, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
  smartReply: (document_text: string) =>
    api.post('/letter-assist/smart-reply', { document_text }),
  extractInfo: (document_text: string) =>
    api.post('/letter-assist/extract-info', { document_text }),
  analyzeTone: (document_text: string) =>
    api.post('/letter-assist/analyze-tone', { document_text }),
  // Letter templates (admin write, all read)
  listTemplates: () => api.get('/letter-assist/templates'),
  createTemplate: (data: { name: string; category: string; description?: string; body: string; org_header?: string }) =>
    api.post('/letter-assist/templates', data),
  updateTemplate: (id: number, data: { name?: string; category?: string; description?: string; body?: string; is_active?: boolean; org_header?: string }) =>
    api.put(`/letter-assist/templates/${id}`, data),
  deleteTemplate: (id: number) => api.delete(`/letter-assist/templates/${id}`),
  // Logo upload / delete (admin only)
  uploadLogo: (templateId: number, position: 'left' | 'center' | 'right', file: File) => {
    const form = new FormData()
    form.append('file', file)
    return api.post(`/letter-assist/templates/${templateId}/logo/${position}`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  },
  deleteLogo: (templateId: number, position: 'left' | 'center' | 'right') =>
    api.delete(`/letter-assist/templates/${templateId}/logo/${position}`),
  logoUrl: (templateId: number, position: 'left' | 'center' | 'right') =>
    `${import.meta.env.VITE_API_URL || ''}/letter-assist/templates/${templateId}/logo/${position}`,
  // Letterhead DOCX export
  exportLetterDocx: (content: string, templateId?: number, title?: string, sessionId?: number) =>
    api.post('/letter-assist/export-docx', { content, template_id: templateId, session_id: sessionId, title }, { responseType: 'blob' }),
  // Template variable wizard
  templateVariables: (templateId: number) =>
    api.get(`/letter-assist/templates/${templateId}/variables`),
  // Mail merge / bulk generation
  mailMerge: (data: { template_id: number; rows: { variables: Record<string, string> }[]; model?: string }) =>
    api.post('/letter-assist/mail-merge', data),
}

export const streamLetter = (
  payload: { session_id?: number; message: string; draft_text?: string; attachment_name?: string; template_id?: number; model?: string },
  onToken: (token: string) => void,
  onDone: (data: { session_id?: number; response_time_ms: number }) => void,
  onError: (err: string) => void,
  onStatus?: (message: string) => void
): AbortController => {
  const token = useAuthStore.getState().accessToken
  const baseUrl = import.meta.env.VITE_API_URL || ''
  const abortController = new AbortController()

  ;(async () => {
    let response: Response
    try {
      response = await fetch(`${baseUrl}/letter-assist/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: abortController.signal,
      })
    } catch (err: any) {
      if (err.name === 'AbortError' || abortController.signal.aborted) return
      onError('Connection failed — is the server running?')
      return
    }

    if (!response.ok) {
      try {
        const body = await response.json()
        onError(body?.detail || `Request failed (${response.status})`)
      } catch {
        onError(`Request failed (${response.status} ${response.statusText})`)
      }
      return
    }

    if (!response.body) {
      onError('Server returned an empty response')
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let sessionId: number | undefined
    let responseTimeMs = 0
    let buffer = ''
    let doneFired = false

    const processLine = (line: string) => {
      if (!line.startsWith('data: ')) return
      try {
        const data = JSON.parse(line.slice(6))
        if (data.type === 'session_id') {
          sessionId = data.session_id
        } else if (data.type === 'token') {
          onToken(data.content)
        } else if (data.type === 'done') {
          responseTimeMs = data.response_time_ms || 0
          doneFired = true
          onDone({ session_id: sessionId, response_time_ms: responseTimeMs })
        } else if (data.type === 'status') {
          onStatus?.(data.message)
        } else if (data.type === 'error') {
          onError(data.content)
        }
      } catch { /* ignore parse errors on incomplete chunks */ }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) processLine(line.trim())
      }
      if (buffer.trim()) processLine(buffer.trim())
      if (!doneFired) onDone({ session_id: sessionId, response_time_ms: responseTimeMs })
    } catch (err: any) {
      if (err.name !== 'AbortError' && !abortController.signal.aborted && !doneFired) {
        onError('Stream interrupted — the server may have closed the connection')
      }
    }
  })().catch(err => {
    if (err.name !== 'AbortError' && !abortController.signal.aborted) {
      onError('Unexpected error: ' + String(err))
    }
  })

  return abortController
}

export const streamRephrase = (
  payload: { text: string; instruction: string; model?: string },
  onToken: (token: string) => void,
  onDone: (data: { response_time_ms: number }) => void,
  onError: (err: string) => void
): AbortController => {
  const token = useAuthStore.getState().accessToken
  const baseUrl = import.meta.env.VITE_API_URL || ''
  const abortController = new AbortController()

  ;(async () => {
    let response: Response
    try {
      response = await fetch(`${baseUrl}/letter-assist/rephrase/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: abortController.signal,
      })
    } catch (err: any) {
      if (err.name === 'AbortError' || abortController.signal.aborted) return
      onError('Connection failed — is the server running?')
      return
    }

    if (!response.ok) {
      try {
        const body = await response.json()
        onError(body?.detail || `Request failed (${response.status})`)
      } catch {
        onError(`Request failed (${response.status} ${response.statusText})`)
      }
      return
    }

    if (!response.body) { onError('Server returned an empty response'); return }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let responseTimeMs = 0
    let buffer = ''
    let doneFired = false

    const processLine = (line: string) => {
      if (!line.startsWith('data: ')) return
      try {
        const data = JSON.parse(line.slice(6))
        if (data.type === 'token') {
          onToken(data.content)
        } else if (data.type === 'done') {
          responseTimeMs = data.response_time_ms || 0
          doneFired = true
          onDone({ response_time_ms: responseTimeMs })
        } else if (data.type === 'error') {
          onError(data.content)
        }
      } catch { /* ignore */ }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) processLine(line.trim())
      }
      if (buffer.trim()) processLine(buffer.trim())
      if (!doneFired) onDone({ response_time_ms: responseTimeMs })
    } catch (err: any) {
      if (err.name !== 'AbortError' && !abortController.signal.aborted) {
        onError('Stream interrupted — the server may have closed the connection')
      }
    }
  })().catch(err => {
    if (err.name !== 'AbortError' && !abortController.signal.aborted) {
      onError('Unexpected error: ' + String(err))
    }
  })

  return abortController
}

// Export / Document Generation
export const exportApi = {
  formats: () => api.get('/export/formats'),
  detect: (prompt: string) => api.post('/export/detect', { prompt }),
  generate: (content: string, format: string, title?: string) =>
    api.post('/export/generate', { content, format, title }, { responseType: 'blob' }),
}

// vLLM status
export const vllmApi = {
  status: () => api.get('/models/vllm/status'),
}

// Models
export const modelsApi = {
  installed: () => api.get('/models/installed'),
  installedEmbed: () => api.get('/models/installed/embed'),
  recommended: (category?: string, hub?: string) =>
    api.get('/models/recommended', { params: { ...(category ? { category } : {}), ...(hub ? { hub } : {}) } }),
  hubOllama: (params?: { query?: string; page?: number; limit?: number }) =>
    api.get('/models/hub/ollama', { params }),
  hubHuggingFace: (params?: { query?: string; page?: number; limit?: number }) =>
    api.get('/models/hub/huggingface', { params }),
  getDefaults: (modelName: string) =>
    api.get(`/models/defaults/${encodeURIComponent(modelName)}`),
  delete: (name: string) => api.delete(`/models/delete/${encodeURIComponent(name)}`),
}

// App Settings
export const settingsApi = {
  getPublic: () => api.get('/settings/public'),
  get: () => api.get('/settings'),
  update: (data: {
    app_name?: string
    tagline?: string
    primary_color?: string
    support_email?: string
    password_expiry_days?: number
    default_model?: string
    embedding_model?: string
    chunk_size?: number
    chunk_overlap?: number
    chunking_strategy?: string
    ocr_engine?: string
    llm_context_size?: number
    system_prompt?: string
    llm_correction_enabled?: boolean
    chat_backend?: 'ollama' | 'vllm' | 'anythingllm' | 'localai' | 'lmstudio' | 'llamacpp'
    embedding_backend?: 'ollama' | 'vllm' | 'anythingllm' | 'localai' | 'lmstudio' | 'llamacpp'
    correction_backend?: 'ollama' | 'vllm' | 'anythingllm' | 'localai' | 'lmstudio' | 'llamacpp'
    vllm_host?: string | null
    vllm_chat_model?: string | null
    vllm_embedding_model?: string | null
    anythingllm_host?: string | null
    anythingllm_api_key?: string | null
    anythingllm_chat_model?: string | null
    anythingllm_embedding_model?: string | null
    reranker_model?: string | null
    embed_context_length?: number | null
    reranker_context_length?: number | null
    // Ollama connection
    ollama_host?: string | null
    ollama_embed_host?: string | null
    // Secrets
    hf_token?: string | null
    mistral_api_key?: string | null
    // Upload
    max_upload_size_mb?: number | null
    // Vision / OCR
    vision_ocr_engine?: string | null
    qwen_vl_model?: string | null
    mistral_ocr_model?: string | null
    mistral_vision_model?: string | null
    // OCR microservice URLs
    easyocr_service_url?: string | null
    tesseract_service_url?: string | null
    surya_service_url?: string | null
    doctr_service_url?: string | null
    mineru_service_url?: string | null
    docling_service_url?: string | null
    pandoc_service_url?: string | null
  }) => api.put('/settings', data),
  detectOllama: () => api.post('/settings/detect-ollama'),
  fetchModels: (payload: { url: string; backend: string; api_key?: string }) =>
    api.post('/settings/fetch-models', payload),
  getModelStatus: () => api.get('/settings/model-status'),
  installModel: (payload: { backend: string; model?: string; url?: string; embedding?: boolean }) =>
    api.post('/settings/install-model', payload),
  getInstallJob: (taskId: string) => api.get(`/settings/install-model/${taskId}`),
  uploadLogo: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return api.post('/settings/logo', fd, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
  uploadFavicon: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return api.post('/settings/favicon', fd, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
}

// Text Corrector
export const textCorrectorApi = {
  upload: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return api.post('/text-corrector/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
  list: (skip = 0, limit = 50) => api.get('/text-corrector/', { params: { skip, limit } }),
  get: (id: number) => api.get(`/text-corrector/${id}`),
  download: (id: number, format: 'pdf' | 'docx' | 'txt') =>
    api.get(`/text-corrector/${id}/download`, { params: { format }, responseType: 'blob' }),
  delete: (id: number) => api.delete(`/text-corrector/${id}`),
}

// User self-service
export const userApi = {
  changePassword: (current_password: string, new_password: string) =>
    api.post('/users/me/change-password', {
      current_password: hashPassword(current_password),
      new_password: hashPassword(new_password)
    }),
}

// Admin
export const adminApi = {
  stats: () => api.get('/admin/stats'),
  users: () => api.get('/admin/users'),
  createUser: (data: { email: string; username: string; full_name: string; password: string; role: string }) =>
    api.post('/admin/users', { ...data, password: hashPassword(data.password) }),
  updateUser: (id: number, data: { role?: string; is_active?: boolean; full_name?: string; email?: string; username?: string }) =>
    api.patch(`/admin/users/${id}`, data),
  resetPassword: (id: number, new_password: string) =>
    api.post(`/admin/users/${id}/reset-password`, { new_password: hashPassword(new_password) }),
  forceLogout: (id: number) => api.post(`/admin/users/${id}/force-logout`),
  unblockUser: (id: number) => api.post(`/admin/users/${id}/unblock`),
  deleteUser: (id: number) =>
    api.delete(`/admin/users/${id}`),
}

// DocGen
export const docGenApi = {
  history: () => api.get('/doc-gen/history'),
  deleteHistory: (id: number) => api.delete(`/doc-gen/history/${id}`),
  redownload: (id: number) => api.get(`/doc-gen/history/${id}/download`, { responseType: 'blob' }),
  pinHistory: (id: number) => api.patch(`/doc-gen/history/${id}/pin`),
  generateOutline: (payload: {
    prompt: string; format?: string; model?: string;
    tone?: string; language?: string; document_ids?: number[]
  }) => api.post('/doc-gen/outline', payload),
}

type DocGenPayload = {
  prompt: string
  format?: string
  model?: string
  attachment_text?: string
  attachment_name?: string
  pptx_template?: string
  tone?: string
  language?: string
  length?: string
  document_ids?: number[]
}

export const streamDocGen = (
  payload: DocGenPayload,
  onStart: (data: { format: string; title: string }) => void,
  onToken: (token: string) => void,
  onBuildingFile: (format: string) => void,
  onFileReady: (data: { format: string; filename: string; mime: string; data: string; size: number }) => void,
  onDone: (data: { response_time_ms: number }) => void,
  onError: (err: string) => void
): AbortController => {
  const token = useAuthStore.getState().accessToken
  const baseUrl = import.meta.env.VITE_API_URL || ''
  const abortController = new AbortController()

  ;(async () => {
    let response: Response
    try {
      response = await fetch(`${baseUrl}/doc-gen/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: abortController.signal,
      })
    } catch (err: any) {
      if (err.name === 'AbortError' || abortController.signal.aborted) return
      onError('Connection failed — is the server running?')
      return
    }

    if (!response.ok) {
      try {
        const body = await response.json()
        onError(body?.detail || `Request failed (${response.status})`)
      } catch {
        onError(`Request failed (${response.status} ${response.statusText})`)
      }
      return
    }

    if (!response.body) {
      onError('Server returned an empty response')
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let doneFired = false

    const processLine = (line: string) => {
      if (!line.startsWith('data: ')) return
      try {
        const data = JSON.parse(line.slice(6))
        if (data.type === 'start') {
          onStart({ format: data.format, title: data.title })
        } else if (data.type === 'token') {
          onToken(data.content)
        } else if (data.type === 'building_file') {
          onBuildingFile(data.format)
        } else if (data.type === 'file_ready') {
          onFileReady({ format: data.format, filename: data.filename, mime: data.mime, data: data.data, size: data.size })
        } else if (data.type === 'done') {
          doneFired = true
          onDone({ response_time_ms: data.response_time_ms || 0 })
        } else if (data.type === 'error') {
          onError(data.content)
        }
      } catch { /* ignore parse errors on incomplete chunks */ }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) processLine(line.trim())
      }
      if (buffer.trim()) processLine(buffer.trim())
      if (!doneFired) onDone({ response_time_ms: 0 })
    } catch (err: any) {
      if (err.name !== 'AbortError' && !abortController.signal.aborted && !doneFired) {
        onError('Stream interrupted — the server may have closed the connection')
      }
    }
  })().catch(err => {
    if (err.name !== 'AbortError' && !abortController.signal.aborted) {
      onError('Unexpected error: ' + String(err))
    }
  })

  return abortController
}

export const streamRegenerateSection = (
  payload: {
    section_title: string
    section_content: string
    full_prompt: string
    format: string
    model?: string
    instruction?: string
    tone?: string
    language?: string
  },
  onToken: (token: string) => void,
  onDone: () => void,
  onError: (err: string) => void
): AbortController => {
  const token = useAuthStore.getState().accessToken
  const baseUrl = import.meta.env.VITE_API_URL || ''
  const abortController = new AbortController()

  ;(async () => {
    let response: Response
    try {
      response = await fetch(`${baseUrl}/doc-gen/regenerate-section/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: abortController.signal,
      })
    } catch (err: any) {
      if (err.name === 'AbortError' || abortController.signal.aborted) return
      onError('Connection failed')
      return
    }
    if (!response.ok || !response.body) { onError(`Request failed (${response.status})`); return }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let doneFired = false
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          try {
            const data = JSON.parse(line.slice(6))
            if (data.type === 'token') onToken(data.content)
            else if (data.type === 'done') { doneFired = true; onDone() }
            else if (data.type === 'error') onError(data.content)
          } catch { /* ignore */ }
        }
      }
      if (!doneFired) onDone()
    } catch (err: any) {
      if (err.name !== 'AbortError' && !abortController.signal.aborted && !doneFired) onError('Stream interrupted')
    }
  })()

  return abortController
}

export const webSourcesApi = {
  list: () => api.get('/web-sources'),
  stats: () => api.get('/web-sources/stats'),
  get: (id: number) => api.get(`/web-sources/${id}`),
  pages: (id: number) => api.get(`/web-sources/${id}/pages`),
  add: (data: any) => api.post('/web-sources/', data),
  recrawl: (id: number) => api.post(`/web-sources/${id}/recrawl`),
  delete: (id: number) => api.delete(`/web-sources/${id}`),
  setRecrawlInterval: (id: number, hours: number | null) =>
    api.patch(`/web-sources/${id}`, { recrawl_interval_hours: hours }),
}

// Semantic Search
export const searchApi = {
  search: (params: { query: string; doc_type?: string; division_id?: number; limit?: number }) =>
    api.post('/search', params),
  docTypes: () => api.get('/search/doc-types'),
}

// Analytics (admin only)
export const analyticsApi = {
  summary: () => api.get('/analytics/summary'),
  documentsOverTime: (days = 30) => api.get('/analytics/documents-over-time', { params: { days } }),
  chatsOverTime: (days = 30) => api.get('/analytics/chats-over-time', { params: { days } }),
  topDocuments: (limit = 10) => api.get('/analytics/top-documents', { params: { limit } }),
  topUsers: (limit = 10) => api.get('/analytics/top-users', { params: { limit } }),
  knowledgeGaps: (limit = 20) => api.get('/analytics/knowledge-gaps', { params: { limit } }),
  storage: () => api.get('/analytics/storage'),
  docTypes: () => api.get('/analytics/doc-types'),
}

// Audit Log (admin only)
export const auditApi = {
  list: (params?: { page?: number; page_size?: number; action?: string; username?: string }) =>
    api.get('/audit', { params }),
  actions: () => api.get('/audit/actions'),
  clear: (older_than_days = 90) =>
    api.delete('/audit/clear', { params: { older_than_days } }),
}

// Knowledge Base
export const kbApi = {
  list: (params?: { search?: string; page?: number; page_size?: number; division_id?: number; tag?: string }) =>
    api.get('/kb', { params }),
  get: (id: number) => api.get(`/kb/${id}`),
  create: (data: { question: string; answer: string; tags?: string[]; division_id?: number }) =>
    api.post('/kb', data),
  update: (id: number, data: any) => api.put(`/kb/${id}`, data),
  delete: (id: number) => api.delete(`/kb/${id}`),
  promote: (data: { session_id: number; question: string; answer: string; tags?: string[]; division_id?: number }) =>
    api.post('/kb/promote', data),
  tags: () => api.get('/kb/tags/all'),
}

// Notifications
export const notificationsApi = {
  list: (params?: { unread_only?: boolean; page?: number }) =>
    api.get('/notifications', { params }),
  markRead: (id: number) => api.post(`/notifications/${id}/read`),
  markAllRead: () => api.post('/notifications/read-all'),
  delete: (id: number) => api.delete(`/notifications/${id}`),
  push: (data: { user_ids?: number[]; type?: string; title: string; message: string; link?: string }) =>
    api.post('/notifications/push', data),
  clearOld: (days = 30) => api.delete('/notifications/clear-old', { params: { older_than_days: days } }),
}

// Document compare (streaming)
export const compareApi = {
  compare: (data: { document_id_a: number; document_id_b: number; aspects?: string[]; model?: string }) =>
    api.post('/compare', data, { responseType: 'stream' }),
}

// Document health score
export const documentHealthApi = {
  get: (docId: number, refresh = false) =>
    api.get(`/documents/${docId}/health`, { params: { refresh } }),
}

// Excel / CSV Data Analysis
export const dataAnalysisApi = {
  upload: (formData: FormData) =>
    api.post('/data-analysis/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),
  list: (params?: { division_id?: number; skip?: number; limit?: number }) =>
    api.get('/data-analysis/', { params }),
  get: (id: number) => api.get(`/data-analysis/${id}`),
  sheetData: (id: number, sheetName: string, page = 1, pageSize = 50) =>
    api.get(`/data-analysis/${id}/sheets/${encodeURIComponent(sheetName)}/data`, {
      params: { page, page_size: pageSize },
    }),
  sheetStats: (id: number, sheetName: string) =>
    api.get(`/data-analysis/${id}/sheets/${encodeURIComponent(sheetName)}/stats`),
  compare: (data: { dataset_ids: number[]; sheet_name?: string; columns?: string[] }) =>
    api.post('/data-analysis/compare', data),
  delete: (id: number) => api.delete(`/data-analysis/${id}`),
  query: (id: number, data: { sheet_name: string; sql?: string; question?: string; model?: string; row_limit?: number }) =>
    api.post(`/data-analysis/${id}/query`, data),
  execute: (id: number, data: { sheet_name: string; instruction?: string; code?: string; model?: string }) =>
    api.post(`/data-analysis/${id}/execute`, data),
  // PDF report
  reportUrl: (id: number, sheetName?: string, aiAnalysis?: string): string => {
    const base = import.meta.env.VITE_API_URL || ''
    const params = new URLSearchParams()
    if (sheetName)   params.set('sheet_name', sheetName)
    if (aiAnalysis)  params.set('ai_analysis', aiAnalysis)
    const token = (window as any).__authToken__ || ''
    if (token) params.set('token', token)
    return `${base}/data-analysis/${id}/report?${params.toString()}`
  },
  report: (id: number, sheetName?: string, aiAnalysis?: string) =>
    api.get(`/data-analysis/${id}/report`, {
      params: { sheet_name: sheetName, ai_analysis: aiAnalysis },
      responseType: 'blob',
    }),
  // Cross-division aggregation
  aggregate: (data: {
    datasets: { dataset_id: number; sheet_name: string; label?: string }[]
    sql?: string; question?: string; model?: string; row_limit?: number
  }) => api.post('/data-analysis/aggregate/query', data),
  // Validation rules
  listRules: (id: number, sheetName: string) =>
    api.get(`/data-analysis/${id}/sheets/${encodeURIComponent(sheetName)}/rules`),
  createRule: (id: number, sheetName: string, data: { column_name: string; rule_type: string; params: Record<string, any> }) =>
    api.post(`/data-analysis/${id}/sheets/${encodeURIComponent(sheetName)}/rules`, data),
  deleteRule: (ruleId: number) =>
    api.delete(`/data-analysis/rules/${ruleId}`),
  validate: (id: number, sheetName: string) =>
    api.post(`/data-analysis/${id}/sheets/${encodeURIComponent(sheetName)}/validate`),
}

export const streamDataAnalysis = (
  datasetId: number,
  payload: { sheet_name: string; question?: string; context?: string; model?: string },
  onToken: (token: string) => void,
  onDone: () => void,
  onError: (err: string) => void
): AbortController => {
  const token = useAuthStore.getState().accessToken
  const baseUrl = import.meta.env.VITE_API_URL || ''
  const ctrl = new AbortController()

  ;(async () => {
    let response: Response
    try {
      response = await fetch(`${baseUrl}/data-analysis/${datasetId}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      })
    } catch (err: any) {
      if (err.name !== 'AbortError' && !ctrl.signal.aborted) onError('Connection failed')
      return
    }
    if (!response.ok || !response.body) { onError(`Request failed (${response.status})`); return }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let doneFired = false

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          try {
            const d = JSON.parse(line.slice(6))
            if (d.type === 'token') onToken(d.content)
            else if (d.type === 'done') { doneFired = true; onDone() }
            else if (d.type === 'error') onError(d.content)
          } catch { /* ignore */ }
        }
      }
      if (!doneFired) onDone()
    } catch (err: any) {
      if (err.name !== 'AbortError' && !ctrl.signal.aborted && !doneFired)
        onError('Stream interrupted')
    }
  })()

  return ctrl
}


// Streaming chat
export const streamChat = (
  payload: { session_id?: number; document_id?: number; document_ids?: number[]; division_id?: number; category_id?: number; subcategory_id?: number; message: string; model?: string; image?: string },
  onToken: (token: string) => void,
  onDone: (data: { sources: any[]; session_id?: number; response_time_ms: number; export_format?: string }) => void,
  onError: (err: string) => void,
  onFileReady?: (data: { format: string; filename: string; mime: string; data: string; size: number }) => void,
  onGeneratingDocument?: (data: { format: string; title: string }) => void,
  onStatus?: (text: string) => void,
): AbortController => {
  const token = useAuthStore.getState().accessToken
  const baseUrl = import.meta.env.VITE_API_URL || ''
  const abortController = new AbortController();

  // Start streaming asynchronously so the AbortController is returned immediately,
  // allowing the caller to wire it up before any data arrives.
  (async () => {
    let response: Response
    try {
      response = await fetch(`${baseUrl}/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: abortController.signal,
      })
    } catch (err: any) {
      if (err.name === 'AbortError' || abortController.signal.aborted) return
      onError('Connection failed — is the server running?')
      return
    }

    if (!response.ok) {
      try {
        const body = await response.json()
        onError(body?.detail || `Request failed (${response.status})`)
      } catch {
        onError(`Request failed (${response.status} ${response.statusText})`)
      }
      return
    }

    if (!response.body) {
      onError('Server returned an empty response')
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let sessionId: number | undefined
    let sources: any[] = []
    let responseTimeMs = 0
    let buffer = ''
    let doneFired = false

    const processLine = (line: string) => {
      if (!line.startsWith('data: ')) return
      try {
        const data = JSON.parse(line.slice(6))
        if (data.type === 'session_id') {
          sessionId = data.session_id
        } else if (data.type === 'token') {
          onToken(data.content)
        } else if (data.type === 'status') {
          onStatus?.(data.content)
        } else if (data.type === 'generating_document') {
          onGeneratingDocument?.({ format: data.format, title: data.title })
        } else if (data.type === 'building_file') {
          // no-op — backend will follow up with file_ready
        } else if (data.type === 'file_ready') {
          onFileReady?.({ format: data.format, filename: data.filename, mime: data.mime, data: data.data, size: data.size })
        } else if (data.type === 'done') {
          sources = data.sources || []
          responseTimeMs = data.response_time_ms || 0
          doneFired = true
          onDone({ sources, session_id: sessionId, response_time_ms: responseTimeMs, export_format: data.export_format })
        } else if (data.type === 'error') {
          onError(data.content)
        }
      } catch {
        // ignore parse errors on incomplete chunks
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) processLine(line)
      }

      if (buffer) processLine(buffer)

      if (!doneFired) onDone({ sources, session_id: sessionId, response_time_ms: responseTimeMs })
    } catch (err: any) {
      if (err.name !== 'AbortError' && !abortController.signal.aborted && !doneFired) {
        onError('Stream interrupted — the server may have closed the connection')
      }
    }
  })().catch(err => {
    if (err.name !== 'AbortError' && !abortController.signal.aborted) {
      onError('Unexpected error: ' + String(err))
    }
  })

  return abortController
}
