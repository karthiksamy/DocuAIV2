import { useState, useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from 'react-query'
import {
  Bot, Download, Trash2, CheckCircle2, Loader2, Search,
  Zap, Scale, Brain, Layers, Star, RefreshCw,
  ChevronDown, ChevronUp, Info, X, AlertTriangle,
  HardDrive, Package, Database, Code2, Eye, Cpu, AlertCircle, CheckCircle,
  Server, Cpu as CpuIcon,
} from 'lucide-react'
import { api, settingsApi, vllmApi } from '../services/api'
import { useAuthStore } from '../store/authStore'
import Pagination from '../components/Pagination'
import { useSettingsStore } from '../store/settingsStore'
import toast from 'react-hot-toast'
import clsx from 'clsx'

// ─── Types ────────────────────────────────────────────────────────────────────
interface ModelDefaults {
  chunk_size: number
  chunk_overlap: number
  context_length: number | null
  max_chunk_size: number | null
  llm_context_size?: number | null
}

/** Query for the recommended settings of a model; shared by the form and the pickers. */
const modelDefaultsQuery = (model: string, backend: string, role: 'chat' | 'embedding') => ({
  queryKey: ['model-defaults', role, backend, model],
  queryFn: () => api.get(`/models/defaults/${encodeURIComponent(model)}?role=${role}&backend=${backend}`)
    .then(r => r.data as ModelDefaults),
  staleTime: 60000,
  retry: false as const,
})

const MODELS_PER_PAGE = 10

interface ModelMeta {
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
  modified_at?: string
  hub?: string
  hf_repo?: string
  installed: boolean
  live?: boolean             // from ollama.com, not the built-in list
  size_estimated?: boolean
}

interface PullState {
  [key: string]: {
    pulling: boolean
    percent: number
    status: string
    error?: string
    done?: boolean
  }
}

type HubTab = 'ollama' | 'huggingface' | 'installed' | 'vllm' | 'localai' | 'llamacpp'

// ─── GGUF catalog types ───────────────────────────────────────────────────────
interface CatalogEntry {
  id: string           // filename for llamacpp; model name for localai
  displayName: string
  description: string
  category: 'embedding' | 'fast' | 'balanced' | 'powerful' | 'code'
  sizeGb: number
  url: string          // HuggingFace direct download URL
  contextSize?: number
  recommended?: boolean
  embedding?: boolean
}

const LLAMACPP_CATALOG: CatalogEntry[] = [
  // ── Embedding Models ─────────────────────────────────────────────────────────
  {
    id: 'nomic-embed-text-v1.5.Q4_K_M.gguf',
    displayName: 'Nomic Embed Text v1.5',
    description: 'Default embedding model — fast, accurate, 8K context. Ideal for DocuAI RAG.',
    category: 'embedding', sizeGb: 0.074,
    url: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q4_K_M.gguf',
    contextSize: 8192, recommended: true, embedding: true,
  },
  {
    id: 'mxbai-embed-large-v1.Q4_K_M.gguf',
    displayName: 'MxBai Embed Large v1',
    description: 'High-accuracy 335M embedding model from Mixedbread AI. Strong retrieval quality.',
    category: 'embedding', sizeGb: 0.34,
    url: 'https://huggingface.co/ChristianAzinn/mxbai-embed-large-v1-gguf/resolve/main/mxbai-embed-large-v1.Q4_K_M.gguf',
    contextSize: 512, embedding: true,
  },
  {
    id: 'bge-large-en-v1.5-Q4_K_M.gguf',
    displayName: 'BGE Large EN v1.5',
    description: 'BAAI BGE large English embedding — top retrieval quality on MTEB benchmark.',
    category: 'embedding', sizeGb: 0.34,
    url: 'https://huggingface.co/gpustack/bge-large-en-v1.5-GGUF/resolve/main/bge-large-en-v1.5-Q4_K_M.gguf',
    contextSize: 512, embedding: true,
  },
  {
    id: 'bge-m3-Q4_K_M.gguf',
    displayName: 'BGE-M3',
    description: 'Multilingual embedding model. Supports 100+ languages. Best for multilingual RAG.',
    category: 'embedding', sizeGb: 1.1,
    url: 'https://huggingface.co/gpustack/bge-m3-GGUF/resolve/main/bge-m3-Q4_K_M.gguf',
    contextSize: 8192, embedding: true,
  },
  {
    id: 'all-MiniLM-L6-v2.Q4_K_M.gguf',
    displayName: 'All-MiniLM-L6-v2',
    description: 'Tiny 22 MB embedding model — ideal for very low-memory setups. 384-dim.',
    category: 'embedding', sizeGb: 0.022,
    url: 'https://huggingface.co/leliuga/all-MiniLM-L6-v2-GGUF/resolve/main/all-MiniLM-L6-v2.Q4_K_M.gguf',
    contextSize: 512, embedding: true,
  },
  // ── Fast Chat Models ─────────────────────────────────────────────────────────
  {
    id: 'Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    displayName: 'Llama 3.2 · 1B Instruct',
    description: 'Tiny 1B chat model from Meta. Runs on any hardware with minimal RAM.',
    category: 'fast', sizeGb: 0.77,
    url: 'https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    contextSize: 8192,
  },
  {
    id: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    displayName: 'Llama 3.2 · 3B Instruct',
    description: 'Meta 3B model — great balance of speed and quality. Ideal for LLM correction.',
    category: 'fast', sizeGb: 1.9,
    url: 'https://huggingface.co/bartowski/Llama-3.2-3B-Instruct-GGUF/resolve/main/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    contextSize: 8192,
  },
  {
    id: 'Phi-3.5-mini-instruct-Q4_K_M.gguf',
    displayName: 'Phi-3.5 Mini Instruct',
    description: "Microsoft's 3.8B model with 128K context. Excellent reasoning for its size.",
    category: 'fast', sizeGb: 2.2,
    url: 'https://huggingface.co/bartowski/Phi-3.5-mini-instruct-GGUF/resolve/main/Phi-3.5-mini-instruct-Q4_K_M.gguf',
    contextSize: 128000,
  },
  {
    id: 'gemma-3-4b-it-Q4_K_M.gguf',
    displayName: 'Gemma 3 · 4B Instruct',
    description: "Google's 4B Gemma 3 instruction model. Strong multilingual support, fast inference.",
    category: 'fast', sizeGb: 2.5,
    url: 'https://huggingface.co/bartowski/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_K_M.gguf',
    contextSize: 8192,
  },
  // ── Balanced Chat Models ─────────────────────────────────────────────────────
  {
    id: 'Mistral-7B-Instruct-v0.3-Q4_K_M.gguf',
    displayName: 'Mistral 7B Instruct v0.3',
    description: 'Balanced 7B instruction model with 32K context. Great for RAG and chat.',
    category: 'balanced', sizeGb: 4.1,
    url: 'https://huggingface.co/bartowski/Mistral-7B-Instruct-v0.3-GGUF/resolve/main/Mistral-7B-Instruct-v0.3-Q4_K_M.gguf',
    contextSize: 32768,
  },
  {
    id: 'Llama-3.1-8B-Instruct-Q4_K_M.gguf',
    displayName: 'Llama 3.1 · 8B Instruct',
    description: 'Meta 8B flagship with 128K context. Excellent all-round chat and RAG model.',
    category: 'balanced', sizeGb: 4.7,
    url: 'https://huggingface.co/bartowski/Llama-3.1-8B-Instruct-GGUF/resolve/main/Llama-3.1-8B-Instruct-Q4_K_M.gguf',
    contextSize: 131072,
  },
  {
    id: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf',
    displayName: 'Qwen 2.5 · 7B Instruct',
    description: 'Alibaba 7B model. Excellent at instruction following and multilingual tasks.',
    category: 'balanced', sizeGb: 4.4,
    url: 'https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf',
    contextSize: 32768,
  },
  // ── Powerful / Reasoning ─────────────────────────────────────────────────────
  {
    id: 'DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf',
    displayName: 'DeepSeek R1 · 7B Distill',
    description: 'Reasoning-focused 7B model distilled from R1. Strong for document analysis.',
    category: 'powerful', sizeGb: 4.7,
    url: 'https://huggingface.co/bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf',
    contextSize: 131072,
  },
  {
    id: 'Qwen2.5-14B-Instruct-Q4_K_M.gguf',
    displayName: 'Qwen 2.5 · 14B Instruct',
    description: 'High-quality 14B model for demanding tasks. Best on machines with 16 GB+ RAM.',
    category: 'powerful', sizeGb: 8.6,
    url: 'https://huggingface.co/bartowski/Qwen2.5-14B-Instruct-GGUF/resolve/main/Qwen2.5-14B-Instruct-Q4_K_M.gguf',
    contextSize: 32768,
  },
  // ── Code Models ──────────────────────────────────────────────────────────────
  {
    id: 'Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf',
    displayName: 'Qwen 2.5 Coder · 7B',
    description: 'Alibaba dedicated code model. Excellent at code generation and completion.',
    category: 'code', sizeGb: 4.4,
    url: 'https://huggingface.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf',
    contextSize: 32768,
  },
  {
    id: 'DeepSeek-Coder-V2-Lite-Instruct-Q4_K_M.gguf',
    displayName: 'DeepSeek Coder V2 Lite',
    description: 'Lightweight 16B MoE code model — state-of-the-art code completion in GGUF.',
    category: 'code', sizeGb: 9.7,
    url: 'https://huggingface.co/bartowski/DeepSeek-Coder-V2-Lite-Instruct-GGUF/resolve/main/DeepSeek-Coder-V2-Lite-Instruct-Q4_K_M.gguf',
    contextSize: 163840,
  },
]

const LOCALAI_CATALOG: CatalogEntry[] = [
  // ── Embedding Models ─────────────────────────────────────────────────────────
  {
    id: 'nomic-embed-text',
    displayName: 'Nomic Embed Text v1.5',
    description: 'Fast and accurate embedding model. Perfect for semantic search with LocalAI.',
    category: 'embedding', sizeGb: 0.074,
    url: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q4_K_M.gguf',
    contextSize: 8192, recommended: true, embedding: true,
  },
  {
    id: 'mxbai-embed-large',
    displayName: 'MxBai Embed Large v1',
    description: 'High-accuracy 335M embedding model from Mixedbread AI.',
    category: 'embedding', sizeGb: 0.34,
    url: 'https://huggingface.co/ChristianAzinn/mxbai-embed-large-v1-gguf/resolve/main/mxbai-embed-large-v1.Q4_K_M.gguf',
    contextSize: 512, embedding: true,
  },
  {
    id: 'bge-large-en-v1.5',
    displayName: 'BGE Large EN v1.5',
    description: 'BAAI BGE large English embedding — top MTEB retrieval quality via LocalAI.',
    category: 'embedding', sizeGb: 0.34,
    url: 'https://huggingface.co/gpustack/bge-large-en-v1.5-GGUF/resolve/main/bge-large-en-v1.5-Q4_K_M.gguf',
    contextSize: 512, embedding: true,
  },
  {
    id: 'bge-m3',
    displayName: 'BGE-M3',
    description: 'Multilingual embedding, 100+ languages. Best for multilingual document RAG.',
    category: 'embedding', sizeGb: 1.1,
    url: 'https://huggingface.co/gpustack/bge-m3-GGUF/resolve/main/bge-m3-Q4_K_M.gguf',
    contextSize: 8192, embedding: true,
  },
  {
    id: 'all-minilm-l6-v2',
    displayName: 'All-MiniLM-L6-v2',
    description: 'Ultra-lightweight 22 MB embedding model. Ideal for low-memory LocalAI setups.',
    category: 'embedding', sizeGb: 0.022,
    url: 'https://huggingface.co/leliuga/all-MiniLM-L6-v2-GGUF/resolve/main/all-MiniLM-L6-v2.Q4_K_M.gguf',
    contextSize: 512, embedding: true,
  },
  // ── Fast Chat / Correction Models ────────────────────────────────────────────
  {
    id: 'llama-3.2-1b-instruct',
    displayName: 'Llama 3.2 · 1B Instruct',
    description: 'Tiny Meta model. Minimal VRAM, fast responses. Good for text/LLM correction.',
    category: 'fast', sizeGb: 0.77,
    url: 'https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    contextSize: 8192,
  },
  {
    id: 'llama-3.2-3b-instruct',
    displayName: 'Llama 3.2 · 3B Instruct',
    description: 'Meta 3B — ideal balance of speed and quality. Recommended for LLM correction.',
    category: 'fast', sizeGb: 1.9,
    url: 'https://huggingface.co/bartowski/Llama-3.2-3B-Instruct-GGUF/resolve/main/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    contextSize: 8192,
  },
  {
    id: 'phi-3.5-mini-instruct',
    displayName: 'Phi-3.5 Mini Instruct',
    description: "Microsoft's compact 3.8B model. 128K context. Fast via LocalAI GPU.",
    category: 'fast', sizeGb: 2.2,
    url: 'https://huggingface.co/bartowski/Phi-3.5-mini-instruct-GGUF/resolve/main/Phi-3.5-mini-instruct-Q4_K_M.gguf',
    contextSize: 128000,
  },
  {
    id: 'gemma-3-4b-it',
    displayName: 'Gemma 3 · 4B Instruct',
    description: "Google's 4B Gemma 3 model. Multilingual, efficient OCR correction backend.",
    category: 'fast', sizeGb: 2.5,
    url: 'https://huggingface.co/bartowski/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_K_M.gguf',
    contextSize: 8192,
  },
  // ── Balanced Chat Models ─────────────────────────────────────────────────────
  {
    id: 'mistral-7b-instruct',
    displayName: 'Mistral 7B Instruct v0.3',
    description: 'Balanced 7B model. Excellent instruction following and RAG performance.',
    category: 'balanced', sizeGb: 4.1,
    url: 'https://huggingface.co/bartowski/Mistral-7B-Instruct-v0.3-GGUF/resolve/main/Mistral-7B-Instruct-v0.3-Q4_K_M.gguf',
    contextSize: 32768,
  },
  {
    id: 'llama-3.1-8b-instruct',
    displayName: 'Llama 3.1 · 8B Instruct',
    description: 'Meta 8B flagship with 128K context. Best all-round chat and document RAG.',
    category: 'balanced', sizeGb: 4.7,
    url: 'https://huggingface.co/bartowski/Llama-3.1-8B-Instruct-GGUF/resolve/main/Llama-3.1-8B-Instruct-Q4_K_M.gguf',
    contextSize: 131072,
  },
  {
    id: 'qwen2.5-7b-instruct',
    displayName: 'Qwen 2.5 · 7B Instruct',
    description: 'Alibaba 7B model. Excellent multilingual instruction following via LocalAI.',
    category: 'balanced', sizeGb: 4.4,
    url: 'https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf',
    contextSize: 32768,
  },
  // ── Powerful / Reasoning ─────────────────────────────────────────────────────
  {
    id: 'deepseek-r1-7b',
    displayName: 'DeepSeek R1 · 7B Distill',
    description: 'Reasoning-focused 7B model distilled from R1. Strong for document analysis.',
    category: 'powerful', sizeGb: 4.7,
    url: 'https://huggingface.co/bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf',
    contextSize: 131072,
  },
  {
    id: 'qwen2.5-14b-instruct',
    displayName: 'Qwen 2.5 · 14B Instruct',
    description: 'High-quality 14B model for demanding tasks. Best on 16 GB+ VRAM machines.',
    category: 'powerful', sizeGb: 8.6,
    url: 'https://huggingface.co/bartowski/Qwen2.5-14B-Instruct-GGUF/resolve/main/Qwen2.5-14B-Instruct-Q4_K_M.gguf',
    contextSize: 32768,
  },
  // ── Code Models ──────────────────────────────────────────────────────────────
  {
    id: 'qwen2.5-coder-7b-instruct',
    displayName: 'Qwen 2.5 Coder · 7B',
    description: 'Alibaba dedicated code generation model. Excellent code completion via LocalAI.',
    category: 'code', sizeGb: 4.4,
    url: 'https://huggingface.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf',
    contextSize: 32768,
  },
  {
    id: 'deepseek-coder-v2-lite-instruct',
    displayName: 'DeepSeek Coder V2 Lite',
    description: 'Lightweight 16B MoE code model — state-of-the-art code completion via LocalAI.',
    category: 'code', sizeGb: 9.7,
    url: 'https://huggingface.co/bartowski/DeepSeek-Coder-V2-Lite-Instruct-GGUF/resolve/main/DeepSeek-Coder-V2-Lite-Instruct-Q4_K_M.gguf',
    contextSize: 163840,
  },
]

interface GgufInstallState {
  status: 'idle' | 'downloading' | 'done' | 'error'
  progress: number
  error?: string
  taskId?: string
}

// ─── Backend display metadata ─────────────────────────────────────────────────
const BACKEND_DISPLAY: Record<string, { label: string; color: string }> = {
  ollama:      { label: 'Ollama',      color: '#34d399' },
  vllm:        { label: 'vLLM',        color: '#6366f1' },
  localai:     { label: 'LocalAI',     color: '#f59e0b' },
  lmstudio:    { label: 'LM Studio',   color: '#a78bfa' },
  llamacpp:    { label: 'llama.cpp',   color: '#fb923c' },
  anythingllm: { label: 'AnythingLLM', color: '#38bdf8' },
}

function getBackendModel(s: any, backend: string, type: 'chat' | 'embed'): string {
  switch (backend) {
    case 'vllm':        return type === 'chat' ? (s.vllm_chat_model || '') : (s.vllm_embedding_model || '')
    case 'localai':     return type === 'chat' ? (s.localai_chat_model || '') : (s.localai_embedding_model || '')
    case 'lmstudio':    return type === 'chat' ? (s.lmstudio_chat_model || '') : (s.lmstudio_embedding_model || '')
    case 'llamacpp':    return type === 'chat' ? (s.llamacpp_chat_model || '') : (s.llamacpp_embedding_model || '')
    case 'anythingllm': return type === 'chat' ? (s.anythingllm_chat_model || '') : (s.anythingllm_embedding_model || '')
    default:            return ''
  }
}

function BackendTag({ backend }: { backend: string }) {
  const cfg = BACKEND_DISPLAY[backend] || { label: backend, color: '#9ca3af' }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold"
      style={{ background: `${cfg.color}18`, color: cfg.color, border: `1px solid ${cfg.color}30` }}>
      {cfg.label}
    </span>
  )
}

function NonOllamaModelInfo({ model, backend }: { model: string; backend: string }) {
  const cfg = BACKEND_DISPLAY[backend] || { label: backend, color: '#9ca3af' }
  return (
    <div className="rounded-lg px-3 py-2.5 flex items-center justify-between gap-3"
      style={{ background: 'var(--bg-overlay)', border: `1px solid ${cfg.color}30` }}>
      <div className="min-w-0">
        <p className="text-sm font-mono font-medium truncate"
          style={{ color: model ? 'var(--text-primary)' : 'var(--text-muted)' }}>
          {model || 'Not configured'}
        </p>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
          Set in <strong style={{ color: 'var(--text-secondary)' }}>Admin → AI Backends → {cfg.label}</strong>
        </p>
      </div>
      <span className="text-xs px-2 py-0.5 rounded-full flex-shrink-0 font-semibold"
        style={{ background: `${cfg.color}18`, color: cfg.color }}>
        {cfg.label}
      </span>
    </div>
  )
}

// ─── Hub config ───────────────────────────────────────────────────────────────
const HUB_CONFIG: Record<HubTab, {
  label: string
  icon: any
  color: string
  accent: string
  description: string
  badge?: string
}> = {
  ollama: {
    label: 'Ollama Hub',
    icon: Package,
    color: '#34d399',
    accent: 'rgba(52,211,153,0.12)',
    description: 'Official models from ollama.com/library — curated and optimized for local inference.',
    badge: 'ollama.com',
  },
  huggingface: {
    label: 'HuggingFace',
    icon: Database,
    color: '#f59e0b',
    accent: 'rgba(245,158,11,0.12)',
    description: 'Popular GGUF models from HuggingFace pulled directly via Ollama.',
    badge: 'hf.co',
  },
  installed: {
    label: 'Installed',
    icon: HardDrive,
    color: '#a78bfa',
    accent: 'rgba(167,139,250,0.12)',
    description: 'Models currently downloaded and ready for use.',
  },
  vllm: {
    label: 'vLLM Server',
    icon: Cpu,
    color: '#6366f1',
    accent: 'rgba(99,102,241,0.12)',
    description: 'High-throughput GPU inference using HuggingFace models via the vLLM OpenAI-compatible API.',
    badge: 'GPU',
  },
  localai: {
    label: 'LocalAI',
    icon: Server,
    color: '#f59e0b',
    accent: 'rgba(245,158,11,0.12)',
    description: 'Install GGUF models into the LocalAI server. LocalAI serves them via an OpenAI-compatible API.',
    badge: 'port 8080',
  },
  llamacpp: {
    label: 'llama.cpp',
    icon: CpuIcon,
    color: '#fb923c',
    accent: 'rgba(251,146,60,0.12)',
    description: 'Install GGUF models for the llama.cpp server — lightweight, GPU-accelerated embedding and chat.',
    badge: 'port 8081',
  },
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const CATEGORY_META: Record<string, { label: string; icon: any; color: string }> = {
  fast:      { label: 'Fast',      icon: Zap,    color: '#fbbf24' },
  balanced:  { label: 'Balanced',  icon: Scale,  color: '#34d399' },
  powerful:  { label: 'Powerful',  icon: Brain,  color: '#a89af8' },
  reasoning: { label: 'Reasoning', icon: Brain,  color: '#f472b6' },
  code:      { label: 'Code',      icon: Code2,  color: '#38bdf8' },
  vision:    { label: 'Vision',    icon: Eye,    color: '#fb923c' },
  embedding: { label: 'Embedding', icon: Layers, color: '#60a5fa' },
  other:     { label: 'Other',     icon: Bot,    color: '#9ca3af' },
}

function formatSize(gb: number) {
  if (!gb || gb <= 0) return ''
  if (gb < 1) return `${Math.round(gb * 1000)} MB`
  return `${gb.toFixed(1)} GB`
}

function CategoryBadge({ category }: { category: string }) {
  const meta = CATEGORY_META[category] || CATEGORY_META.other
  const Icon = meta.icon
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
      style={{ background: `${meta.color}18`, color: meta.color }}>
      <Icon size={10} /> {meta.label}
    </span>
  )
}

// ─── Pull Progress Bar ────────────────────────────────────────────────────────
function PullProgress({ state }: { state: { percent: number; status: string; error?: string; done?: boolean } }) {
  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
        <span className="truncate">{state.status || 'Connecting…'}</span>
        <span>{state.percent > 0 ? `${state.percent}%` : ''}</span>
      </div>
      <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-overlay)' }}>
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{
            width: state.done ? '100%' : `${Math.max(state.percent, 2)}%`,
            background: state.error ? 'var(--danger)' : state.done ? 'var(--success)' : 'var(--accent)',
          }}
        />
      </div>
      {state.error && (
        <p className="text-xs" style={{ color: 'var(--danger)' }}>
          <AlertTriangle size={10} className="inline mr-1" />{state.error}
        </p>
      )}
    </div>
  )
}

// ─── Helpers: family grouping ─────────────────────────────────────────────────
function getFamilyKey(model: ModelMeta): string {
  return model.name.split(':')[0]
}

function getVariantLabel(model: ModelMeta): string {
  const tag = model.name.split(':')[1]
  if (tag) return tag.toUpperCase()
  const m = model.display_name.match(/\(([^)]+)\)/)
  if (m) return m[1]
  return model.parameter_size || 'Default'
}

function getFamilyDisplayName(model: ModelMeta): string {
  return model.display_name.replace(/\s*\([^)]+\)\s*$/, '').trim()
}

interface ModelFamily {
  key: string
  displayName: string
  description: string
  category: string
  context_length: number | null
  recommended_for: string[]
  tags: string[]
  variants: ModelMeta[]
}

function groupIntoFamilies(models: ModelMeta[]): ModelFamily[] {
  const map = new Map<string, ModelFamily>()
  for (const m of models) {
    const key = getFamilyKey(m)
    if (!map.has(key)) {
      map.set(key, {
        key,
        displayName: getFamilyDisplayName(m),
        description: m.description,
        category: m.category,
        context_length: m.context_length,
        recommended_for: m.recommended_for ?? [],
        tags: m.tags ?? [],
        variants: [],
      })
    }
    map.get(key)!.variants.push(m)
  }
  return Array.from(map.values())
}

// ─── Individual Model Card (used on the Installed tab) ───────────────────────
function ModelCard({
  model,
  pullState,
  onPull,
  onDelete,
  isAdmin,
}: {
  model: ModelMeta
  pullState?: { pulling?: boolean; done?: boolean; percent?: number; status?: string; error?: string }
  onPull: (name: string) => void
  onDelete: (name: string) => void
  isAdmin: boolean
}) {
  const isPulling = pullState?.pulling && !pullState?.done
  const catMeta = CATEGORY_META[model.category] || CATEGORY_META.other
  const CatIcon = catMeta.icon

  return (
    <div className="rounded-xl p-4 border transition-all"
      style={{
        background: 'var(--bg-elevated)',
        borderColor: model.installed ? 'rgba(52,211,153,0.2)' : 'var(--border)',
      }}>
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5"
          style={{ background: `${catMeta.color}18` }}>
          <CatIcon size={17} style={{ color: catMeta.color }} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-sm font-mono" style={{ color: 'var(--text-primary)' }}>{model.name}</span>
            <CategoryBadge category={model.category} />
            {model.installed && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
                style={{ background: 'rgba(52,211,153,0.12)', color: 'var(--success)' }}>
                <CheckCircle2 size={9} /> Installed
              </span>
            )}
          </div>
          <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{model.description}</p>
          <div className="flex flex-wrap gap-1 mt-2">
            {model.context_length && (
              <span className="text-xs px-1.5 py-0.5 rounded"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                {model.context_length >= 1000 ? `${Math.round(model.context_length / 1000)}K ctx` : `${model.context_length} ctx`}
              </span>
            )}
            {(model.recommended_for ?? []).slice(0, 3).map(tag => (
              <span key={tag} className="text-xs px-1.5 py-0.5 rounded"
                style={{ background: 'rgba(124,106,245,0.08)', color: 'var(--accent)', border: '1px solid rgba(124,106,245,0.15)' }}>
                {tag}
              </span>
            ))}
          </div>
        </div>
        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
          <span className="text-xs px-2 py-1 rounded-lg"
            style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
            {formatSize(model.size_gb)}
          </span>
          {!model.installed && !isPulling && (
            <button onClick={() => onPull(model.name)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium"
              style={{ background: 'var(--accent)', color: '#fff' }}>
              <Download size={12} /> Pull
            </button>
          )}
          {isPulling && (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
              <Loader2 size={12} className="animate-spin" /> Pulling…
            </div>
          )}
          {model.installed && !isPulling && (
            <div className="flex items-center gap-1.5">
              <button onClick={() => onPull(model.name)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}
                title="Re-download the latest version">
                <RefreshCw size={12} /> Reinstall
              </button>
              {isAdmin && (
                <button onClick={() => onDelete(model.name)}
                  className="p-1.5 rounded-lg transition-all hover:bg-red-500/10 hover:text-red-400"
                  style={{ color: 'var(--text-muted)' }} title="Delete model">
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {isPulling && pullState && <PullProgress state={pullState as any} />}
      {pullState?.done && !pullState?.error && (
        <div className="mt-2 flex items-center gap-1.5 text-xs" style={{ color: 'var(--success)' }}>
          <CheckCircle2 size={12} /> Downloaded successfully
        </div>
      )}
    </div>
  )
}

// ─── Family Card ──────────────────────────────────────────────────────────────
function FamilyCard({
  family,
  pullStates,
  onPull,
  onDelete,
  isAdmin,
  hubColor,
}: {
  family: ModelFamily
  pullStates: PullState
  onPull: (name: string) => void
  onDelete: (name: string) => void
  isAdmin: boolean
  hubColor: string
}) {
  const [selectedIdx, setSelectedIdx] = useState(0)
  const selected = family.variants[Math.min(selectedIdx, family.variants.length - 1)]
  const ps = pullStates[selected.name]
  const isPulling = ps?.pulling && !ps?.done
  const anyInstalled = family.variants.some(v => v.installed)
  const catMeta = CATEGORY_META[family.category] || CATEGORY_META.other
  const CatIcon = catMeta.icon

  return (
    <div className="rounded-xl p-4 border transition-all"
      style={{
        background: 'var(--bg-elevated)',
        borderColor: anyInstalled ? 'rgba(52,211,153,0.2)' : 'var(--border)',
      }}>
      <div className="flex items-start gap-3">
        {/* Category icon */}
        <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5"
          style={{ background: `${catMeta.color}18` }}>
          <CatIcon size={17} style={{ color: catMeta.color }} />
        </div>

        <div className="flex-1 min-w-0">
          {/* Title row */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>
              {family.displayName}
            </span>
            <CategoryBadge category={family.category} />
            {anyInstalled && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
                style={{ background: 'rgba(52,211,153,0.12)', color: 'var(--success)' }}>
                <CheckCircle2 size={9} /> Installed
              </span>
            )}
            {family.tags?.includes('default') && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
                style={{ background: 'rgba(124,106,245,0.12)', color: 'var(--accent)' }}>
                <Star size={9} /> Default
              </span>
            )}
          </div>

          {/* Description */}
          <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
            {selected.description}
          </p>

          {/* Variant size selector */}
          {family.variants.length > 1 && (
            <div className="flex flex-wrap gap-1.5 mt-2.5">
              {family.variants.map((v, i) => {
                const label = getVariantLabel(v)
                const vInstalled = v.installed
                const vPulling = pullStates[v.name]?.pulling && !pullStates[v.name]?.done
                return (
                  <button key={v.name} onClick={() => setSelectedIdx(i)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all"
                    style={selectedIdx === i
                      ? { background: hubColor + '22', color: hubColor, border: `1px solid ${hubColor}50` }
                      : { background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }
                    }>
                    {vInstalled && <CheckCircle2 size={9} style={{ color: 'var(--success)' }} />}
                    {vPulling && <Loader2 size={9} className="animate-spin" />}
                    {label}
                    <span className="opacity-60 ml-0.5">{v.size_estimated && '~'}{formatSize(v.size_gb)}</span>
                  </button>
                )
              })}
            </div>
          )}

          {/* Single variant: show size pill inline */}
          {family.variants.length === 1 && (
            <div className="flex flex-wrap gap-1 mt-2">
              {family.context_length && (
                <span className="text-xs px-1.5 py-0.5 rounded"
                  style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                  {family.context_length >= 1000 ? `${Math.round(family.context_length / 1000)}K ctx` : `${family.context_length} ctx`}
                </span>
              )}
              {(family.recommended_for).slice(0, 3).map(tag => (
                <span key={tag} className="text-xs px-1.5 py-0.5 rounded"
                  style={{ background: 'rgba(124,106,245,0.08)', color: 'var(--accent)', border: '1px solid rgba(124,106,245,0.15)' }}>
                  {tag}
                </span>
              ))}
            </div>
          )}

          {/* Selected model id */}
          <p className="text-xs mt-1.5 font-mono" style={{ color: 'var(--text-muted)' }}>
            {selected.name}
          </p>
        </div>

        {/* Actions */}
        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
          <span className="text-xs px-2 py-1 rounded-lg"
            style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
            {selected.size_estimated && '~'}{formatSize(selected.size_gb)}
          </span>

          {!selected.installed && !isPulling && (
            <button onClick={() => onPull(selected.name)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
              style={{ background: hubColor, color: '#000', opacity: 0.9 }}>
              <Download size={12} /> Pull
            </button>
          )}

          {isPulling && (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
              <Loader2 size={12} className="animate-spin" /> Pulling…
            </div>
          )}

          {selected.installed && !isPulling && (
            <div className="flex items-center gap-1.5">
              <button onClick={() => onPull(selected.name)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}
                title="Re-download the latest version">
                <RefreshCw size={12} /> Reinstall
              </button>
              {isAdmin && (
                <button onClick={() => onDelete(selected.name)}
                  className="p-1.5 rounded-lg transition-all hover:bg-red-500/10 hover:text-red-400"
                  style={{ color: 'var(--text-muted)' }} title="Delete model">
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Pull progress for selected */}
      {isPulling && ps && <PullProgress state={ps} />}
      {ps?.done && !ps?.error && (
        <div className="mt-2 flex items-center gap-1.5 text-xs" style={{ color: 'var(--success)' }}>
          <CheckCircle2 size={12} /> Downloaded successfully
        </div>
      )}
    </div>
  )
}

// ─── GGUF Install Card ────────────────────────────────────────────────────────
function GgufInstallCard({
  entry,
  installed,
  state,
  onInstall,
  onAssign,
  onRemove,
  hubColor,
}: {
  entry: CatalogEntry
  installed: boolean
  state?: GgufInstallState
  onInstall: (entry: CatalogEntry) => void
  onAssign?: (fn: 'chat' | 'embedding' | 'llm_correction' | 'text_correction') => void
  onRemove?: (entry: CatalogEntry) => void
  hubColor: string
}) {
  const catMeta = CATEGORY_META[entry.category] || CATEGORY_META.other
  const CatIcon = catMeta.icon
  const isDownloading = state?.status === 'downloading'
  const isDone = state?.status === 'done' || installed
  const justInstalled = state?.status === 'done'

  const assignButtons = entry.embedding
    ? [{ fn: 'embedding' as const, label: 'Set as Embedding' }]
    : [
        { fn: 'chat' as const, label: 'Chat & RAG' },
        { fn: 'llm_correction' as const, label: 'LLM Correction' },
        { fn: 'text_correction' as const, label: 'Text Correction' },
      ]

  return (
    <div className="rounded-xl p-4 border transition-all"
      style={{
        background: 'var(--bg-elevated)',
        borderColor: isDone ? 'rgba(52,211,153,0.25)' : 'var(--border)',
      }}>
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5"
          style={{ background: `${catMeta.color}18` }}>
          <CatIcon size={17} style={{ color: catMeta.color }} />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>
              {entry.displayName}
            </span>
            <CategoryBadge category={entry.category} />
            {entry.recommended && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
                style={{ background: 'rgba(124,106,245,0.12)', color: 'var(--accent)' }}>
                <Star size={9} /> Recommended
              </span>
            )}
            {isDone && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
                style={{ background: 'rgba(52,211,153,0.12)', color: 'var(--success)' }}>
                <CheckCircle2 size={9} /> Installed
              </span>
            )}
          </div>
          <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{entry.description}</p>
          <div className="flex flex-wrap gap-1 mt-2">
            {entry.contextSize && (
              <span className="text-xs px-1.5 py-0.5 rounded"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                {entry.contextSize >= 1000 ? `${Math.round(entry.contextSize / 1000)}K ctx` : `${entry.contextSize} ctx`}
              </span>
            )}
            {entry.id !== entry.displayName && (
              <span className="text-xs px-1.5 py-0.5 rounded font-mono"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                {entry.id}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
          {formatSize(entry.sizeGb) && (
            <span className="text-xs px-2 py-1 rounded-lg"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
              {formatSize(entry.sizeGb)}
            </span>
          )}
          {!isDone && !isDownloading && (
            <button onClick={() => onInstall(entry)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium"
              style={{ background: hubColor, color: '#000', opacity: 0.9 }}>
              <Download size={12} /> Install
            </button>
          )}
          {isDownloading && (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs"
              style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
              <Loader2 size={12} className="animate-spin" /> Installing…
            </div>
          )}
          {isDone && (
            <div className="flex items-center gap-1.5">
              <button onClick={() => onInstall(entry)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}
                title="Re-download the latest version">
                <RefreshCw size={12} /> Reinstall
              </button>
              {onRemove && (
                <button onClick={() => onRemove(entry)}
                  className="p-1.5 rounded-lg transition-all hover:bg-red-500/10 hover:text-red-400"
                  style={{ color: 'var(--text-muted)' }} title="Remove model">
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Progress bar */}
      {isDownloading && state && (
        <div className="mt-3 space-y-1">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
            <span>Downloading…</span>
            <span>{state.progress > 0 ? `${state.progress}%` : ''}</span>
          </div>
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-overlay)' }}>
            <div className="h-full rounded-full transition-all duration-500"
              style={{ width: `${Math.max(state.progress, 3)}%`, background: hubColor }} />
          </div>
        </div>
      )}

      {state?.status === 'error' && (
        <p className="text-xs mt-2" style={{ color: 'var(--danger)' }}>
          <AlertTriangle size={10} className="inline mr-1" />{state.error}
        </p>
      )}

      {/* Quick-assign buttons — shown after fresh install or when already installed */}
      {isDone && onAssign && (
        <div className="mt-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <p className="text-xs mb-2 font-medium" style={{ color: justInstalled ? '#34d399' : 'var(--text-muted)' }}>
            {justInstalled ? '✓ Installed! Assign to function:' : 'Assign to function:'}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {assignButtons.map(btn => (
              <button key={btn.fn} onClick={() => onAssign(btn.fn)}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all"
                style={{ background: `${hubColor}20`, color: hubColor, border: `1px solid ${hubColor}40` }}>
                {btn.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Gallery / HF types ───────────────────────────────────────────────────────
interface LocalAIGalleryModel {
  name: string
  description?: string
  tags?: string[]
  license?: string
  urls?: string[]
  config_url?: string
  icon?: string
  installed?: boolean
}

interface HFGgufRepo {
  repo_id: string
  downloads: number
  tags: string[]
  gguf_files: string[]
}

// Build a minimal CatalogEntry from a gallery model
function galleryToEntry(m: LocalAIGalleryModel): CatalogEntry {
  const tags = (m.tags || []).map(t => t.toLowerCase())
  const isEmbed = tags.some(t => ['embed', 'bert', 'e5-', 'bge', 'nomic', 'rerank'].some(k => t.includes(k)))
  const isPowerful = tags.some(t => ['70b', '34b', '32b', '22b', '20b', '14b'].some(k => t.includes(k)))
  const isCode = tags.some(t => ['code', 'coder', 'coding', 'starcoder'].some(k => t.includes(k)))
  const cat: CatalogEntry['category'] = isEmbed ? 'embedding' : isPowerful ? 'powerful' : isCode ? 'code' : 'fast'
  return {
    id: m.name,
    displayName: m.name,
    description: m.description || '',
    category: cat,
    sizeGb: 0,
    url: m.config_url || (m.urls || [])[0] || '',
    embedding: isEmbed,
  }
}

// Build a minimal CatalogEntry from a bare model ID (already-installed, not in catalog)
function idToEntry(id: string): CatalogEntry {
  const lower = id.toLowerCase()
  const isEmbed = ['embed', 'bge', 'e5-', 'nomic', 'minilm', 'rerank'].some(k => lower.includes(k))
  return {
    id,
    displayName: id,
    description: '',
    category: isEmbed ? 'embedding' : 'fast',
    sizeGb: 0,
    url: '',
    embedding: isEmbed,
  }
}

// ─── LocalAI Hub Panel (live gallery) ────────────────────────────────────────
function LocalAIHubPanel({
  installedIds,
  installStates,
  onInstall,
  onAssign,
  onRemove,
  hubColor,
  installedSizes,
}: {
  installedIds: string[]
  installStates: Record<string, GgufInstallState>
  onInstall: (entry: CatalogEntry) => void
  onAssign: (entry: CatalogEntry, fn: AssignFn) => void
  onRemove?: (entry: CatalogEntry) => void
  hubColor: string
  installedSizes?: Record<string, number>
}) {
  const [search, setSearch] = useState('')
  const [debSearch, setDebSearch] = useState('')

  useEffect(() => {
    const t = setTimeout(() => setDebSearch(search.trim()), 400)
    return () => clearTimeout(t)
  }, [search])

  const { data, isLoading, isError } = useQuery(
    ['localai-gallery', debSearch],
    () => api.get('/settings/localai-gallery', { params: { query: debSearch } }).then(r => r.data),
    { staleTime: 60000, retry: 1 }
  )

  const gallery: LocalAIGalleryModel[] = data?.models ?? []
  const installedSet = new Set(installedIds)
  const galleryIds = new Set(gallery.map(m => m.name))
  const extraInstalled = installedIds.filter(id => !galleryIds.has(id))
  const withSize = (e: CatalogEntry): CatalogEntry =>
    installedSizes?.[e.id] ? { ...e, sizeGb: installedSizes[e.id] } : e

  return (
    <div className="space-y-5">
      <div className="relative">
        <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
        <input className="input-field pl-9 text-sm w-full" placeholder="Search LocalAI gallery…"
          value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      {extraInstalled.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: 'var(--text-muted)' }}>Installed</p>
          <div className="space-y-3">
            {extraInstalled.map(id => {
              const e = withSize(idToEntry(id))
              return (
                <GgufInstallCard key={id} entry={e} installed state={installStates[id]}
                  onInstall={onInstall} onAssign={fn => onAssign(e, fn)}
                  onRemove={onRemove ? () => onRemove(e) : undefined} hubColor={hubColor} />
              )
            })}
          </div>
        </div>
      )}

      {isError && (
        <div className="rounded-xl p-6 text-center elevated">
          <AlertTriangle size={24} className="mx-auto mb-2 opacity-40" style={{ color: 'var(--danger)' }} />
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Could not reach LocalAI gallery — is LocalAI running?</p>
        </div>
      )}

      {isLoading && (
        <div className="space-y-3">{[...Array(6)].map((_, i) => <div key={i} className="h-24 rounded-xl shimmer" />)}</div>
      )}

      {!isLoading && !isError && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: 'var(--text-muted)' }}>
            Gallery · {gallery.length} model{gallery.length !== 1 ? 's' : ''}
          </p>
          {gallery.length === 0
            ? <p className="text-sm text-center py-8" style={{ color: 'var(--text-muted)' }}>No models match your search</p>
            : <div className="space-y-3">
                {gallery.map(m => {
                  const entry = withSize(galleryToEntry(m))
                  const inst = installedSet.has(m.name) || m.installed === true
                  return (
                    <GgufInstallCard key={m.name} entry={entry} installed={inst}
                      state={installStates[m.name]}
                      onInstall={onInstall}
                      onAssign={fn => onAssign(entry, fn)}
                      onRemove={inst && onRemove ? () => onRemove(entry) : undefined}
                      hubColor={hubColor} />
                  )
                })}
              </div>
          }
        </div>
      )}
    </div>
  )
}

// ─── llama.cpp Hub Panel (catalog + HF GGUF search) ──────────────────────────
function LlamaCppHubPanel({
  installedIds,
  installStates,
  onInstall,
  onAssign,
  onRemove,
  hubColor,
}: {
  installedIds: string[]
  installStates: Record<string, GgufInstallState>
  onInstall: (entry: CatalogEntry) => void
  onAssign: (entry: CatalogEntry, fn: AssignFn) => void
  onRemove?: (entry: CatalogEntry) => void
  hubColor: string
}) {
  const [search, setSearch] = useState('')
  const [debSearch, setDebSearch] = useState('')

  useEffect(() => {
    const t = setTimeout(() => setDebSearch(search.trim()), 400)
    return () => clearTimeout(t)
  }, [search])

  const { data: hfData, isLoading: hfLoading } = useQuery(
    ['hf-gguf-search', debSearch],
    () => api.get('/settings/hf-gguf-search', { params: { query: debSearch } }).then(r => r.data),
    { enabled: debSearch.length >= 2, staleTime: 60000, keepPreviousData: true }
  )

  const hfRepos: HFGgufRepo[] = hfData?.repos ?? []
  const installedSet = new Set(installedIds)
  const catalogIds = new Set(LLAMACPP_CATALOG.map(e => e.id))
  const extraInstalled = installedIds.filter(id => !catalogIds.has(id))

  const catalogFiltered = debSearch
    ? LLAMACPP_CATALOG.filter(e =>
        e.displayName.toLowerCase().includes(debSearch.toLowerCase()) ||
        e.id.toLowerCase().includes(debSearch.toLowerCase()) ||
        e.description.toLowerCase().includes(debSearch.toLowerCase()))
    : LLAMACPP_CATALOG

  return (
    <div className="space-y-5">
      <div className="relative">
        <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
        <input className="input-field pl-9 text-sm w-full"
          placeholder="Search catalog or HuggingFace GGUF (2+ chars to search HF)…"
          value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      {/* Extra installed files not in catalog */}
      {extraInstalled.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: 'var(--text-muted)' }}>Installed</p>
          <div className="space-y-3">
            {extraInstalled.map(id => {
              const e = idToEntry(id)
              return (
                <GgufInstallCard key={id} entry={e} installed state={installStates[id]}
                  onInstall={onInstall} onAssign={fn => onAssign(e, fn)}
                  onRemove={onRemove ? () => onRemove(e) : undefined} hubColor={hubColor} />
              )
            })}
          </div>
        </div>
      )}

      {/* Curated catalog */}
      {catalogFiltered.length > 0 && (
        <GgufHubPanel
          catalog={catalogFiltered}
          installedIds={installedIds}
          installStates={installStates}
          onInstall={onInstall}
          onAssign={(e, fn) => onAssign(e, fn)}
          onRemove={onRemove}
          hubColor={hubColor}
        />
      )}

      {/* HuggingFace GGUF search results */}
      {debSearch.length >= 2 && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest mb-3 flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
            HuggingFace GGUF
            {hfLoading && <Loader2 size={10} className="animate-spin" />}
          </p>
          {!hfLoading && hfRepos.length === 0 && (
            <p className="text-sm text-center py-6" style={{ color: 'var(--text-muted)' }}>No HuggingFace GGUF repos found</p>
          )}
          <div className="space-y-3">
            {hfRepos.map(repo => (
              <HFGgufRepoCard key={repo.repo_id} repo={repo} installedSet={installedSet}
                onInstall={(filename) => onInstall({
                  id: filename,
                  displayName: filename.replace(/\.gguf$/i, '').replace(/-/g, ' '),
                  description: `From ${repo.repo_id}`,
                  category: filename.toLowerCase().includes('embed') ? 'embedding' : 'fast',
                  sizeGb: 0,
                  url: `https://huggingface.co/${repo.repo_id}/resolve/main/${filename}`,
                  embedding: filename.toLowerCase().includes('embed'),
                })}
                onRemove={onRemove ? (filename) => onRemove({
                  id: filename,
                  displayName: filename.replace(/\.gguf$/i, '').replace(/-/g, ' '),
                  description: `From ${repo.repo_id}`,
                  category: filename.toLowerCase().includes('embed') ? 'embedding' : 'fast',
                  sizeGb: 0,
                  embedding: filename.toLowerCase().includes('embed'),
                }) : undefined}
                hubColor={hubColor} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ─── HuggingFace GGUF repo card (expandable file list) ───────────────────────
function HFGgufRepoCard({
  repo,
  installedSet,
  onInstall,
  onRemove,
  hubColor,
}: {
  repo: HFGgufRepo
  installedSet: Set<string>
  onInstall: (filename: string) => void
  onRemove?: (filename: string) => void
  hubColor: string
}) {
  const [open, setOpen] = useState(false)
  const dl = repo.downloads >= 1000 ? `${(repo.downloads / 1000).toFixed(0)}k` : String(repo.downloads)

  return (
    <div className="rounded-xl border overflow-hidden transition-all"
      style={{ background: 'var(--bg-elevated)', borderColor: open ? hubColor + '40' : 'var(--border)' }}>
      <button className="w-full flex items-center gap-3 p-4 text-left" onClick={() => setOpen(o => !o)}>
        <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{ background: `${hubColor}18` }}>
          <HardDrive size={17} style={{ color: hubColor }} />
        </div>
        <div className="flex-1 min-w-0">
          <span className="font-mono text-sm font-medium truncate block" style={{ color: 'var(--text-primary)' }}>{repo.repo_id}</span>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {repo.gguf_files.length} GGUF file{repo.gguf_files.length !== 1 ? 's' : ''} · {dl} downloads
          </p>
        </div>
        {open ? <ChevronUp size={14} style={{ color: 'var(--text-muted)' }} /> : <ChevronDown size={14} style={{ color: 'var(--text-muted)' }} />}
      </button>

      {open && (
        <div className="border-t px-4 pb-3 space-y-1" style={{ borderColor: 'var(--border)' }}>
          {repo.gguf_files.map(file => {
            const inst = installedSet.has(file)
            return (
              <div key={file} className="flex items-center gap-2 py-1.5">
                <span className="flex-1 font-mono text-xs truncate" style={{ color: 'var(--text-secondary)' }}>{file}</span>
                {inst
                  ? <div className="flex items-center gap-1.5">
                      <button onClick={() => onInstall(file)}
                        className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg font-medium transition-all"
                        style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}
                        title="Re-download">
                        <RefreshCw size={10} /> Reinstall
                      </button>
                      {onRemove && (
                        <button onClick={() => onRemove(file)}
                          className="p-1 rounded-lg transition-all hover:bg-red-500/10 hover:text-red-400"
                          style={{ color: 'var(--text-muted)' }} title="Delete">
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  : <button onClick={() => onInstall(file)}
                      className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg font-medium"
                      style={{ background: hubColor, color: '#000' }}>
                      <Download size={10} /> Install
                    </button>
                }
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ─── Assign Function Modal ────────────────────────────────────────────────────
type AssignFn = 'chat' | 'embedding' | 'llm_correction' | 'text_correction'

function AssignFunctionModal({
  fn,
  installedList,
  embedInstalledList,
  localaiInstalledModels,
  llamacppInstalledFiles,
  currentSettings,
  onAssign,
  onClose,
}: {
  fn: AssignFn
  installedList: ModelMeta[]
  embedInstalledList: ModelMeta[]
  localaiInstalledModels: string[]
  llamacppInstalledFiles: string[]
  currentSettings: any
  onAssign: (backend: string, model: string) => Promise<void>
  onClose: () => void
}) {
  const [assigning, setAssigning] = useState<string | null>(null)

  const FN_LABEL: Record<AssignFn, string> = {
    chat: 'Chat & RAG',
    embedding: 'Embedding',
    llm_correction: 'LLM Correction',
    text_correction: 'Text Correction',
  }
  const FN_DESC: Record<AssignFn, string> = {
    chat: 'Primary chat model used for document Q&A and RAG.',
    embedding: 'Vector embedding model for indexing and retrieval.',
    llm_correction: 'Model used to correct OCR text during document ingestion.',
    text_correction: 'Model used to polish text in the Text Corrector tool.',
  }

  // Current assignment per function
  const current = {
    chat:            { backend: currentSettings.chat_backend || 'ollama',            model: currentSettings.default_model || '' },
    embedding:       { backend: currentSettings.embedding_backend || 'ollama',        model: currentSettings.embedding_model || '' },
    llm_correction:  { backend: currentSettings.correction_backend || 'ollama',       model: currentSettings.default_model || '' },
    text_correction: { backend: currentSettings.text_correction_backend || 'ollama',  model: currentSettings.text_correction_model || currentSettings.default_model || '' },
  }[fn]

  const handleAssign = async (backend: string, model: string) => {
    const key = `${backend}:${model}`
    setAssigning(key)
    try {
      await onAssign(backend, model)
    } finally {
      setAssigning(null)
    }
  }

  const chatModels   = installedList.filter(m => m.category !== 'embedding')
  const embedModels  = installedList.filter(m => m.category === 'embedding')

  type Section = { backend: string; label: string; color: string; note?: string; models: { id: string; label: string }[] }
  const sections: Section[] = []

  if (fn === 'embedding') {
    if (embedModels.length > 0) sections.push({ backend: 'ollama', label: 'Primary Ollama', color: '#34d399', models: embedModels.map(m => ({ id: m.name, label: m.display_name || m.name })) })
    if (embedInstalledList.length > 0) sections.push({ backend: 'embed_ollama', label: 'Embed Ollama', note: 'port 11435', color: '#60a5fa', models: embedInstalledList.map(m => ({ id: m.name, label: m.display_name || m.name })) })
    if (localaiInstalledModels.length > 0) sections.push({ backend: 'localai', label: 'LocalAI', color: '#f59e0b', models: localaiInstalledModels.map(id => ({ id, label: id })) })
    if (llamacppInstalledFiles.length > 0) sections.push({ backend: 'llamacpp', label: 'llama.cpp', color: '#fb923c', models: llamacppInstalledFiles.map(f => ({ id: f.replace('.gguf', ''), label: f.replace('.gguf', '') })) })
  } else {
    const ollamaModels = fn === 'llm_correction'
      ? [{ id: '__inherit__', label: `Inherit from Chat & RAG (${currentSettings.default_model || 'not set'})` }, ...chatModels.map(m => ({ id: m.name, label: m.display_name || m.name }))]
      : (chatModels.length > 0 ? chatModels : installedList).map(m => ({ id: m.name, label: m.display_name || m.name }))
    if (ollamaModels.length > 0) sections.push({ backend: 'ollama', label: 'Primary Ollama', color: '#34d399', models: ollamaModels })
    if (localaiInstalledModels.length > 0) sections.push({ backend: 'localai', label: 'LocalAI', color: '#f59e0b', models: localaiInstalledModels.map(id => ({ id, label: id })) })
    if (llamacppInstalledFiles.length > 0) sections.push({ backend: 'llamacpp', label: 'llama.cpp', color: '#fb923c', models: llamacppInstalledFiles.map(f => ({ id: f.replace('.gguf', ''), label: f.replace('.gguf', '') })) })
  }

  const isEmpty = sections.every(s => s.models.length === 0)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.75)' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-lg rounded-2xl elevated animate-slide-up flex flex-col" style={{ maxHeight: '82vh' }}>
        {/* Header */}
        <div className="flex items-start justify-between px-6 py-5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <div>
            <h3 className="font-semibold text-base" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
              Assign — {FN_LABEL[fn]}
            </h3>
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{FN_DESC[fn]}</p>
            {current.model && (
              <p className="text-xs mt-1.5 font-mono" style={{ color: 'var(--accent)' }}>
                Current: <span style={{ color: 'var(--text-secondary)' }}>{current.backend}</span> / {current.model}
              </p>
            )}
          </div>
          <button onClick={onClose} className="mt-0.5" style={{ color: 'var(--text-muted)' }}><X size={16} /></button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {isEmpty ? (
            <div className="text-center py-10">
              <Bot size={36} className="mx-auto mb-3 opacity-20" style={{ color: 'var(--text-muted)' }} />
              <p className="text-sm font-medium" style={{ color: 'var(--text-muted)' }}>No models installed yet</p>
              <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                Pull models from Ollama Hub, HuggingFace, LocalAI, or llama.cpp tabs first.
              </p>
            </div>
          ) : sections.map(sec => (
            <div key={sec.backend}>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-xs font-bold px-2 py-0.5 rounded-md"
                  style={{ background: `${sec.color}18`, color: sec.color }}>
                  {sec.label}
                </span>
                {sec.note && <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{sec.note}</span>}
                <span className="h-px flex-1" style={{ background: `${sec.color}20` }} />
              </div>
              <div className="space-y-1.5">
                {sec.models.map(m => {
                  const isCurrent = current.backend === sec.backend && current.model === m.id
                  const isAssigning = assigning === `${sec.backend}:${m.id}`
                  return (
                    <button key={m.id}
                      onClick={() => !isCurrent && !isAssigning && handleAssign(sec.backend, m.id)}
                      disabled={isAssigning}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left transition-all border"
                      style={isCurrent
                        ? { background: `${sec.color}12`, borderColor: `${sec.color}40`, color: 'var(--text-primary)' }
                        : { background: 'var(--bg-overlay)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-mono font-medium truncate">{m.label}</p>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {isCurrent && (
                          <span className="text-xs px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: `${sec.color}20`, color: sec.color }}>Active</span>
                        )}
                        {isAssigning
                          ? <Loader2 size={12} className="animate-spin" style={{ color: sec.color }} />
                          : !isCurrent && <span className="text-xs" style={{ color: 'var(--text-muted)' }}>Set →</span>
                        }
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="px-6 py-4 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button onClick={onClose} className="btn-ghost text-sm w-full">Close</button>
        </div>
      </div>
    </div>
  )
}

// ─── GGUF Hub Panel ───────────────────────────────────────────────────────────
function GgufHubPanel({
  catalog,
  installedIds,
  installStates,
  onInstall,
  onAssign,
  onRemove,
  hubColor,
}: {
  backend?: 'llamacpp' | 'localai'
  catalog: CatalogEntry[]
  installedIds: string[]
  installStates: Record<string, GgufInstallState>
  onInstall: (entry: CatalogEntry) => void
  onAssign: (entry: CatalogEntry, fn: AssignFn) => void
  onRemove?: (entry: CatalogEntry) => void
  hubColor: string
}) {
  const installedSet = new Set(installedIds)
  const embedding = catalog.filter(e => e.embedding)
  const chat = catalog.filter(e => !e.embedding)

  const section = (title: string, entries: CatalogEntry[]) => (
    <div>
      <p className="text-xs font-semibold uppercase tracking-widest mb-3"
        style={{ color: 'var(--text-muted)' }}>{title}</p>
      <div className="space-y-3">
        {entries.map(entry => (
          <GgufInstallCard
            key={entry.id}
            entry={entry}
            installed={installedSet.has(entry.id)}
            state={installStates[entry.id]}
            onInstall={onInstall}
            onAssign={fn => onAssign(entry, fn)}
            onRemove={onRemove}
            hubColor={hubColor}
          />
        ))}
      </div>
    </div>
  )

  return (
    <div className="space-y-6">
      {embedding.length > 0 && section('Embedding Models', embedding)}
      {chat.length > 0 && section('Chat Models', chat)}
    </div>
  )
}

// ─── Custom Pull Modal ────────────────────────────────────────────────────────
function CustomPullModal({ onPull, onClose }: { onPull: (name: string) => void; onClose: () => void; activeHub: HubTab }) {
  const [value, setValue] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(value.trim()), 400)
    return () => clearTimeout(t)
  }, [value])

  const { data: ollamaResults = [], isFetching: ollamaFetching } = useQuery(
    ['pull-search-ollama', debouncedQuery],
    () => api.get('/models/hub/ollama', { params: { query: debouncedQuery, limit: 6 } }).then(r => r.data.models as ModelMeta[]),
    { enabled: debouncedQuery.length >= 2, keepPreviousData: true, staleTime: 30000 }
  )

  const { data: hfResults = [], isFetching: hfFetching } = useQuery(
    ['pull-search-hf', debouncedQuery],
    () => api.get('/models/hub/huggingface', { params: { query: debouncedQuery, limit: 6 } }).then(r => r.data.models as ModelMeta[]),
    { enabled: debouncedQuery.length >= 2, keepPreviousData: true, staleTime: 30000 }
  )

  const isSearching = (ollamaFetching || hfFetching) && debouncedQuery.length >= 2
  const hasResults = debouncedQuery.length >= 2 && (ollamaResults.length > 0 || hfResults.length > 0)
  const noResults = debouncedQuery.length >= 2 && !isSearching && ollamaResults.length === 0 && hfResults.length === 0

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.7)' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-lg rounded-2xl elevated animate-slide-up">
        <div className="flex items-center justify-between px-6 py-4 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}>
          <h3 className="font-semibold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Pull a Model
          </h3>
          <button onClick={onClose} style={{ color: 'var(--text-muted)' }}><X size={16} /></button>
        </div>

        <div className="p-6 space-y-4">
          {/* Search / name input */}
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }} />
            {isSearching && (
              <Loader2 size={14} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin"
                style={{ color: 'var(--text-muted)' }} />
            )}
            <input
              className="input-field font-mono text-sm pl-9 pr-9"
              placeholder="Search or type a model name (e.g. llama3.2, hf.co/user/model)"
              value={value}
              onChange={e => setValue(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && value.trim() && (onPull(value.trim()), onClose())}
              autoFocus
            />
          </div>

          {/* Live search results */}
          {hasResults && (
            <div className="rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)', maxHeight: '280px', overflowY: 'auto' }}>
              {ollamaResults.length > 0 && (
                <>
                  <div className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5 sticky top-0"
                    style={{ background: 'var(--bg-overlay)', color: '#34d399', zIndex: 1 }}>
                    <Package size={10} /> Ollama Hub
                  </div>
                  {ollamaResults.map(m => (
                    <button key={m.name}
                      className="w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors border-b"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.04)')}
                      onMouseLeave={e => (e.currentTarget.style.background = '')}
                      onClick={() => setValue(m.name)}>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-mono font-medium truncate" style={{ color: 'var(--text-primary)' }}>{m.name}</p>
                        {m.description && <p className="text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>{m.description}</p>}
                      </div>
                      {m.size_gb > 0 && <span className="text-xs flex-shrink-0" style={{ color: 'var(--text-muted)' }}>{formatSize(m.size_gb)}</span>}
                    </button>
                  ))}
                </>
              )}
              {hfResults.length > 0 && (
                <>
                  <div className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5 sticky top-0"
                    style={{ background: 'var(--bg-overlay)', color: '#f59e0b', zIndex: 1 }}>
                    <Database size={10} /> HuggingFace
                  </div>
                  {hfResults.map(m => (
                    <button key={m.name}
                      className="w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors border-b last:border-0"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.04)')}
                      onMouseLeave={e => (e.currentTarget.style.background = '')}
                      onClick={() => setValue(m.name)}>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-mono font-medium truncate" style={{ color: 'var(--text-primary)' }}>{m.name}</p>
                        {m.description && <p className="text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>{m.description}</p>}
                      </div>
                      {m.size_gb > 0 && <span className="text-xs flex-shrink-0" style={{ color: 'var(--text-muted)' }}>{formatSize(m.size_gb)}</span>}
                    </button>
                  ))}
                </>
              )}
            </div>
          )}

          {noResults && (
            <p className="text-xs text-center py-2" style={{ color: 'var(--text-muted)' }}>
              No models found — you can still pull by typing the full model name above
            </p>
          )}

          {/* Static examples when not searching */}
          {debouncedQuery.length < 2 && (
            <div className="text-xs space-y-3 p-3 rounded-lg" style={{ background: 'var(--bg-overlay)' }}>
              <p className="font-medium" style={{ color: 'var(--text-secondary)' }}>Quick examples:</p>
              <div>
                <p className="mb-1 flex items-center gap-1" style={{ color: '#34d399' }}>
                  <Package size={9} /> Ollama
                </p>
                {['llama3.2', 'codellama:13b', 'mistral:7b'].map(ex => (
                  <div key={ex} className="cursor-pointer font-mono hover:text-white transition-colors pl-4 py-0.5 truncate"
                    style={{ color: 'var(--text-muted)' }} onClick={() => setValue(ex)}>{ex}</div>
                ))}
              </div>
              <div>
                <p className="mb-1 flex items-center gap-1" style={{ color: '#f59e0b' }}>
                  <Database size={9} /> HuggingFace
                </p>
                {[
                  'hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M',
                  'hf.co/bartowski/Mistral-7B-Instruct-v0.3-GGUF:Q4_K_M',
                ].map(ex => (
                  <div key={ex} className="cursor-pointer font-mono hover:text-white transition-colors pl-4 py-0.5 truncate"
                    style={{ color: 'var(--text-muted)' }} onClick={() => setValue(ex)}>{ex}</div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-6 py-4 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button onClick={onClose} className="btn-ghost text-sm">Cancel</button>
          <button
            onClick={() => { if (value.trim()) { onPull(value.trim()); onClose() } }}
            disabled={!value.trim()}
            className="btn-primary flex items-center gap-2 text-sm">
            <Download size={14} /> Pull Model
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function ModelsPage() {
  const [activeHub, setActiveHub] = useState<HubTab>('ollama')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [page, setPage] = useState(1)
  const listTopRef = useRef<HTMLDivElement>(null)
  useEffect(() => setPage(1), [activeHub, search, categoryFilter])
  const [showCustom, setShowCustom] = useState(false)
  const [pullTarget, setPullTarget] = useState<'chat' | 'embedding'>('chat')
  
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 400)
    return () => clearTimeout(t)
  }, [search])
  const [pullStates, setPullStates] = useState<PullState>({})
  const [savingModelConfig, setSavingModelConfig] = useState(false)
  const [vllmStatus, setVllmStatus] = useState<{ running: boolean; models: string[]; host: string; error?: string } | null>(null)
  const [checkingVllm, setCheckingVllm] = useState(false)
  // GGUF install state (llamacpp + localai)
  const [ggufInstallStates, setGgufInstallStates] = useState<Record<string, GgufInstallState>>({})
  const ggufPollRefs = useRef<Record<string, number>>({})
  const user = useAuthStore(s => s.user)
  const token = useAuthStore(s => s.accessToken)
  const { settings, setSettings } = useSettingsStore()
  const qc = useQueryClient()
  const BASE_URL = (import.meta.env.VITE_API_URL as string) || ''

  const { data: installed = [], refetch: refetchInstalled, isLoading: loadingInstalled } =
    useQuery(['models-installed'], () => api.get('/models/installed').then(r => r.data.models as ModelMeta[]))

  const { data: embedInstalledData, refetch: refetchEmbedInstalled } =
    useQuery(['models-installed-embed'], () => api.get('/models/installed/embed').then(r => r.data as { models: ModelMeta[]; count: number; available: boolean }), { staleTime: 30000, retry: false })
  const embedInstalledList: ModelMeta[] = embedInstalledData?.models ?? []
  const embedOllamaAvailable = embedInstalledData?.available ?? false

  const { data: functionAssignments } =
    useQuery(['models-functions'], () => api.get('/models/functions').then(r => r.data), { staleTime: 10000, retry: false })

  const { data: ollamaModels = [], isLoading: loadingOllama } =
    useQuery(['models-hub', 'ollama', debouncedSearch], () =>
      api.get(`/models/hub/ollama?query=${encodeURIComponent(debouncedSearch)}&limit=2000`).then(r => r.data.models as ModelMeta[]),
      { keepPreviousData: true })

  const { data: hfModels = [], isLoading: loadingHF } =
    useQuery(['models-hub', 'huggingface', debouncedSearch], () =>
      api.get(`/models/hub/huggingface?query=${encodeURIComponent(debouncedSearch)}&limit=100`).then(r => r.data.models as ModelMeta[]),
      { keepPreviousData: true })

  // Model status for llamacpp / localai
  const { data: ggufStatus, refetch: refetchGgufStatus } = useQuery(
    ['gguf-model-status'],
    () => settingsApi.getModelStatus().then((r: { data: { llamacpp: { installed_files: string[] }; localai: { models: string[]; sizes?: Record<string, number> } } }) => r.data),
    { staleTime: 10000, retry: false }
  )
  const llamacppInstalledFiles: string[] = ggufStatus?.llamacpp?.installed_files ?? []
  const localaiInstalledModels: string[] = ggufStatus?.localai?.models ?? []
  const localaiSizes: Record<string, number> = ggufStatus?.localai?.sizes ?? {}

  const installedList = installed as ModelMeta[]
  const installedNames = new Set(installedList.map(m => m.name))

  const markInstalled = (models: ModelMeta[]) =>
    models.map(m => ({
      ...m,
      // exact size only: qwen3:8b does not count as qwen3:14b
      installed: installedNames.has(m.name) || installedNames.has(`${m.name}:latest`),
    }))

  const chatModels = installedList.filter(m => m.category !== 'embedding')
  const embeddingModels = installedList.filter(m => m.category === 'embedding')

  const chatBackend = (settings.chat_backend || 'ollama') as string
  const embedBackend = (settings.embedding_backend || 'ollama') as string
  const chatBackendModel = getBackendModel(settings, chatBackend, 'chat')
  const embedBackendModel = getBackendModel(settings, embedBackend, 'embed')

  const currentDefaultModel = settings.default_model || ''
  const currentEmbeddingModel = settings.embedding_model || ''

  const defaultModelOptions = [...chatModels]
  if (currentDefaultModel && !defaultModelOptions.some(m => m.name === currentDefaultModel)) {
    defaultModelOptions.unshift({
      name: currentDefaultModel,
      display_name: currentDefaultModel,
      description: 'Current runtime model',
      size_gb: 0,
      category: 'other',
      tags: [],
      recommended_for: [],
      context_length: null,
      installed: false,
    })
  }

  const embeddingModelOptions = [...embeddingModels]
  if (currentEmbeddingModel && !embeddingModelOptions.some(m => m.name === currentEmbeddingModel)) {
    embeddingModelOptions.unshift({
      name: currentEmbeddingModel,
      display_name: currentEmbeddingModel,
      description: 'Current embedding model',
      size_gb: 0,
      category: 'embedding',
      tags: [],
      recommended_for: [],
      context_length: null,
      installed: false,
    })
  }

  const { data: rerankerData } = useQuery(
    ['models-reranker'],
    () => api.get('/models/reranker').then(r => r.data as { models: ModelMeta[]; active: string }),
    { staleTime: 60000 }
  )
  const rerankerModels = rerankerData?.models ?? []
  const activeReranker = rerankerData?.active ?? ''

  type ModelConfig = {
    default_model: string
    embedding_model: string
    reranker_model: string
    chunk_size: number
    chunk_overlap: number
    chunking_strategy: string
    llm_context_size: number
    system_prompt: string
    embed_context_length: number | null
    reranker_context_length: number | null
    text_correction_model: string
  }

  const [modelConfig, setModelConfig] = useState<ModelConfig>({
    default_model: currentDefaultModel,
    embedding_model: currentEmbeddingModel,
    reranker_model: (settings as any).reranker_model || '',
    chunk_size: settings.chunk_size || 1000,
    chunk_overlap: settings.chunk_overlap || 200,
    chunking_strategy: (settings as any).chunking_strategy || 'recursive',
    llm_context_size: (settings as any).llm_context_size || 8192,
    system_prompt: (settings as any).system_prompt || '',
    embed_context_length: (settings as any).embed_context_length ?? null,
    reranker_context_length: (settings as any).reranker_context_length ?? null,
    text_correction_model: (settings as any).text_correction_model || '',
  })

  useEffect(() => {
    setModelConfig({
      default_model: settings.default_model || chatModels[0]?.name || '',
      embedding_model: settings.embedding_model || embeddingModels[0]?.name || '',
      reranker_model: (settings as any).reranker_model || activeReranker || '',
      chunk_size: settings.chunk_size || 1000,
      chunk_overlap: settings.chunk_overlap || 200,
      chunking_strategy: (settings as any).chunking_strategy || 'recursive',
      llm_context_size: (settings as any).llm_context_size || 8192,
      system_prompt: (settings as any).system_prompt || '',
      embed_context_length: (settings as any).embed_context_length ?? null,
      reranker_context_length: (settings as any).reranker_context_length ?? null,
      text_correction_model: (settings as any).text_correction_model || '',
    })
  }, [settings, installedList.length, activeReranker])

  // Recommended settings for the models currently chosen in the form
  const embedModelName = embedBackend === 'ollama' ? modelConfig.embedding_model : embedBackendModel
  const chatModelName = chatBackend === 'ollama' ? modelConfig.default_model : chatBackendModel
  const { data: embedDefaults, isError: embedDefaultsFailed, refetch: refetchEmbedDefaults } = useQuery({
    ...modelDefaultsQuery(embedModelName, embedBackend, 'embedding'), enabled: !!embedModelName,
  })
  const { data: chatDefaults, isError: chatDefaultsFailed, refetch: refetchChatDefaults } = useQuery({
    ...modelDefaultsQuery(chatModelName, chatBackend, 'chat'), enabled: !!chatModelName,
  })
  const embedMaxChunkSize = embedDefaults?.max_chunk_size ?? null
  const rerankerMax = rerankerModels.find(m => m.name === modelConfig.reranker_model)?.context_length ?? null

  const recommended: Partial<ModelConfig> = {
    ...(embedDefaults && {
      chunk_size: embedDefaults.chunk_size,
      chunk_overlap: embedDefaults.chunk_overlap,
      embed_context_length: embedDefaults.context_length,
    }),
    ...(chatDefaults?.llm_context_size && { llm_context_size: chatDefaults.llm_context_size }),
    ...(rerankerMax && { reranker_context_length: rerankerMax }),
  }
  const differsFromRecommended = (Object.keys(recommended) as (keyof ModelConfig)[])
    .some(key => modelConfig[key] !== null && modelConfig[key] !== recommended[key])

  // Choosing a model fills in the settings that suit it; nothing is saved yet
  const handleDefaultModelChange = async (modelName: string) => {
    setModelConfig(c => ({ ...c, default_model: modelName }))
    if (!modelName) return
    try {
      const d = await qc.fetchQuery(modelDefaultsQuery(modelName, 'ollama', 'chat'))
      const size = d.llm_context_size
      if (size) setModelConfig(c => c.default_model === modelName ? { ...c, llm_context_size: size } : c)
    } catch { /* keep current */ }
  }

  const handleEmbeddingModelChange = async (modelName: string) => {
    // The previous model's limit must not be saved with the new model
    setModelConfig(c => ({ ...c, embedding_model: modelName, embed_context_length: null }))
    if (!modelName) return
    try {
      const d = await qc.fetchQuery(modelDefaultsQuery(modelName, 'ollama', 'embedding'))
      setModelConfig(c => c.embedding_model !== modelName ? c : {
        ...c,
        chunk_size: d.chunk_size,
        chunk_overlap: d.chunk_overlap,
        embed_context_length: d.context_length,
      })
    } catch { /* keep current */ }
  }

  // ── Function assignment state & helpers ─────────────────────────────────────
  const [assignModalTarget, setAssignModalTarget] = useState<AssignFn | null>(null)

  const assignModelToFunction = async (backend: string, model: string, fn: AssignFn) => {
    const b = backend === 'embed_ollama' ? 'ollama' : backend
    const updates: Record<string, unknown> = {}
    if (fn === 'chat') {
      updates.chat_backend = b
      if (b === 'ollama') updates.default_model = model
      else if (b === 'localai') updates.localai_chat_model = model
      else if (b === 'llamacpp') updates.llamacpp_chat_model = model
      else if (b === 'vllm') updates.vllm_chat_model = model
    } else if (fn === 'embedding') {
      updates.embedding_backend = b
      if (b === 'ollama') updates.embedding_model = model
      else if (b === 'localai') updates.localai_embedding_model = model
      else if (b === 'llamacpp') updates.llamacpp_embedding_model = model
      else if (b === 'vllm') updates.vllm_embedding_model = model
    } else if (fn === 'llm_correction') {
      updates.correction_backend = b
      if (b === 'ollama' && model !== '__inherit__') updates.default_model = model
      else if (b === 'localai') updates.localai_chat_model = model
      else if (b === 'llamacpp') updates.llamacpp_chat_model = model
    } else if (fn === 'text_correction') {
      updates.text_correction_backend = b
      if (b === 'ollama') updates.text_correction_model = model
      else if (b === 'localai') updates.localai_chat_model = model
      else if (b === 'llamacpp') updates.llamacpp_chat_model = model
    }
    // A newly assigned model also gets the settings that suit it
    const isEmbedding = fn === 'embedding'
    const unchanged = isEmbedding
      ? b === embedBackend && model === (b === 'ollama' ? settings.embedding_model : embedBackendModel)
      : b === chatBackend && model === (b === 'ollama' ? settings.default_model : chatBackendModel)
    if ((isEmbedding || fn === 'chat') && !unchanged) {
      try {
        const d = await qc.fetchQuery(modelDefaultsQuery(model, b, isEmbedding ? 'embedding' : 'chat'))
        if (isEmbedding) {
          updates.chunk_size = d.chunk_size
          updates.chunk_overlap = d.chunk_overlap
          if (d.context_length) updates.embed_context_length = d.context_length
        } else if (d.llm_context_size) {
          updates.llm_context_size = d.llm_context_size
        }
      } catch { /* keep the current settings */ }
    }
    const res = await settingsApi.update(updates)
    setSettings(res.data)
    qc.invalidateQueries(['models-functions'])
  }

  const handleGgufAssign = (entry: CatalogEntry, fn: AssignFn, backendType: 'localai' | 'llamacpp') => {
    assignModelToFunction(backendType, entry.id, fn)
      .then(() => toast.success(`${entry.displayName} assigned to ${fn.replace(/_/g, ' ')}!`))
      .catch((err: any) => toast.error(err?.response?.data?.detail || 'Assignment failed'))
  }

  // ── GGUF install handler (llamacpp + localai) ────────────────────────────────
  const handleGgufInstall = async (entry: CatalogEntry, backend: 'llamacpp' | 'localai') => {
    const key = `${backend}:${entry.id}`
    const upd = (s: GgufInstallState) =>
      setGgufInstallStates((prev: Record<string, GgufInstallState>) => ({ ...prev, [key]: s }))

    upd({ status: 'downloading', progress: 0 })

    try {
      const res = await settingsApi.installModel({
        backend,
        model: entry.id,
        url: entry.url,
        embedding: entry.embedding ?? false,
      })
      const taskId: string = res.data.task_id

      // Poll every 2s until done or error
      const poll = window.setInterval(async () => {
        try {
          const job = await settingsApi.getInstallJob(taskId)
          const { status, progress, error } = job.data
          if (status === 'done') {
            window.clearInterval(poll)
            delete ggufPollRefs.current[key]
            upd({ status: 'done', progress: 100 })
            toast.success(`${entry.displayName} installed!`)
            refetchGgufStatus()
          } else if (status === 'error') {
            window.clearInterval(poll)
            delete ggufPollRefs.current[key]
            upd({ status: 'error', progress: 0, error })
            toast.error(`Install failed: ${error}`)
          } else {
            upd({ status: 'downloading', progress: progress ?? 0 })
          }
        } catch (_) { /* transient */ }
      }, 2000)

      ggufPollRefs.current[key] = poll
    } catch (err: any) {
      upd({ status: 'error', progress: 0, error: err?.response?.data?.detail || err.message })
      toast.error(`Failed to start install: ${entry.displayName}`)
    }
  }

  const sourceMap: Record<HubTab, ModelMeta[]> = {
    ollama: markInstalled(ollamaModels).filter(m => !m.installed),
    huggingface: markInstalled(hfModels).filter(m => !m.installed),
    installed: installedList,
    vllm: [],
    localai: [],
    llamacpp: [],
  }

  const isGgufTab = activeHub === 'localai' || activeHub === 'llamacpp'
  const activeModels: ModelMeta[] = (activeHub === 'vllm' || isGgufTab) ? [] : sourceMap[activeHub as Exclude<HubTab, 'vllm' | 'localai' | 'llamacpp'>]
  const filtered = activeModels.filter((m: ModelMeta) => {
    const matchCat = categoryFilter === 'all' || m.category === categoryFilter
    const text = `${m.name} ${m.display_name} ${m.description}`.toLowerCase()
    const matchSearch = search.toLowerCase().split(/\s+/).every(word => text.includes(word))
    return matchCat && matchSearch
  })

  // Ollama and HuggingFace lists: ten models per page, each with all its sizes
  const families = groupIntoFamilies(filtered)
  const pageCount = Math.max(1, Math.ceil(families.length / MODELS_PER_PAGE))
  const currentPage = Math.min(page, pageCount)   // the list may have become shorter
  const pageStart = (currentPage - 1) * MODELS_PER_PAGE
  const changePage = (n: number) => {
    setPage(n)
    listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const isLoading = activeHub === 'ollama' ? loadingOllama
    : activeHub === 'huggingface' ? loadingHF
    : (activeHub === 'vllm' || isGgufTab) ? false
    : loadingInstalled

  const handlePull = async (modelName: string, target: 'chat' | 'embedding' = pullTarget) => {
    setPullStates(prev => ({
      ...prev,
      [modelName]: { pulling: true, percent: 0, status: 'Starting…' },
    }))

    try {
      const response = await fetch(`${BASE_URL}/models/pull?model_name=${encodeURIComponent(modelName)}&target=${target}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })

      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const reader = response.body!.getReader()
      const decoder = new TextDecoder()

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const text = decoder.decode(value)
        for (const line of text.split('\n')) {
          if (!line.startsWith('data: ')) continue
          try {
            const data = JSON.parse(line.slice(6))
            if (data.type === 'progress') {
              setPullStates(prev => ({
                ...prev,
                [modelName]: { pulling: !data.done, percent: data.percent || 0, status: data.status || '', done: data.done },
              }))
              if (data.done) {
                toast.success(`${modelName} installed!${target === 'embedding' ? ' (Embed Ollama)' : ''}`)
                refetchInstalled()
                if (target === 'embedding') refetchEmbedInstalled()
                qc.invalidateQueries(['models-recommended'])
              }
            } else if (data.type === 'error') {
              setPullStates(prev => ({
                ...prev,
                [modelName]: { pulling: false, percent: 0, status: 'Error', error: data.message },
              }))
              toast.error(`Failed: ${data.message}`)
            }
          } catch { /* skip */ }
        }
      }
    } catch (err: any) {
      setPullStates(prev => ({
        ...prev,
        [modelName]: { pulling: false, percent: 0, status: 'Error', error: err.message },
      }))
      toast.error(`Failed to pull ${modelName}`)
    }
  }

  const handleDelete = async (modelName: string) => {
    if (!confirm(`Delete "${modelName}"? It will need to be re-downloaded.`)) return
    try {
      await api.delete(`/models/delete/${encodeURIComponent(modelName)}`)
      toast.success(`${modelName} deleted`)
      refetchInstalled()
      qc.invalidateQueries(['models-recommended'])
    } catch {
      toast.error('Failed to delete model')
    }
  }

  const handleEmbedDelete = async (modelName: string) => {
    if (!confirm(`Delete "${modelName}" from Embed Ollama? It will need to be re-downloaded.`)) return
    try {
      await api.delete(`/models/delete/${encodeURIComponent(modelName)}`, { params: { target: 'embedding' } })
      toast.success(`${modelName} deleted`)
      refetchEmbedInstalled()
    } catch {
      toast.error('Failed to delete embed model')
    }
  }

  const handleGgufRemove = async (entry: CatalogEntry, backend: 'localai' | 'llamacpp') => {
    if (!confirm(`Remove "${entry.displayName}"? The model files will be deleted.`)) return
    try {
      await api.delete('/settings/delete-gguf', { params: { backend, model: entry.id } })
      toast.success(`${entry.displayName} removed`)
      refetchGgufStatus()
    } catch {
      toast.error('Failed to remove model')
    }
  }

  const totalSizeGb = installedList.reduce((s, m) => s + (m.size_gb || 0), 0)
  const hubCfg = HUB_CONFIG[activeHub]

  const checkVllmStatus = async () => {
    setCheckingVllm(true)
    try {
      const res = await vllmApi.status()
      setVllmStatus(res.data)
    } catch {
      setVllmStatus({ running: false, models: [], host: settings.vllm_host || '', error: 'Request failed' })
    } finally {
      setCheckingVllm(false)
    }
  }

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6 animate-fade-in">
      {showCustom && <CustomPullModal onPull={handlePull} onClose={() => setShowCustom(false)} activeHub={activeHub} />}

      {assignModalTarget && (
        <AssignFunctionModal
          fn={assignModalTarget}
          installedList={installedList}
          embedInstalledList={embedInstalledList}
          localaiInstalledModels={localaiInstalledModels}
          llamacppInstalledFiles={llamacppInstalledFiles}
          currentSettings={settings}
          onAssign={async (backend, model) => {
            await assignModelToFunction(backend, model, assignModalTarget)
            toast.success('Model assigned!')
            setAssignModalTarget(null)
          }}
          onClose={() => setAssignModalTarget(null)}
        />
      )}

      {/* Header */}
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] mb-2" style={{ color: 'var(--accent)' }}>
            Open Source Hub
          </p>
          <h1 className="text-2xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Model Manager
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
            {installedList.length} model{installedList.length !== 1 ? 's' : ''} installed · {totalSizeGb.toFixed(1)} GB used
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => refetchInstalled()} className="btn-ghost flex items-center gap-1.5 text-sm">
            <RefreshCw size={14} /> Refresh
          </button>
          <button onClick={() => setShowCustom(true)} className="btn-primary flex items-center gap-1.5 text-sm">
            <Download size={14} /> Pull Custom
          </button>
        </div>
      </div>

      {/* ── Function Assignment Cards ─────────────────────────────────────── */}
      <div className="rounded-xl p-5 border" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
        <p className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>AI Function Assignment</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {(([
            {
              fn: 'chat' as AssignFn,
              label: 'Chat & RAG',
              icon: '💬',
              backend: functionAssignments?.chat?.backend || chatBackend,
              model: functionAssignments?.chat?.model || (chatBackend === 'ollama' ? settings.default_model : chatBackendModel),
              color: '#34d399',
              note: undefined as string | undefined,
              enabled: undefined as boolean | undefined,
            },
            {
              fn: 'embedding' as AssignFn,
              label: 'Embedding',
              icon: '🔢',
              backend: functionAssignments?.embedding?.backend || embedBackend,
              model: functionAssignments?.embedding?.model || (embedBackend === 'ollama' ? settings.embedding_model : embedBackendModel),
              color: '#60a5fa',
              note: (embedOllamaAvailable && (functionAssignments?.embedding?.backend || embedBackend) === 'ollama') ? 'Embed Ollama' : undefined as string | undefined,
              enabled: undefined as boolean | undefined,
            },
            {
              fn: 'llm_correction' as AssignFn,
              label: 'LLM Correction',
              icon: '🔧',
              backend: functionAssignments?.llm_correction?.backend || (settings as any).correction_backend || 'ollama',
              model: functionAssignments?.llm_correction?.model || '',
              color: '#f59e0b',
              note: undefined as string | undefined,
              enabled: (functionAssignments?.llm_correction?.enabled ?? (settings as any).llm_correction_enabled ?? false) as boolean | undefined,
            },
            {
              fn: 'text_correction' as AssignFn,
              label: 'Text Correction',
              icon: '✏️',
              backend: functionAssignments?.text_correction?.backend || (settings as any).text_correction_backend || 'ollama',
              model: functionAssignments?.text_correction?.model || (settings as any).text_correction_model || '',
              color: '#a78bfa',
              note: undefined as string | undefined,
              enabled: (functionAssignments?.text_correction?.enabled ?? (settings as any).text_correction_enabled ?? false) as boolean | undefined,
            },
          ])).map(fn => {
            const bdCfg = BACKEND_DISPLAY[fn.backend] || { label: fn.backend, color: '#9ca3af' }
            return (
              <button key={fn.label} onClick={() => setAssignModalTarget(fn.fn)}
                className="rounded-xl p-4 border flex flex-col gap-2 text-left transition-all hover:scale-[1.02]"
                style={{ background: 'var(--bg-overlay)', borderColor: 'var(--border-subtle)', cursor: 'pointer' }}
                title={`Click to assign a model to ${fn.label}`}>
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    {fn.icon} {fn.label}
                  </p>
                  {fn.enabled !== undefined && (
                    <span className="text-xs px-1.5 py-0.5 rounded-full"
                      style={fn.enabled
                        ? { background: 'rgba(52,211,153,0.15)', color: '#34d399' }
                        : { background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}>
                      {fn.enabled ? 'On' : 'Off'}
                    </span>
                  )}
                </div>
                <div>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold"
                    style={{ background: `${bdCfg.color}18`, color: bdCfg.color, border: `1px solid ${bdCfg.color}30` }}>
                    {bdCfg.label}
                    {fn.note && <span className="ml-1 opacity-70">· {fn.note}</span>}
                  </span>
                </div>
                <p className="text-xs font-mono truncate" style={{ color: fn.model ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                  {fn.model || 'not set'}
                </p>
                <p className="text-xs" style={{ color: 'var(--accent)', opacity: 0.7 }}>Click to reassign →</p>
              </button>
            )
          })}
        </div>
        <p className="text-xs mt-3" style={{ color: 'var(--text-muted)' }}>
          Configure backends in <strong style={{ color: 'var(--text-secondary)' }}>Admin → AI Backends</strong>. Set models in the Runtime configuration below.
        </p>
      </div>

      {/* Active configuration summary — read-only for all users */}
      <div className="rounded-xl p-5 border" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
        <p className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>Active configuration</p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3">
          {/* Chat model — shows effective model + which backend serves it */}
          <div>
            <p className="text-xs mb-0.5" style={{ color: 'var(--text-muted)' }}>Chat model</p>
            <div className="flex items-center gap-1.5 flex-wrap">
              <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                {chatBackend === 'ollama' ? (settings.default_model || '—') : (chatBackendModel || '—')}
              </p>
              <BackendTag backend={chatBackend} />
            </div>
          </div>
          {/* Embedding model — shows effective model + which backend serves it */}
          <div>
            <p className="text-xs mb-0.5" style={{ color: 'var(--text-muted)' }}>Embedding model</p>
            <div className="flex items-center gap-1.5 flex-wrap">
              <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                {embedBackend === 'ollama' ? (settings.embedding_model || '—') : (embedBackendModel || '—')}
              </p>
              <BackendTag backend={embedBackend} />
            </div>
          </div>
          {[
            { label: 'Reranker model',   value: (settings as any).reranker_model || activeReranker || '—' },
            { label: 'Chunk size',       value: settings.chunk_size      ?? '—' },
            { label: 'Chunk overlap',    value: settings.chunk_overlap   ?? '—' },
            { label: 'Chunk strategy',   value: (settings as any).chunking_strategy || 'recursive' },
            { label: 'Context size',     value: (settings as any).llm_context_size  || 8192 },
            { label: 'Embed ctx length', value: (settings as any).embed_context_length   ?? 'auto' },
            { label: 'Reranker ctx len', value: (settings as any).reranker_context_length ?? 'auto' },
          ].map(({ label, value }) => (
            <div key={label}>
              <p className="text-xs mb-0.5" style={{ color: 'var(--text-muted)' }}>{label}</p>
              <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>{String(value)}</p>
            </div>
          ))}
        </div>
        {(settings as any).system_prompt && (
          <div className="mt-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <p className="text-xs mb-1" style={{ color: 'var(--text-muted)' }}>System prompt</p>
            <p className="text-xs font-mono leading-relaxed" style={{
              color: 'var(--text-secondary)',
              display: '-webkit-box',
              WebkitLineClamp: 3,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}>
              {(settings as any).system_prompt}
            </p>
          </div>
        )}
        {!(settings as any).system_prompt && (
          <div className="mt-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <p className="text-xs mb-1" style={{ color: 'var(--text-muted)' }}>System prompt</p>
            <p className="text-xs italic" style={{ color: 'var(--text-muted)' }}>Using built-in default</p>
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.4fr_0.9fr]">
        <div className="rounded-xl p-5 border" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between mb-4 gap-3">
            <div>
              <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Runtime model configuration</p>
              <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
                Choose the default chat model and embedding model. Reindexing is only triggered when the embedding model or chunking settings actually change.
              </p>
            </div>
          </div>

          <div className="grid gap-4">
            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Chat &amp; RAG model
                <BackendTag backend={chatBackend} />
              </label>
              {chatBackend === 'ollama' ? (
                <select className="input-field w-full text-sm"
                  value={modelConfig.default_model}
                  onChange={e => handleDefaultModelChange(e.target.value)}>
                  <option value="">Select a chat model</option>
                  {defaultModelOptions.map(model => (
                    <option key={model.name} value={model.name}>{model.display_name} ({model.name})</option>
                  ))}
                </select>
              ) : (
                <NonOllamaModelInfo model={chatBackendModel} backend={chatBackend} />
              )}
            </div>
            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Embedding model
                <BackendTag backend={embedBackend} />
                {embedOllamaAvailable && embedBackend === 'ollama' && (
                  <span className="text-xs font-normal" style={{ color: 'var(--text-muted)' }}>· Embed Ollama</span>
                )}
              </label>
              {embedBackend === 'ollama' ? (
                <>
                  <select className="input-field w-full text-sm"
                    value={modelConfig.embedding_model}
                    onChange={e => handleEmbeddingModelChange(e.target.value)}>
                    <option value="">Select an embedding model</option>
                    {embeddingModelOptions.map(model => (
                      <option key={model.name} value={model.name}>{model.display_name} ({model.name})</option>
                    ))}
                    {embedInstalledList.length > 0 && (
                      <optgroup label="── Embed Ollama ──">
                        {embedInstalledList.map(model => (
                          <option key={`embed:${model.name}`} value={model.name}>{model.display_name} ({model.name}) [Embed]</option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  {embedMaxChunkSize && (
                    <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                      Max chunk size for this model: <strong style={{ color: 'var(--accent)' }}>{embedMaxChunkSize}</strong> tokens
                    </p>
                  )}
                </>
              ) : (
                <NonOllamaModelInfo model={embedBackendModel} backend={embedBackend} />
              )}
            </div>
            {/* LLM Correction model — only meaningful when correction_backend is ollama */}
            {((settings as any).correction_backend || 'ollama') === 'ollama' && (
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  LLM Correction model
                  <BackendTag backend={(settings as any).correction_backend || 'ollama'} />
                  <span className="text-xs font-normal opacity-60">(uses Chat &amp; RAG model when set to Ollama)</span>
                </label>
                <div className="rounded-lg px-3 py-2.5 flex items-center gap-2"
                  style={{ background: 'var(--bg-overlay)', border: '1px solid rgba(245,158,11,0.2)' }}>
                  <p className="text-sm font-mono flex-1 truncate" style={{ color: modelConfig.default_model ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                    {modelConfig.default_model || 'Select Chat & RAG model above'}
                  </p>
                  <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: 'rgba(245,158,11,0.12)', color: '#f59e0b' }}>
                    inherited
                  </span>
                </div>
              </div>
            )}
            {((settings as any).correction_backend || 'ollama') !== 'ollama' && (
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  LLM Correction model
                  <BackendTag backend={(settings as any).correction_backend || 'ollama'} />
                </label>
                <NonOllamaModelInfo
                  model={getBackendModel(settings, (settings as any).correction_backend || 'ollama', 'chat')}
                  backend={(settings as any).correction_backend || 'ollama'}
                />
              </div>
            )}
            {/* Text Correction model */}
            {((settings as any).text_correction_backend || 'ollama') === 'ollama' ? (
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Text Correction model
                  <BackendTag backend={(settings as any).text_correction_backend || 'ollama'} />
                </label>
                <select className="input-field w-full text-sm"
                  value={modelConfig.text_correction_model}
                  onChange={e => setModelConfig(c => ({ ...c, text_correction_model: e.target.value }))}>
                  <option value="">Use Chat &amp; RAG model (default)</option>
                  {defaultModelOptions.map(model => (
                    <option key={model.name} value={model.name}>{model.display_name} ({model.name})</option>
                  ))}
                </select>
                <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                  Dedicated model for text correction pipeline. Leave blank to use the Chat &amp; RAG model.
                </p>
              </div>
            ) : (
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Text Correction model
                  <BackendTag backend={(settings as any).text_correction_backend || 'ollama'} />
                </label>
                <NonOllamaModelInfo
                  model={(settings as any).text_correction_model || ''}
                  backend={(settings as any).text_correction_backend || 'ollama'}
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Reranker model <span className="text-xs font-normal opacity-60">(HuggingFace — downloads automatically)</span>
              </label>
              <div className="space-y-2">
                {rerankerModels.map(m => (
                  <button key={m.name} type="button"
                    onClick={() => setModelConfig(c => ({ ...c, reranker_model: m.name, reranker_context_length: m.context_length }))}
                    className="w-full flex items-center gap-3 p-3 rounded-xl text-left transition-all border"
                    style={modelConfig.reranker_model === m.name
                      ? { background: 'rgba(96,165,250,0.1)', borderColor: '#60a5fa80', color: 'var(--text-primary)' }
                      : { background: 'var(--bg-overlay)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }
                    }>
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0"
                      style={{ background: 'rgba(96,165,250,0.15)' }}>
                      <Layers size={13} style={{ color: '#60a5fa' }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold truncate">{m.display_name}</p>
                      <p className="text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>{m.description}</p>
                      <p className="text-xs font-mono mt-0.5 truncate" style={{ color: 'var(--text-muted)', opacity: 0.7 }}>{m.name}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1 flex-shrink-0">
                      <span className="text-xs px-1.5 py-0.5 rounded"
                        style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                        {formatSize(m.size_gb)}
                      </span>
                      {modelConfig.reranker_model === m.name && (
                        <span className="text-xs px-1.5 py-0.5 rounded-md font-medium"
                          style={{ background: 'rgba(96,165,250,0.15)', color: '#60a5fa' }}>
                          Selected
                        </span>
                      )}
                      {m.tags?.includes('multilingual') && (
                        <span className="text-xs px-1.5 py-0.5 rounded"
                          style={{ background: 'rgba(251,191,36,0.12)', color: '#fbbf24' }}>
                          multilingual
                        </span>
                      )}
                    </div>
                  </button>
                ))}
                {rerankerModels.length === 0 && (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Loading reranker models…</p>
                )}
              </div>
              <p className="text-xs mt-1.5" style={{ color: 'var(--text-muted)' }}>
                Models download automatically from HuggingFace on first use. Restart server after changing.
              </p>
            </div>
            <div className="rounded-xl p-3 flex items-start justify-between gap-3 flex-wrap"
              style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border)' }}>
              <div className="text-xs space-y-1 flex-1 min-w-48" style={{ color: 'var(--text-secondary)' }}>
                <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>Recommended values</p>
                {embedDefaults && (
                  <p>Chunk size {embedDefaults.chunk_size}, overlap {embedDefaults.chunk_overlap}, embed context {embedDefaults.context_length} <span style={{ color: 'var(--text-muted)' }}>for {embedModelName}</span></p>
                )}
                {!embedModelName && <p>Choose an embedding model to see its chunk size.</p>}
                {chatDefaults?.llm_context_size && (
                  <p>Context size {chatDefaults.llm_context_size} <span style={{ color: 'var(--text-muted)' }}>for {chatModelName}</span></p>
                )}
                {rerankerMax && <p>Reranker context {rerankerMax}</p>}
                {(embedDefaultsFailed || chatDefaultsFailed) && (
                  <p style={{ color: 'var(--danger)' }}>
                    Some recommended values could not be loaded from the server.{' '}
                    <button type="button" className="underline"
                      onClick={() => { refetchEmbedDefaults(); refetchChatDefaults() }}>Try again</button>
                  </p>
                )}
                <p style={{ color: 'var(--text-muted)' }}>Changing the chunk size or overlap reindexes all documents when you save.</p>
              </div>
              <button type="button" disabled={!differsFromRecommended}
                onClick={() => setModelConfig(c => ({ ...c, ...recommended }))}
                className="btn-primary text-xs px-3 py-1.5 disabled:opacity-50">
                {differsFromRecommended || !embedDefaults
                  ? 'Use recommended values' : 'Recommended values in use'}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="flex items-center gap-1.5 flex-wrap text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Chunk size (tokens)
                  <BackendTag backend={embedBackend} />
                  {embedMaxChunkSize && (
                    <span className="font-normal" style={{ color: 'var(--text-muted)' }}>
                      max {embedMaxChunkSize}
                    </span>
                  )}
                </label>
                <input
                  type="number" min={64} max={embedMaxChunkSize ?? 8000} step={32}
                  className="input-field text-sm"
                  value={modelConfig.chunk_size}
                  style={embedMaxChunkSize && modelConfig.chunk_size > embedMaxChunkSize
                    ? { borderColor: 'var(--danger)' } : {}}
                  onChange={(e: any) => {
                    const v = parseInt(e.target.value) || 64
                    setModelConfig({ ...modelConfig, chunk_size: embedMaxChunkSize ? Math.min(v, embedMaxChunkSize) : v })
                  }}
                />
                {embedMaxChunkSize && modelConfig.chunk_size > embedMaxChunkSize && (
                  <p className="text-xs mt-1" style={{ color: 'var(--danger)' }}>
                    Exceeds model context limit ({embedMaxChunkSize} tokens)
                  </p>
                )}
              </div>
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Chunk overlap
                  <BackendTag backend={embedBackend} />
                </label>
                <input
                  type="number" min={0} max={2000} step={50}
                  className="input-field text-sm"
                  value={modelConfig.chunk_overlap}
                  onChange={(e: any) => setModelConfig({ ...modelConfig, chunk_overlap: parseInt(e.target.value) || 0 })}
                />
                {modelConfig.chunk_overlap > modelConfig.chunk_size / 2 && (
                  <p className="text-xs mt-1" style={{ color: 'var(--danger)' }}>
                    Too high: chunks would mostly repeat each other
                  </p>
                )}
              </div>
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Context size (tokens)
                  <BackendTag backend={chatBackend} />
                </label>
                <input
                  type="number" min={512} max={131072} step={512}
                  className="input-field text-sm"
                  value={modelConfig.llm_context_size}
                  onChange={(e: any) => setModelConfig({ ...modelConfig, llm_context_size: parseInt(e.target.value) || 8192 })}
                />
                {chatDefaults?.context_length && (
                  <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                    Model maximum: {chatDefaults.context_length.toLocaleString()}. Higher values use more GPU memory.
                  </p>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="flex items-center gap-1.5 flex-wrap text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Embed context length (tokens)
                  <BackendTag backend={embedBackend} />
                </label>
                <input
                  type="number" min={64} max={131072} step={64}
                  placeholder={`Auto: ${embedDefaults?.context_length ?? 512}`}
                  className="input-field text-sm"
                  value={modelConfig.embed_context_length ?? ''}
                  onChange={(e: any) => setModelConfig({ ...modelConfig, embed_context_length: e.target.value ? parseInt(e.target.value) : null })}
                />
                <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                  Max tokens the embedding model can process per chunk. Leave blank to use auto-detected value.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  Reranker context length (tokens)
                  <span className="ml-1 font-normal" style={{ color: 'var(--text-muted)' }}>(reranker model's max)</span>
                </label>
                <input
                  type="number" min={64} max={131072} step={64}
                  placeholder={`Auto: ${rerankerMax ?? 512}`}
                  className="input-field text-sm"
                  value={modelConfig.reranker_context_length ?? ''}
                  onChange={(e: any) => setModelConfig({ ...modelConfig, reranker_context_length: e.target.value ? parseInt(e.target.value) : null })}
                />
                <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                  Max tokens for the reranker. Leave blank to use auto-detected value.
                </p>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                System prompt
              </label>
              <textarea
                rows={6}
                className="input-field text-sm w-full font-mono resize-y"
                placeholder="Leave blank to use the built-in default system prompt…"
                value={modelConfig.system_prompt}
                onChange={(e: any) => setModelConfig({ ...modelConfig, system_prompt: e.target.value })}
                style={{ minHeight: '120px' }}
              />
              <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                Overrides the built-in prompt for all chats. Clear to restore the default.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                Chunking strategy
              </label>
              <div className="grid grid-cols-3 gap-2">
                {([
                  { value: 'fixed', label: 'Fixed', desc: 'Equal-size splits' },
                  { value: 'recursive', label: 'Recursive', desc: 'Semantic splits' },
                  { value: 'sentence', label: 'Sentence', desc: 'Sentence-aware' },
                ] as const).map(({ value, label, desc }) => (
                  <button key={value} type="button"
                    onClick={() => setModelConfig({ ...modelConfig, chunking_strategy: value })}
                    className="rounded-lg p-2.5 text-left transition-all border"
                    style={modelConfig.chunking_strategy === value
                      ? { background: 'rgba(124,106,245,0.12)', borderColor: 'var(--accent)', color: 'var(--text-primary)' }
                      : { background: 'var(--bg-overlay)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }
                    }>
                    <p className="text-xs font-semibold">{label}</p>
                    <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{desc}</p>
                  </button>
                ))}
              </div>
            </div>
            <button
              onClick={async () => {
                setSavingModelConfig(true)
                try {
                  const res = await settingsApi.update({
                    default_model: modelConfig.default_model,
                    embedding_model: modelConfig.embedding_model,
                    reranker_model: modelConfig.reranker_model || undefined,
                    chunk_size: modelConfig.chunk_size,
                    chunk_overlap: modelConfig.chunk_overlap,
                    chunking_strategy: modelConfig.chunking_strategy,
                    llm_context_size: modelConfig.llm_context_size,
                    system_prompt: modelConfig.system_prompt || undefined,
                    embed_context_length: modelConfig.embed_context_length ?? embedDefaults?.context_length ?? undefined,
                    reranker_context_length: modelConfig.reranker_context_length ?? rerankerMax ?? undefined,
                    text_correction_model: modelConfig.text_correction_model || undefined,
                  })
                  setSettings(res.data)
                  if ((res.data as any).reindex_queued) {
                    toast.success('Model settings saved. Reindexing has been queued.')
                  } else {
                    toast.success('Model settings saved.')
                  }
                } catch (err: any) {
                  toast.error(err.response?.data?.detail || 'Failed to update model settings')
                } finally {
                  setSavingModelConfig(false)
                }
              }}
              className="btn-primary w-full"
              disabled={savingModelConfig
                || (chatBackend === 'ollama' && !modelConfig.default_model)
                || (embedBackend === 'ollama' && !modelConfig.embedding_model)}
            >
              {savingModelConfig ? 'Saving…' : 'Save runtime settings'}
            </button>
          </div>
        </div>

        <div className="rounded-xl p-5 border" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
          <p className="text-sm font-semibold mb-3" style={{ color: 'var(--text-primary)' }}>Installed models</p>
          <p className="text-xs mb-4" style={{ color: 'var(--text-secondary)' }}>
            Installed models are hidden from the Open Source Hub tabs to avoid duplicate pulls.
          </p>
          <div className="space-y-2">
            {installedList.slice(0, 6).map(m => (
              <div key={m.name} className="rounded-xl p-3" style={{ background: 'var(--bg-overlay)' }}>
                <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{m.display_name}</p>
                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{m.name}</p>
              </div>
            ))}
            {installedList.length > 6 && (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>And {installedList.length - 6} more installed models</p>
            )}
          </div>
        </div>
      </div>

      {/* Hub Tabs */}
      <div className="flex gap-1 p-1 rounded-xl flex-wrap" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
        {(Object.entries(HUB_CONFIG) as [HubTab, typeof HUB_CONFIG[HubTab]][]).map(([key, cfg]) => {
          const Icon = cfg.icon
          const isGguf = key === 'localai' || key === 'llamacpp'
          const isStatic = key === 'vllm' || isGguf
          const count = isStatic ? null : (
            key === 'installed'
              ? installedList.length + embedInstalledList.length
              : sourceMap[key as 'ollama' | 'huggingface'].length
          )
          const badge = isGguf
            ? (key === 'llamacpp' ? llamacppInstalledFiles.length : localaiInstalledModels.length)
            : count
          const isActive = activeHub === key
          return (
            <button
              key={key}
              onClick={() => { setActiveHub(key); setCategoryFilter('all'); setSearch('') }}
              className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-all min-w-[80px]"
              style={isActive
                ? { background: cfg.accent, color: cfg.color, border: `1px solid ${cfg.color}40` }
                : { color: 'var(--text-muted)' }}
            >
              <Icon size={14} />
              <span className="hidden sm:inline">{cfg.label}</span>
              <span className="sm:hidden">{cfg.label.split(' ')[0]}</span>
              <span className="text-xs px-1.5 py-0.5 rounded-md"
                style={{
                  background: isActive ? `${cfg.color}20` : 'var(--bg-overlay)',
                  color: isActive ? cfg.color : 'var(--text-muted)',
                }}>
                {badge !== null ? badge : 'GPU'}
              </span>
            </button>
          )
        })}
      </div>

      {/* Pull Target toggle — shown only on Ollama/HuggingFace tabs when embed Ollama is available */}
      {(activeHub === 'ollama' || activeHub === 'huggingface') && embedOllamaAvailable && (
        <div className="flex items-center gap-3 px-4 py-3 rounded-xl border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'rgba(96,165,250,0.25)' }}>
          <div className="flex items-center gap-1.5">
            <Download size={13} style={{ color: '#60a5fa' }} />
            <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>Pull to:</span>
          </div>
          <div className="flex gap-1.5">
            {([
              { value: 'chat', label: 'Primary Ollama', desc: 'Chat & RAG' },
              { value: 'embedding', label: 'Embed Ollama', desc: 'Embedding' },
            ] as const).map(opt => (
              <button key={opt.value} onClick={() => setPullTarget(opt.value)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                style={pullTarget === opt.value
                  ? { background: 'rgba(96,165,250,0.2)', color: '#60a5fa', border: '1px solid rgba(96,165,250,0.4)' }
                  : { background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                {opt.label}
                <span className="opacity-60">({opt.desc})</span>
              </button>
            ))}
          </div>
          <p className="text-xs ml-auto" style={{ color: 'var(--text-muted)' }}>
            Pulling will install to <strong style={{ color: '#60a5fa' }}>{pullTarget === 'embedding' ? 'Embed Ollama (port 11435)' : 'Primary Ollama (port 11434)'}</strong>
          </p>
        </div>
      )}

      {/* Hub description + badge */}
      <div className="flex items-center gap-3 px-4 py-3 rounded-xl"
        style={{ background: hubCfg.accent, border: `1px solid ${hubCfg.color}30` }}>
        {(() => { const Icon = hubCfg.icon; return <Icon size={16} style={{ color: hubCfg.color, flexShrink: 0 }} /> })()}
        <p className="text-xs flex-1" style={{ color: 'var(--text-secondary)' }}>{hubCfg.description}</p>
        {hubCfg.badge && (
          <span className="text-xs px-2 py-1 rounded-lg font-mono flex-shrink-0"
            style={{ background: `${hubCfg.color}20`, color: hubCfg.color }}>
            {hubCfg.badge}
          </span>
        )}
      </div>

      {/* vLLM Server Panel — shown only on vLLM tab */}
      {activeHub === 'vllm' && (
        <div className="space-y-4">
          {/* Server status card */}
          <div className="rounded-xl p-6 elevated" style={{ border: '1px solid rgba(99,102,241,0.3)' }}>
            <div className="flex items-start justify-between gap-4 mb-4">
              <div>
                <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>vLLM Server Status</h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Server URL: <code style={{ color: 'var(--accent)' }}>{settings.vllm_host || 'http://host.docker.internal:8000'}</code>
                </p>
              </div>
              <button
                onClick={checkVllmStatus}
                disabled={checkingVllm}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold flex-shrink-0"
                style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}
              >
                {checkingVllm ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                Check Status
              </button>
            </div>

            {vllmStatus ? (
              <div className="rounded-lg p-3 flex items-start gap-3"
                style={{
                  background: vllmStatus.running
                    ? 'color-mix(in srgb, var(--success) 10%, transparent)'
                    : 'color-mix(in srgb, var(--danger) 10%, transparent)',
                  border: `1px solid ${vllmStatus.running ? 'color-mix(in srgb, var(--success) 30%, transparent)' : 'color-mix(in srgb, var(--danger) 30%, transparent)'}`,
                }}>
                {vllmStatus.running
                  ? <CheckCircle size={14} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--success)' }} />
                  : <AlertCircle size={14} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--danger)' }} />
                }
                <div>
                  <p className="text-xs font-semibold" style={{ color: vllmStatus.running ? 'var(--success)' : 'var(--danger)' }}>
                    {vllmStatus.running ? 'Server is online' : 'Server is unreachable'}
                  </p>
                  {vllmStatus.running && vllmStatus.models.length > 0 && (
                    <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
                      Loaded: {vllmStatus.models.join(', ')}
                    </p>
                  )}
                  {!vllmStatus.running && vllmStatus.error && (
                    <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{vllmStatus.error}</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-lg p-3 text-xs" style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}>
                Click "Check Status" to ping the vLLM server.
              </div>
            )}
          </div>

          {/* Configured models */}
          <div className="rounded-xl p-6 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
            <h3 className="text-sm font-semibold mb-3" style={{ color: 'var(--text-primary)' }}>Configured Models</h3>
            <div className="space-y-3">
              {[
                { label: 'Chat / Correction Model', value: settings.vllm_chat_model, used: settings.chat_backend === 'vllm' || settings.correction_backend === 'vllm' },
                { label: 'Embedding Model', value: settings.vllm_embedding_model, used: settings.embedding_backend === 'vllm' },
              ].map(({ label, value, used }) => (
                <div key={label} className="flex items-center justify-between gap-4 p-3 rounded-lg"
                  style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border-subtle)' }}>
                  <div>
                    <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>{label}</p>
                    <p className="text-xs font-mono mt-0.5" style={{ color: value ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                      {value || 'Not configured'}
                    </p>
                  </div>
                  <span className="text-xs px-2 py-0.5 rounded-full flex-shrink-0"
                    style={used
                      ? { background: 'color-mix(in srgb, #6366f1 15%, transparent)', color: '#6366f1' }
                      : { background: 'var(--bg-surface)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }
                    }>
                    {used ? 'Active' : 'Not used'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* How to change model */}
          <div className="rounded-xl p-5" style={{ background: 'var(--bg-overlay)', border: '1px solid var(--border-subtle)' }}>
            <p className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>How to load a model into vLLM</p>
            <ol className="text-xs space-y-2" style={{ color: 'var(--text-muted)' }}>
              <li><span className="text-accent font-semibold" style={{ color: 'var(--accent)' }}>1.</span> Set the model in <strong>Admin → AI Backends</strong> (vllm_chat_model / vllm_embedding_model).</li>
              <li><span style={{ color: 'var(--accent)' }}>2.</span> Update <code style={{ color: 'var(--accent)' }}>VLLM_MODEL=your/model-id</code> in your <code>.env</code> file.</li>
              <li><span style={{ color: 'var(--accent)' }}>3.</span> Restart the vLLM container: <code style={{ color: 'var(--accent)' }}>docker compose --profile vllm restart vllm</code></li>
              <li><span style={{ color: 'var(--accent)' }}>4.</span> vLLM downloads the model from HuggingFace automatically on startup. Set <code style={{ color: 'var(--accent)' }}>HF_TOKEN</code> in <code>.env</code> for gated models.</li>
            </ol>
          </div>

          {/* Backend assignment summary */}
          <div className="rounded-xl p-5 elevated" style={{ border: '1px solid var(--border-subtle)' }}>
            <p className="text-xs font-semibold mb-3" style={{ color: 'var(--text-secondary)' }}>Current Backend Assignment</p>
            <div className="grid grid-cols-3 gap-3">
              {[
                { label: 'Chat', value: settings.chat_backend },
                { label: 'Embedding', value: settings.embedding_backend },
                { label: 'Correction', value: settings.correction_backend },
              ].map(({ label, value }) => (
                <div key={label} className="text-center p-3 rounded-lg" style={{ background: 'var(--bg-overlay)' }}>
                  <p className="text-xs mb-1" style={{ color: 'var(--text-muted)' }}>{label}</p>
                  <span className="text-xs font-bold px-2 py-0.5 rounded-full"
                    style={value === 'vllm'
                      ? { background: 'rgba(99,102,241,0.15)', color: '#6366f1' }
                      : { background: 'color-mix(in srgb, var(--accent) 15%, transparent)', color: 'var(--accent)' }
                    }>
                    {value === 'vllm' ? 'vLLM' : 'Ollama'}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-xs mt-3" style={{ color: 'var(--text-muted)' }}>
              Change assignments in <strong>Admin → AI Backends</strong>.
            </p>
          </div>
        </div>
      )}

      {/* LocalAI Hub Panel — live gallery */}
      {activeHub === 'localai' && (
        <LocalAIHubPanel
          installedIds={localaiInstalledModels}
          installedSizes={localaiSizes}
          installStates={(() => {
            const out: Record<string, GgufInstallState> = {}
            for (const [k, v] of Object.entries(ggufInstallStates)) {
              if (k.startsWith('localai:')) out[k.slice('localai:'.length)] = v
            }
            return out
          })()}
          onInstall={e => handleGgufInstall(e, 'localai')}
          onAssign={(e, fn) => handleGgufAssign(e, fn, 'localai')}
          onRemove={user?.role === 'admin' ? e => handleGgufRemove(e, 'localai') : undefined}
          hubColor={HUB_CONFIG.localai.color}
        />
      )}

      {/* llama.cpp Hub Panel — catalog + HF GGUF search */}
      {activeHub === 'llamacpp' && (
        <LlamaCppHubPanel
          installedIds={llamacppInstalledFiles}
          installStates={(() => {
            const out: Record<string, GgufInstallState> = {}
            for (const [k, v] of Object.entries(ggufInstallStates)) {
              if (k.startsWith('llamacpp:')) out[k.slice('llamacpp:'.length)] = v
            }
            return out
          })()}
          onInstall={e => handleGgufInstall(e, 'llamacpp')}
          onAssign={(e, fn) => handleGgufAssign(e, fn, 'llamacpp')}
          onRemove={user?.role === 'admin' ? e => handleGgufRemove(e, 'llamacpp') : undefined}
          hubColor={HUB_CONFIG.llamacpp.color}
        />
      )}

      {/* Installed strip (shown on Ollama / HuggingFace tabs only) */}
      {activeHub !== 'installed' && activeHub !== 'vllm' && !isGgufTab && (installedList.length > 0 || embedInstalledList.length > 0) && (
        <div className="rounded-xl p-4 border" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
          <p className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>INSTALLED</p>
          <div className="flex flex-wrap gap-2">
            {installedList.map(m => (
              <div key={m.name} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg"
                style={{ background: 'var(--bg-overlay)', border: '1px solid rgba(52,211,153,0.2)' }}>
                <CheckCircle2 size={11} style={{ color: 'var(--success)' }} />
                <span className="text-xs font-medium font-mono" style={{ color: 'var(--text-primary)' }}>{m.name}</span>
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{formatSize(m.size_gb)}</span>
                {user?.role === 'admin' && (
                  <button onClick={() => handleDelete(m.name)} title="Remove"
                    className="ml-0.5 rounded hover:bg-red-500/20 transition-colors"
                    style={{ color: 'var(--text-muted)', lineHeight: 0 }}>
                    <X size={11} />
                  </button>
                )}
              </div>
            ))}
            {embedInstalledList.map(m => (
              <div key={`embed:${m.name}`} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg"
                style={{ background: 'var(--bg-overlay)', border: '1px solid rgba(96,165,250,0.25)' }}>
                <CheckCircle2 size={11} style={{ color: '#60a5fa' }} />
                <span className="text-xs font-medium font-mono" style={{ color: 'var(--text-primary)' }}>{m.name}</span>
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{formatSize(m.size_gb)}</span>
                <span className="text-xs px-1 rounded" style={{ background: 'rgba(96,165,250,0.15)', color: '#60a5fa' }}>Embed</span>
                {user?.role === 'admin' && (
                  <button onClick={() => handleEmbedDelete(m.name)} title="Remove"
                    className="ml-0.5 rounded hover:bg-red-500/20 transition-colors"
                    style={{ color: 'var(--text-muted)', lineHeight: 0 }}>
                    <X size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filters + Model grid — hidden on vLLM and GGUF tabs */}
      {activeHub !== 'vllm' && !isGgufTab && (
        <>
          <div ref={listTopRef} className="flex flex-wrap gap-3">
            <div className="relative flex-1 min-w-48">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
              <input className="input-field pl-9 text-sm" aria-label="Search models" placeholder="Search by name, size or use, e.g. qwen 14b"
                value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <div className="flex gap-1.5 flex-wrap">
              {(['all', 'fast', 'balanced', 'powerful', 'reasoning', 'code', 'vision', 'embedding'] as const).map(cat => (
                <button key={cat} onClick={() => setCategoryFilter(cat)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium transition-all capitalize"
                  style={categoryFilter === cat
                    ? { background: hubCfg.color, color: '#000' }
                    : { background: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }
                  }>
                  {cat === 'all' ? 'All' : cat}
                </button>
              ))}
            </div>
          </div>

          {isLoading ? (
            <div className="space-y-3">
              {[...Array(5)].map((_, i) => <div key={i} className="h-24 rounded-xl shimmer" />)}
            </div>
          ) : (
            <div className="space-y-3">
              {filtered.length === 0 && (
                <div className="text-center py-16 elevated rounded-xl">
                  <Bot size={40} className="mx-auto mb-3 opacity-20" style={{ color: 'var(--text-muted)' }} />
                  <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                    {activeHub === 'installed' ? 'No models installed yet. Pull one from Ollama Hub or HuggingFace.' : 'No models match your search'}
                  </p>
                </div>
              )}
              {activeHub === 'installed'
                ? (
                  <>
                    {filtered.length > 0 && (
                      <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                        Primary Ollama
                      </p>
                    )}
                    {filtered.map(model => (
                      <ModelCard
                        key={model.name}
                        model={model}
                        pullState={pullStates[model.name]}
                        onPull={handlePull}
                        onDelete={handleDelete}
                        isAdmin={user?.role === 'admin'}
                      />
                    ))}
                    {embedInstalledList.length > 0 && (
                      <>
                        <div className="flex items-center gap-2 mt-2">
                          <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: '#60a5fa' }}>
                            Embed Ollama (port 11435)
                          </p>
                          <span className="h-px flex-1" style={{ background: 'rgba(96,165,250,0.2)' }} />
                        </div>
                        {embedInstalledList.map(model => (
                          <div key={`embed-${model.name}`} className="rounded-xl p-4 border"
                            style={{ background: 'var(--bg-elevated)', borderColor: 'rgba(96,165,250,0.25)' }}>
                            <div className="flex items-center gap-3">
                              <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
                                style={{ background: 'rgba(96,165,250,0.1)' }}>
                                <Layers size={17} style={{ color: '#60a5fa' }} />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-semibold text-sm font-mono" style={{ color: 'var(--text-primary)' }}>{model.name}</span>
                                  <CategoryBadge category={model.category} />
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium"
                                    style={{ background: 'rgba(96,165,250,0.12)', color: '#60a5fa' }}>
                                    Embed Ollama
                                  </span>
                                </div>
                                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{model.description || 'Embedding model on dedicated Ollama instance'}</p>
                              </div>
                              <span className="text-xs px-2 py-1 rounded-lg" style={{ background: 'var(--bg-overlay)', color: 'var(--text-muted)' }}>
                                {formatSize(model.size_gb)}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button onClick={() => handlePull(model.name, 'embedding')}
                                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                                  style={{ background: 'var(--bg-overlay)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}
                                  title="Re-download the latest version">
                                  <RefreshCw size={12} /> Reinstall
                                </button>
                                {user?.role === 'admin' && (
                                  <button onClick={() => handleEmbedDelete(model.name)}
                                    className="p-1.5 rounded-lg transition-all hover:bg-red-500/10 hover:text-red-400"
                                    style={{ color: 'var(--text-muted)' }} title="Delete model">
                                    <Trash2 size={14} />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        ))}
                      </>
                    )}
                  </>
                )
                : <>
                  {families.length > 0 && (
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Showing {pageStart + 1}–{Math.min(pageStart + MODELS_PER_PAGE, families.length)} of {families.length} models.
                      {activeHub === 'ollama' && (filtered.some(m => m.live)
                        ? ' Live from the Ollama library. Installed sizes are on the Installed tab.'
                        : ' The Ollama website cannot be reached from the server, so this is the short built-in list. Other models can still be added with Pull Custom.')}
                    </p>
                  )}
                  {families.slice(pageStart, pageStart + MODELS_PER_PAGE).map(family => (
                    <FamilyCard
                      key={family.key}
                      family={family}
                      pullStates={pullStates}
                      onPull={handlePull}
                      onDelete={handleDelete}
                      isAdmin={user?.role === 'admin'}
                      hubColor={hubCfg.color}
                    />
                  ))}
                    <Pagination page={currentPage} pageCount={pageCount} onChange={changePage} />
                  </>
              }
            </div>
          )}
        </>
      )}

      {/* Tips footer */}
      <div className="rounded-xl p-4 text-sm" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-muted)' }}>
        <p className="font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
          <Info size={13} className="inline mr-1.5" />Tips
        </p>
        <ul className="space-y-1 text-xs list-disc list-inside">
          <li><strong style={{ color: 'var(--text-secondary)' }}>Chat &amp; RAG:</strong> pull any chat model to Primary Ollama (port 11434) and select it in Runtime config</li>
          <li><strong style={{ color: 'var(--text-secondary)' }}>Embedding:</strong> pull embedding models to <em>Embed Ollama</em> (port 11435) using the "Pull to" toggle — keeps embedding separate from chat</li>
          <li><strong style={{ color: 'var(--text-secondary)' }}>LLM Correction:</strong> uses the Chat &amp; RAG model when backend is Ollama; switch backend in Admin → AI Backends</li>
          <li><strong style={{ color: 'var(--text-secondary)' }}>Text Correction:</strong> set a dedicated model above, or leave blank to reuse the Chat &amp; RAG model</li>
          <li>The <strong style={{ color: 'var(--text-secondary)' }}>Reranker model</strong> downloads automatically from HuggingFace on first search — no manual pull needed</li>
          <li>HuggingFace models use the <code className="px-1 rounded" style={{ background: 'var(--bg-overlay)' }}>hf.co/</code> prefix and are pulled via Ollama directly</li>
          <li>Switch models per chat session — no restart needed</li>
        </ul>
      </div>
    </div>
  )
}
