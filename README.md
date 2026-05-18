# DocuAI — Intelligent Document Chat System

A production-ready, fully local AI-powered document management platform. Upload PDFs, DOCX, images, emails, and more — index them with a multi-stage OCR pipeline, chat using RAG, generate structured documents, compare documents side-by-side, search semantically, build knowledge bases, draft letters, run bulk mail merges, extract structured data, track usage analytics, and sync cloud sources — **no data leaves your server**.

Supports six interchangeable AI backends: **Ollama**, **vLLM**, **AnythingLLM**, **LocalAI**, **LM Studio**, and **llama.cpp**. Role-based access control (Admin, Division Admin, User, Viewer) with division-scoped document management.

---

## Quick Start

> **New system?** `docuai.sh` requires Docker images to already be built. Run `build.sh` once first, then use `docuai.sh` for all day-to-day management.

### Step 1 — Build (run once on a new machine)

```bash
chmod +x build.sh

# Auto-detects GPU or CPU, checks requirements, builds all images + pulls Ollama models
bash build.sh --all
```

`build.sh --all` does everything in order:
- Checks system requirements (Docker, RAM, disk, GPU)
- Builds the GPU base image (GPU machines only)
- Builds backend, worker, and frontend images
- Builds all OCR and PDF microservice images
- Builds the Electron desktop app installer
- Installs Ollama and pulls required models (`llama3.2`, `nomic-embed-text`)

### Step 2 — Start (everyday use)

```bash
chmod +x docuai.sh

./docuai.sh              # interactive menu
./docuai.sh start        # full stack (core + OCR + PDF services)
./docuai.sh start core   # core only  (db, redis, api, worker, web)
./docuai.sh start ocr    # core + OCR microservices
./docuai.sh stop
./docuai.sh status
./docuai.sh urls         # show all service URLs
```

Open **http://localhost** in your browser.  
Default admin credentials: `admin` / `Admin@1234!` — **change on first login**.

> **Rebuild needed?** Only re-run `build.sh` when you update the code or change dependencies. Day-to-day start/stop always uses `docuai.sh`.

---

## Architecture

```
┌─────────────────────────┐
│  Browser / Desktop App  │
└────────────┬────────────┘
             │ :80
    ┌────────▼────────┐
    │  Nginx (port 80)│  ← stamps X-Internal-Token, rate-limits
    └──┬──────────┬───┘
       │          │
  ┌────▼────┐  ┌──▼──────────┐
  │ React   │  │ FastAPI     │  ← CPU container
  │Frontend │  │ Backend API │
  └─────────┘  └──┬──────────┘
                  │  Redis task queue
              ┌───▼────────────┐
              │ Celery Worker  │  ← GPU container
              └───┬────────────┘
                  │
    ┌─────────────┴──────────────────┐
    │    OCR Microservices            │  ← separate containers (profile: ocr/pdf/full)
    │  svc-surya  svc-tesseract       │
    │  svc-easyocr  svc-doctr         │
    │  svc-docling  svc-mineru        │
    │  svc-pandoc                     │
    └─────────────────────────────────┘
                  │
    ┌─────────────┴──────────────────┐
    │  PostgreSQL (pgvector) + Redis  │
    └─────────────────────────────────┘

  AI Backends (independently configurable per function)
    Ollama        — host machine, GPU-accelerated (default for all)
    vLLM          — optional GPU inference server  (--profile vllm)
    AnythingLLM   — optional OpenAI-compatible API (--profile anythingllm)
    LocalAI       — optional Docker OpenAI-compatible server (--profile localai)
    llama.cpp     — optional lightweight inference  (--profile llamacpp)
    LM Studio     — optional desktop server (host-based, no Docker)
```

### Document Processing Pipeline

```
Upload (any file type)
    │
    ▼  Pre-flight probe (PDF only) — pdfminer.six
    │  Checks embedded text: char density, word density, garbage ratio
    │  PASS → extract text directly, skip Stages 1+2+4
    │  FAIL → continue to Stage 1 OCR
    │
    ▼  Stage 1 — Extraction / OCR  (only for PDFs that failed the probe + images)
    │
    │  PDFs (probe failed — text layer too sparse or garbage-heavy):
    │    1. Docling (layout-aware, skipped for PDFs > DOCLING_MAX_PAGES)
    │    2. MinerU via PyMuPDF  (text-layer fallback — returns empty for scanned PDFs)
    │    3. Per-page Surya OCR  (last resort for fully scanned PDFs)
    │
    │  Images (PNG, JPG, TIFF …) — always per-page OCR:
    │    1. Admin-selected engine  (default: Surya)
    │    2. Tesseract fallback     (if primary returns empty)
    │
    │  ┌───────────────────┬──────────────────────────────────────────┐
    │  │ Engine            │ Best for                                 │
    │  ├───────────────────┼──────────────────────────────────────────┤
    │  │ Surya (default)   │ Multi-column, 90+ languages, layout-aware│
    │  │ Tesseract         │ Clean printed text, fast, lightweight    │
    │  │ EasyOCR           │ General documents, 80+ languages         │
    │  │ docTR             │ End-to-end document OCR (Mindee)         │
    │  │ Qwen-VL           │ Vision-language model via Ollama         │
    │  │ Mistral OCR       │ Cloud OCR (requires API key)             │
    │  └───────────────────┴──────────────────────────────────────────┘
    │
    ▼  Stage 2 — Layout Analysis (Docling)
    │  Detects: Title, Section-header, Text, List, Table, Figure
    │  Reorders text to match visual reading order
    │  Skipped for: native-text PDFs, digital text files
    │
    ▼  Stage 3 — Text Normalisation (always runs)
    │  Unicode NFC, ligature expansion, mojibake repair,
    │  soft-hyphen removal, hyphenated line-break joining
    │
    ▼  Stage 4 — LLM OCR Correction (optional, admin toggle)
    │  Fixes OCR substitutions: 0↔O, 1↔l, rn↔m, broken/merged words
    │  Runs concurrently across chunks via configured correction backend
    │  Skipped for: native-text PDFs, DOCX, TXT, CSV
    │  Skipped if: LLM Correction disabled in Admin → AI Settings
    │  Backend: Ollama | vLLM | AnythingLLM (Admin → AI Backends)
    │
    ▼  Stage 5 — Chunk → Embed → pgvector Store
       SentenceSplitter (chunk size and overlap DB-configured per embedding model)
       Embedding via configured embedding backend (Ollama / vLLM / AnythingLLM)
       PostgreSQL INSERT … ON CONFLICT DO UPDATE
```

### Stage Routing

| File / condition | S1 OCR | S2 Layout | S3 Norm | S4 LLM fix | S5 Store |
|---|---|---|---|---|---|
| PDF — native text (pdfminer probe passes) | ✗ | ✗ | ✓ | ✗ | ✓ |
| PDF — text layer (Docling / MinerU succeeds) | Docling/MinerU | ✓ | ✓ | ✓ if enabled | ✓ |
| PDF — scanned / image-only | ✓ (admin engine) | ✓ | ✓ | ✓ if enabled | ✓ |
| Image (PNG, JPG …) | ✓ (admin engine) | ✓ | ✓ | ✓ if enabled | ✓ |
| DOCX, TXT, CSV, XLSX, HTML … | ✗ | ✗ | ✓ | ✗ | ✓ |

### Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18 + TypeScript + Tailwind CSS + Vite |
| Desktop App | Electron 31 — native upload client for Ubuntu/Windows |
| Backend | FastAPI (Python 3.10) + SQLAlchemy async |
| Database | PostgreSQL 16 (`pgvector/pgvector:pg16`) |
| Vector Store | pgvector — stored inside PostgreSQL |
| AI / Chat (default) | Ollama — llama3.2, mistral, deepseek-r1, qwen2.5, etc. |
| AI / Chat (optional) | vLLM · AnythingLLM · LocalAI · LM Studio · llama.cpp |
| Embeddings | Configurable: Ollama / vLLM / AnythingLLM / LocalAI / LM Studio / llama.cpp |
| OCR Correction | Configurable: any of the six backends (Stage 4) |
| Cache / Queue | Redis 7 |
| OCR — Default | Surya (predictor API, layout-aware, 90+ languages) |
| OCR — Lightweight | Tesseract (automatic fallback when primary returns empty) |
| OCR — General | EasyOCR (80+ languages, GPU-accelerated) |
| OCR — Document AI | docTR (Mindee end-to-end) |
| OCR — Vision LLM | Qwen-VL via Ollama |
| OCR — Cloud | Mistral OCR (optional, requires API key) |
| PDF extraction | Docling (layout-aware, primary) + MinerU/PyMuPDF (fallback) |
| PDF text probe | pdfminer.six (native-text fast path) |
| Markdown → text | Pandoc |
| Deep learning | PyTorch 2.6 + CUDA 12.4 |
| Layout analysis | Docling |
| Search | pgvector ANN + BM25 + cross-encoder rerank (ms-marco / Jina / mxbai) |
| Auth | JWT (access 60 min + refresh 7 days, session extension × 4); email-or-username login |
| RBAC | Four-tier: Admin / Division Admin / User / Viewer — division-scoped document and user management |
| Letter drafting | LetterAssist — persistent AI writing sessions, official letterhead templates (3-logo upload, bilingual org header), intent-driven template picker, model selector, feature access control per role |
| Document generation | DocGen — prompt → PDF / DOCX / XLSX / PPTX with tone, language, length, outline-first, section regen, multi-doc RAG, model selector, pin history, and feature access control per role |
| Text correction | Text Corrector — OCR + optional LLM correction → searchable PDF / DOCX / TXT |
| Document versioning | Version snapshots per document; view full version history |
| Document expiry | Set expiry dates per document; admin list of expired documents |
| Per-document access control | Grant/revoke read and chat access per user per document |
| Knowledge gap tracking | Automatic low-score query logging; admin resolve-and-annotate workflow |
| Knowledge Base | Admin-managed FAQ / article repository; promote chat answers to KB articles |
| Chat history search | Server-side full-text search across session titles and message content |
| Inline citations | Source references rendered as clickable superscript badges in chat responses |
| Multi-document chat | Focus a chat session on specific documents via checkbox selector |
| Document comparison | SSE-streamed LLM diff of any two indexed documents across configurable aspects |
| Auto-classification | LLM-assigned document type + confidence score on every upload |
| Health scoring | 100-point document quality score across 8 criteria, computed on demand |
| Mail merge | Bulk letter generation from templates — up to 50 personalised recipients per batch |
| Semantic search | Standalone hybrid pgvector + BM25 search dashboard with score badges |
| Audit log | Tamper-evident admin action log with filtering, pagination, and retention policy |
| Usage analytics | Platform-wide stat cards, trend charts, top-doc / top-user tables, gap tracking |
| Email import | Admin-only `.eml` / `.msg` import through the standard 5-stage pipeline |
| Scheduled recrawl | Per-source auto-recrawl on configurable intervals with in-app change alerts |
| In-app notifications | Typed notification centre (expiry warnings, recrawl alerts, admin broadcasts) |
| PDF generation | ReportLab (searchable PDF output for DocGen and Text Corrector) |
| DOCX generation | python-docx (Word output for DocGen and Text Corrector) |
| Infrastructure | Docker Compose + Nginx + BuildKit cache |
| Management | `./docuai.sh` — interactive start/stop/status/logs |

### Supported File Types

| Category | Formats |
|----------|---------|
| Documents | PDF, DOCX, DOC, ODT, RTF |
| Presentations | PPTX, PPT |
| Spreadsheets | XLSX, XLS |
| Text | TXT, MD, CSV, JSON, HTML, EPUB |
| Email | EML, MSG |
| Images (OCR) | PNG, JPG, JPEG, TIFF, BMP |
| Web | URLs (crawled via crawl4ai) |

---

## System Requirements

`build.sh` checks these requirements automatically before building and switches to the correct mode.

### CPU-only

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| OS | Ubuntu 20.04 / Debian 11 / Windows 10 (WSL2) | Ubuntu 22.04 LTS |
| Architecture | x86_64 | x86_64 |
| CPU | 4 cores | 8+ cores |
| RAM | **16 GB** | 32 GB |
| Storage | **1 TB HDD** | 1 TB SSD |
| Docker | 24.0+ with Compose v2 | Latest |
| Ollama | Any recent release | Latest |

In CPU-only mode everything works — OCR, ML processing, chat, and embeddings all run on CPU. Expect significantly slower document indexing for scanned PDFs and images.

### GPU-accelerated (recommended)

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| OS | Ubuntu 20.04 / Debian 11 / Windows 10 (WSL2) | Ubuntu 22.04 LTS |
| Architecture | x86_64 | x86_64 |
| CPU | 4 cores | 8+ cores |
| RAM | **16 GB** | 32 GB |
| Storage | **1 TB HDD** | 1 TB SSD |
| GPU (NVIDIA) | **6 GB VRAM** | 8 GB+ VRAM (RTX 3080 / A10 or better) |
| NVIDIA Driver | ≥ 525 (CUDA 12.1) | ≥ 550 (CUDA 12.4) |
| NVIDIA Container Toolkit | Required | Required |
| Docker | 24.0+ with Compose v2 | Latest |
| Ollama | Any recent release | Latest |

With a GPU: OCR microservices (Surya, EasyOCR, docTR), layout analysis, and ML reranking run on CUDA — typically 5–10× faster than CPU for large document batches.

### Why 1 TB storage?

Docker images and ML model downloads are the main consumers. The breakdown differs between CPU-only and GPU machines.

**CPU-only system**

| Item | Approximate size |
|------|-----------------|
| Docker image — worker (CPU torch + `requirements.gpu.txt`) | ~5 GB |
| Docker images — backend, frontend, nginx | ~3 GB |
| Docker images — OCR microservices (surya, easyocr, doctr, tesseract, docling, mineru, pandoc) | ~15 GB |
| Docker BuildKit layer cache | ~15–25 GB |
| Ollama models — required (llama3.2 + nomic-embed-text) | ~2.5 GB |
| Ollama models — optional (mistral, deepseek-r1:7b, qwen2.5:7b, qwen2.5vl:7b) | ~20 GB |
| HuggingFace model cache (reranker, sentence-transformers) | ~2–5 GB |
| PostgreSQL data + pgvector index | grows with documents |
| Document uploads | grows with usage |
| **Total (all images + required models)** | **~45–55 GB minimum** |
| **Total (all images + all optional models + data)** | **~150 GB+** |

**GPU system**

| Item | Approximate size |
|------|-----------------|
| Docker image — GPU base (CUDA 12.4 + PyTorch 2.6) | ~12 GB |
| Docker images — worker (FROM GPU base), backend, frontend, nginx | ~8 GB |
| Docker images — OCR microservices (surya, easyocr, doctr, tesseract, docling, mineru, pandoc) | ~15 GB |
| Docker BuildKit layer cache | ~20–40 GB |
| Ollama models — required (llama3.2 + nomic-embed-text) | ~2.5 GB |
| Ollama models — optional (mistral, deepseek-r1:7b, qwen2.5:7b, qwen2.5vl:7b) | ~20 GB |
| HuggingFace model cache (reranker, sentence-transformers) | ~2–5 GB |
| PostgreSQL data + pgvector index | grows with documents |
| Document uploads | grows with usage |
| **Total (all images + required models)** | **~60–80 GB minimum** |
| **Total (all images + all optional models + data)** | **~200 GB+** |

1 TB provides comfortable headroom on both CPU and GPU machines for document uploads, database growth, and future model additions without running out of space mid-operation.

### build.sh auto-detection

`build.sh` runs a requirements check at startup and automatically selects the right mode:

```
[OK]   Docker: Docker version 26.1.3
[OK]   Docker Compose: Docker Compose version v2.27.1
[OK]   RAM: 16 GB
[OK]   Free disk: 1024 GB
[OK]   Architecture: x86_64
[OK]   GPU: NVIDIA GeForce RTX 3080 (NVIDIA Container Toolkit configured)
```

**CPU-only output:**
```
[INFO] GPU: not detected — building in CPU-only mode.
       All services will function on CPU; OCR and ML tasks will be slower.

CPU-only mode active:
  - Worker will be built from Dockerfile.worker.cpu (requirements.gpu.txt + CPU torch)
  - Use docker-compose.cpu.yml override for 'docker compose' commands:
    docker compose -f docker-compose.yml -f docker-compose.cpu.yml up -d
```

**Critical failures** (missing Docker or Docker Compose v2) stop the build immediately. RAM and disk warnings are non-fatal.

---

## Installation

### 1. Clone & Configure

```bash
git clone <your-repo> DocuAI
cd DocuAI

# Create required data directories
mkdir -p data/{postgres,uploads,redis,huggingface,models}

# Fix ownership for the HuggingFace cache (containers run as UID 1000)
docker run --rm \
  -v "$(pwd)/data/huggingface:/fix" \
  --user root --entrypoint sh redis:7-alpine \
  -c "chown -R 1000:1000 /fix"

# Copy and edit environment config
cp .env.example .env
# Edit .env — set OLLAMA_HOST, POSTGRES_PASSWORD, SECRET_KEY, INTERNAL_API_TOKEN
```

### 2. NVIDIA Container Toolkit (GPU only — skip if CPU-only)

> **CPU-only machines:** skip this step entirely. `build.sh` detects the absence of a GPU and builds everything in CPU mode automatically.

```bash
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg

curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list

sudo apt-get update && sudo apt-get install -y nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker

# Verify
docker run --rm --gpus all nvidia/cuda:12.4.1-base-ubuntu22.04 nvidia-smi
```

### 3. Ollama

**Automated (recommended):**

```bash
bash build.sh --ollama
# Installs Ollama if missing, then pulls required + optional models
# Skips models that are already present — safe to re-run
```

**Manual:**

```bash
curl -fsSL https://ollama.com/install.sh | sh

# Required
ollama pull llama3.2           # default chat model (~2 GB)
ollama pull nomic-embed-text   # RAG embeddings (~300 MB)

# Optional
ollama pull mistral
ollama pull deepseek-r1:7b
ollama pull qwen2.5:7b
ollama pull qwen2.5vl:7b       # for Qwen-VL OCR engine
```

### 4. Build

`build.sh` runs `check_requirements` automatically — GPU presence is detected and the correct build path is selected with no manual steps needed.

```bash
chmod +x build.sh

# Normal build (backend + worker + frontend)
# GPU present  → worker built from Dockerfile.gpu (CUDA)
# GPU absent   → worker built from Dockerfile.cpu (CPU-only, no CUDA)
./build.sh

# Build everything including OCR services, desktop app, and Ollama setup
./build.sh --all

# Individual targets
./build.sh --base      # GPU base image only — skipped automatically in CPU-only mode
./build.sh --ocr       # OCR microservices (easyocr, tesseract, surya, doctr)
./build.sh --pdf       # PDF microservices (mineru, docling, pandoc)
./build.sh --desktop   # Electron desktop app (Windows .exe + Linux .AppImage/.deb)
./build.sh --ollama    # Install Ollama + pull required and optional models
./build.sh backend     # Rebuild a single compose service
```

**Starting services on a CPU-only machine** — use the CPU override file to strip GPU reservations from the compose stack:

```bash
# CPU-only startup
docker compose -f docker-compose.yml -f docker-compose.cpu.yml up -d

# CPU-only with OCR microservices
docker compose -f docker-compose.yml -f docker-compose.cpu.yml --profile ocr up -d
```

On a GPU machine the standard commands apply as-is:

```bash
docker compose up -d
docker compose --profile ocr up -d
```

**Optional AI backend images** (pre-built, no build step needed):

```bash
# AnythingLLM — local OpenAI-compatible proxy, no GPU required
docker compose --profile anythingllm up -d

# vLLM — high-throughput GPU inference server
docker compose --profile vllm up -d
```

### 5. Start

```bash
chmod +x docuai.sh
./docuai.sh         # opens interactive menu
```

Or non-interactively:

```bash
./docuai.sh start          # full stack — all OCR + PDF microservices
./docuai.sh start core     # core only — fastest startup
./docuai.sh start ocr      # core + OCR microservices (surya, tesseract, easyocr, doctr)
```

### 6. First-Boot Admin Account

On first startup the backend auto-creates a default admin if none exists:

```
Username : admin
Email    : admin@docuai.local
Password : Admin@1234!
```

**Change this password immediately via Admin → Branding & Security.**

Override defaults before first start:

```env
ADMIN_USERNAME=myadmin
ADMIN_EMAIL=admin@mycompany.com
ADMIN_PASSWORD=MyStr0ngP@ss!
```

Or seed manually (idempotent):

```bash
docker compose exec backend python -m app.bootstrap
```

### 7. Access

| Service | URL | Notes |
|---------|-----|-------|
| Web App | http://localhost | Main application |
| Chat | http://localhost/chat | RAG document chat |
| LetterAssist | http://localhost/letter-assist | AI letter drafting with template support |
| Mail Merge | http://localhost/mail-merge | Bulk letter generation (role-based) |
| Doc Generator | http://localhost/doc-gen | Prompt → PDF/DOCX/XLSX/PPTX |
| Text Corrector | http://localhost/text-corrector | OCR + LLM correction |
| Semantic Search | http://localhost/search | Hybrid pgvector + BM25 search UI |
| Document Comparison | http://localhost/compare | Side-by-side AI document diff |
| Knowledge Base | http://localhost/knowledge-base | FAQ / KB article viewer |
| Notifications | http://localhost/notifications | In-app notification centre |
| Documents | http://localhost/documents | Admin / Division Admin |
| Usage Analytics | http://localhost/analytics | Admin / Division Admin |
| Audit Log | http://localhost/audit-log | Central Admin only |
| Admin Panel | http://localhost/admin | Admin / Division Admin |
| Models | http://localhost/models | Central Admin only |
| REST API | http://localhost/api | All endpoints |
| API Docs | http://localhost/api/docs | Only when `DEBUG=True` |
| AnythingLLM | http://localhost:3001 | `--profile anythingllm` |
| vLLM | http://localhost:8010/v1 | `--profile vllm` (GPU) |
| LocalAI | http://localhost:8080/v1 | `--profile localai` |
| llama.cpp | http://localhost:8081/v1 | `--profile llamacpp` |
| LM Studio | http://localhost:1234/v1 | Host-based, not Docker |
| PostgreSQL | localhost:5433 | Internal — do not expose |
| Redis | localhost:6380 | Internal — do not expose |

---

## Management Script

`./docuai.sh` is a full interactive manager for the Docker stack and desktop app.

```
  ╔══════════════════════════════════════════╗
  ║          DocuAI  —  Manager              ║
  ╚══════════════════════════════════════════╝

  Service Status
  ──────────────────────────────────────────
  Core
    PostgreSQL           ✔  running (healthy)
    Redis                ✔  running (healthy)
    Backend API          ✔  running
    Celery Worker        ✔  running
    Frontend             ✔  running
    Nginx (Web :80)      ✔  running

  OCR Services          PDF Services
    Surya OCR  ✔           Docling  ✔
    Tesseract  ✔           MinerU   ✔
    EasyOCR    ✔           Pandoc   ✔
    DocTR      ✔

  AI Backend Services
    AnythingLLM          ✔  running
    vLLM Server          ○  stopped
    LocalAI              ○  stopped
    llama.cpp            ○  stopped

  What would you like to do?

  ── Start ─────────────────────────────────────
   1  🚀  Full stack      (core + OCR + PDF)
   2  ⚡  Core only       (db, redis, api, worker, web)
   3  🔧  Core + OCR      (surya, tesseract, easyocr, doctr)
   4  📄  Core + PDF      (docling, mineru, pandoc)
  ── AI Backends ───────────────────────────────
   5  🤖  AnythingLLM     (OpenAI-compatible, no GPU needed)
   6  ⚙️   vLLM            (GPU inference server)
   7  🧠  LM Studio       (local desktop server)
   8  🔌  LocalAI         (OpenAI-compatible API server)
   9  💻  llama.cpp       (lightweight CPU/GPU inference)
  ── Manage ────────────────────────────────────
  10  ⏹   Stop   — all services
  11  🔄  Restart services
  12  🌐  Show service URLs
  13  📋  View logs
  14  🏗️   Build / Rebuild images
  15  🖥️   Launch Desktop App
   0  ✖   Exit
```

After every `start`, a URL panel is printed automatically showing which services are reachable and their addresses. Run `./docuai.sh urls` anytime to see it again.

**CLI usage (non-interactive):**

```bash
./docuai.sh start [full|core|ocr|pdf|anythingllm|vllm|lmstudio|localai|llamacpp]
./docuai.sh stop
./docuai.sh stop [anythingllm|vllm|localai|llamacpp|lmstudio]
./docuai.sh restart [full|core|ocr|pdf|anythingllm|vllm|lmstudio|localai|llamacpp]
./docuai.sh status
./docuai.sh urls
./docuai.sh logs [service-name]
./docuai.sh build
./docuai.sh desktop
```

---

## Docker Service Profiles

Services are grouped into profiles so you only start what you need:

| Profile | Services started | Use when |
|---------|-----------------|----------|
| *(none / core)* | db, redis, backend, worker, frontend, nginx | Text files, DOCX, native-text PDFs only |
| `ocr` | core + svc-surya, svc-tesseract, svc-easyocr, svc-doctr | Scanned PDFs and images |
| `pdf` | core + svc-docling, svc-mineru | Text-layer PDFs with complex layout |
| `full` | all of the above + svc-pandoc | Full processing capability |
| `anythingllm` | core + svc-anythingllm | Local OpenAI-compatible chat backend (no GPU) |
| `vllm` | core + svc-vllm | GPU inference server (requires NVIDIA GPU) |
| `localai` | core + svc-localai | OpenAI-compatible CPU/GPU inference server |
| `llamacpp` | core + svc-llamacpp | Lightweight GGUF model inference |

```bash
# GPU machine
docker compose up -d                               # core only
docker compose --profile ocr up -d                # core + OCR
docker compose --profile pdf up -d                # core + PDF
docker compose --profile full up -d               # everything
docker compose --profile anythingllm up -d        # core + AnythingLLM
docker compose --profile vllm up -d               # core + vLLM (GPU required)
docker compose --profile localai up -d            # core + LocalAI
docker compose --profile llamacpp up -d           # core + llama.cpp

# CPU-only machine — add the cpu override file to every command
docker compose -f docker-compose.yml -f docker-compose.cpu.yml up -d
docker compose -f docker-compose.yml -f docker-compose.cpu.yml --profile ocr up -d
docker compose -f docker-compose.yml -f docker-compose.cpu.yml --profile full up -d
```

---

## AI Backend Configuration

Each AI function — **Chat & RAG**, **Embedding**, and **OCR Correction** — can independently use a different backend. This lets you offload workloads and avoid contention when, for example, Ollama is busy embedding during a large document upload.

### Backends

| Backend | How to run | Best for |
|---------|-----------|---------|
| **Ollama** | Installed on host, always available | Default for all functions; embedding and correction |
| **vLLM** | `docker compose --profile vllm up -d` | High-throughput GPU chat with HuggingFace models |
| **AnythingLLM** | `docker compose --profile anythingllm up -d` | Isolating chat from embedding/OCR workloads; no GPU needed |
| **LocalAI** | `docker compose --profile localai up -d` | OpenAI-compatible CPU+GPU server; runs GGUF/GGML models in Docker |
| **LM Studio** | Start via LM Studio desktop app or `./docuai.sh start lmstudio` | Local desktop inference; no Docker needed |
| **llama.cpp** | `docker compose --profile llamacpp up -d` | Lightweight GGUF inference; lowest resource footprint |

### Recommended Split (avoids Ollama contention)

When a large document upload is running, Ollama handles embedding (Stage 5) and optionally OCR correction (Stage 4). Routing chat through a separate backend prevents timeout errors for users asking questions simultaneously.

```
Chat & RAG      → AnythingLLM  (separate process, isolated from upload workload)
Embedding       → Ollama       (fast embedding model — nomic-embed-text)
OCR Correction  → Ollama       (only runs during upload, if enabled)
```

All six backends are independently assignable per function in **Admin → AI Backends**. Settings take effect immediately — no restart needed.

### Configuring AnythingLLM

1. Start AnythingLLM: `docker compose --profile anythingllm up -d`
2. Open http://localhost:3001 → create admin account → create a workspace
3. In AnythingLLM **Settings → LLM Preference**, choose your LLM provider (native llama.cpp, a separate Ollama instance, or any OpenAI-compatible server)
4. In DocuAI **Admin → AI Backends**:
   - Set **Chat & RAG** → AnythingLLM
   - Host URL: `http://localhost:3001/api/openai` *(always include the `/api/openai` path prefix)*
   - API Key: generate one in AnythingLLM **Settings → API Keys**

> **Note:** The host URL must include the full API path prefix.  
> AnythingLLM: `http://localhost:3001/api/openai`  
> Generic OpenAI-compatible server: `http://server:port/v1`

### Configuring vLLM

1. Set `VLLM_MODEL` in `.env` to your HuggingFace model ID (e.g. `Qwen/Qwen2.5-7B-Instruct`)
2. Start vLLM: `docker compose --profile vllm up -d` (downloads the model on first run)
3. In DocuAI **Admin → AI Backends**, set the desired function to vLLM and enter the model name

### Configuring LocalAI

1. Start LocalAI: `./docuai.sh start localai` (or `docker compose --profile localai up -d`)
2. Place GGUF model files in `./data/models/localai/` — LocalAI auto-discovers them
3. In DocuAI **Admin → AI Backends**, set the desired function to LocalAI
   - Host URL: `http://localhost:8080/v1`
   - Model name: matches the filename without the `.gguf` extension

### Configuring LM Studio

1. Open LM Studio desktop app → **Local Server** tab → load a model → click **Start Server**
2. In DocuAI **Admin → AI Backends**, set the desired function to LM Studio
   - Host URL: `http://localhost:1234/v1` (default LM Studio port)
   - Model name: matches the model identifier shown in LM Studio

> LM Studio runs on the host machine (not in Docker). It must be started separately via the app or `./docuai.sh start lmstudio`.

### Configuring llama.cpp

1. Place a GGUF model in `./data/models/llamacpp/`
2. Edit the `svc-llamacpp` service command in `docker-compose.yml` to reference your model file
3. Start: `./docuai.sh start llamacpp` (or `docker compose --profile llamacpp up -d`)
4. In DocuAI **Admin → AI Backends**, set the desired function to llama.cpp
   - Host URL: `http://localhost:8081/v1`

### All-Ollama (default)

No additional setup — Ollama is used for everything out of the box. All six functions default to `ollama` unless changed in Admin.

---

## Desktop Utility Download

The Documents page includes a **Desktop Utility** button that opens a download modal with direct links to the native desktop app installer for each platform:

| Platform | Format | Served from |
|----------|--------|-------------|
| Windows  | `.exe` (NSIS installer) | `/downloads/` via Nginx |
| Linux    | `.AppImage` (portable) | `/downloads/` via Nginx |
| Linux    | `.deb` (Debian/Ubuntu package) | `/downloads/` via Nginx |

Build the desktop app with `bash build.sh --desktop` — installers are placed in `desktop/dist/downloads/` and served automatically via the Nginx static file route.

---

## Document Chunk Editing

Indexed document chunks can be viewed and edited directly from the Documents page:

1. Open a document → click **View Chunks**
2. Click the edit icon on any chunk to modify its text
3. Click **Save** — the chunk is re-embedded and the vector store is updated immediately

If **LLM Correction** is enabled in **Admin → AI Settings**, the edited text is automatically passed through the correction LLM before saving, fixing any remaining OCR errors in the manual edit.

---

## Features

### Four-Tier Role-Based Access Control (RBAC)

DocuAI supports four distinct roles with carefully scoped permissions:

| Role | Access |
|------|--------|
| **Admin** (`admin`) | Full access to every feature — Models, AI Backends, Branding, OCR Engine, Letter Templates, all Divisions, all Documents, all Users |
| **Division Admin** (`division_admin`) | Documents (own division only), Chat, LetterAssist, DocGen, Text Corrector, Web Sources, Cloud Sync, Extraction; create/manage users in own division only |
| **User** (`user`) | Upload documents, Chat (all division data), LetterAssist, DocGen, Text Corrector, Web Sources; documents scoped to own uploads + public docs |
| **Viewer** (`viewer`) | Read-only access to public documents and shared chat sessions; cannot upload, generate, or modify content — suitable for auditors and external stakeholders |

**Division Admin scoping rules:**
- Document list and stats: restricted to documents whose `division_id` matches the admin's own division
- User management: can create `user` or `viewer` accounts only; cannot promote to `division_admin` or `admin`
- Admin Panel: shows User Management tab only; Divisions, OCR, AI Backends, Branding, and Letter Templates tabs are hidden
- Statistics dashboard: counts reflect their division only

**Session management:**
- Force-logout: Admin or Division Admin can terminate any user's active session instantly via **Admin → Users → Force Logout** (Redis blocklist, 24-hour TTL)
- Unblock: Admin can restore access if a user was blocked by mistake
- Password expiry: configurable per-day policy in **Admin → Branding & Security**; users are prompted to change on next login when expired

Central Admins assign users to divisions when creating or editing accounts and can promote users to Division Admin.

### LetterAssist

A dedicated AI writing assistant for drafting formal letters, memos, and professional correspondence — fully local, nothing sent online.

#### Core Features

- Persistent sessions with full conversation history — resume any draft at any time
- Attach supporting documents (PDF, DOCX, TXT, XLSX, etc.) as context — the LLM reads the attachment and incorporates relevant information into the letter
- Streaming responses with keepalive — no "Stream interrupted" errors even for long non-English output
- Session list in the sidebar with auto-generated titles; delete sessions to keep the workspace tidy
- RAG context injection — when no document is attached, LetterAssist automatically searches your indexed document knowledge base for relevant information to ground the letter
- Per-session **model selector** — choose any installed model from the toolbar dropdown; defaults to the server-configured default model
- Uses the same configurable chat backend as RAG chat (Ollama / vLLM / AnythingLLM / LocalAI / LM Studio / llama.cpp)
- **Feature access control** — Admin can independently enable or disable LetterAssist access for User and Viewer roles from **Admin → Feature Access**; Admin and Division Admin always retain access

#### Admin-Managed Letter Templates

Admins can create and manage a library of reusable letter format templates stored in the database:

- Go to **Admin → Letter Templates** to create, edit, preview, and delete templates
- Each template has a **name**, **category** (e.g. "Immigration & Visa", "Employment", "Legal & Government"), an optional **description** shown to users, and a **body** — the actual letter format with `[PLACEHOLDER]` fields
- Templates are organised by category for easy browsing
- Changes take effect immediately — no restart needed

#### Official Government Letterhead Templates

Each admin template supports a full three-logo letterhead header for official correspondence:

- **Three logo upload slots** — Left logo (e.g. G20 India), Centre logo (Government emblem), Right logo (department branding) — uploaded via drag-and-drop in the **Letterhead** tab of the template editor
- **Bilingual organisation header** — multi-line text block (Hindi/English) with organisation name, address, phone, and email — centred below the logos
- **Horizontal separator rule** — automatically drawn between the letterhead and the letter body
- **Live preview** in the admin template editor shows the letterhead exactly as it will appear in the exported DOCX
- **Mini letterhead strip** displayed on each template card in the user-facing template picker (both sidebar panel and intent-triggered modal) — users see logos and the first line of the org header before selecting
- Logo uploads are stored in `uploads/letter_logos/`; API returns `has_logo_left/center/right` boolean flags rather than file paths

#### Letterhead DOCX Export

When a template with letterhead is active for the session, clicking **Export as DOCX** generates a fully formatted official letterhead document:

- **A4 page layout** with standard government margins
- **Three-column logo row** — logos aligned left / centre / right using a borderless table
- **Centred org header block** in Times New Roman 9pt
- **Full-width horizontal rule** separating letterhead from body
- **Letter body rendered with semantic formatting** — Subject lines bold, signature blocks right-aligned, bullet and numbered lists indented with Word list styles, File No / Date header row with tab-preserved alignment
- **Content cleaning** — strips LLM artefacts (`=== DRAFT DOCUMENT ===` wrappers, `=== END OF DRAFT ===`), removes trailing "Note:" disclaimers, converts markdown (`**bold**`, `*italic*`, `# heading`, `---`) to plain readable text
- **Download filename** always follows the pattern `draft_YYYYMMDD_HHMMSS.docx` — unique and sortable on every export

#### Template-Driven Draft Generation

When a user asks to draft a letter, the system detects the intent and presents matching templates before generating:

1. User types a message like *"Prepare a formal visa application letter"*
2. System detects the draft intent automatically
3. A **template selection modal** appears showing all available categories and templates with descriptions and previews
4. User selects a template — the template body is injected as the letter format; the LLM fills in the content based on the user's instructions (MODE 1: format-fill)
5. Or user clicks **Skip — Draft from Scratch** to generate without a template (MODE 4: free composition)

Templates can also be accessed explicitly from the **Templates** toolbar button — selecting a template loads its body as a draft document (shown as "Draft loaded: Template Name"), then the user describes what to fill in.

#### Comprehensive Body Generation

The LLM is instructed to produce thorough, complete letter bodies regardless of letter type:

- Covers all relevant aspects — purpose, background, core matter, supporting details, action required, and closing — using as many paragraphs as the topic demands; no fixed paragraph cap
- Works for **all letter types** — government orders, circulars, notices, business letters, requests, complaints, legal correspondence, resignation, appreciation, and any other kind
- Tone automatically matched to letter type (formal/official, empathetic, assertive, cordial, etc.)
- Bullet points and numbered lists generated where they naturally improve clarity (e.g. enclosures, conditions, action items)
- No trailing "Note:" disclaimers or placeholder advisory text in the output

#### Writing Toolkit

| Tool | Description |
|------|-------------|
| **Model Selector** | Choose any installed model from the toolbar dropdown for the current session |
| **Template Library** | Browse and load admin-created letter templates by category; mini letterhead preview shown on each card |
| **Smart Reply** | Upload a received letter → get 3 AI-generated reply starter options (Agree, Dispute, Request Info) |
| **Key Info Extractor** | Automatically extracts names, dates, reference numbers, deadlines, amounts, and addresses from an uploaded document; click any item to insert it into your message |
| **Tone Analyzer** | Analyzes formality (1–10 scale), sentiment, and reading grade of any assistant-generated letter; includes one-click nudge buttons to make it more or less formal |
| **Paste & Rephrase** | Paste any text and apply quick actions: Rephrase, Fix Grammar, Make Formal, Make Concise, Expand, Summarise, Improve Tone, Translate to English |
| **Side-by-side Diff** | After a Paste & Rephrase action, shows original vs improved text with word-level highlighting of additions and removals |
| **Version History** | Save snapshots of assistant responses; restore any previous version back into the chat as a new message |
| **Pin / Star** | Pin any assistant message as the "final version" — highlighted with a gold border for easy reference |
| **Export as DOCX** | Download any assistant letter as a Word document; automatically uses the official letterhead format when a template with logos is active; filename is always `draft_YYYYMMDD_HHMMSS.docx` |
| **Copy** | Copy any assistant response to the clipboard |

#### Four Operating Modes (auto-detected)

| Mode | Trigger | Behaviour |
|------|---------|-----------|
| **1 — Template/Format Fill** | An admin template is selected, or a letter/form structure is uploaded | Reproduces the template line-by-line; fills placeholders from user instructions; generates comprehensive body content; preserves tabs, indentation, and File No/Date header rows |
| **2 — Reference Document** | A non-letter document is uploaded (report, policy, notification) | Extracts relevant facts and uses them to compose a professional letter or reply |
| **3 — Content Correction** | User pastes text and asks to correct/improve/translate it | Applies grammar, tone, formality, and clarity improvements; returns the corrected version |
| **4 — From-Scratch** | No document attached; user describes the letter topic | Searches indexed documents for relevant context automatically; composes using professional knowledge with `[TO BE FILLED]` placeholders for unknown specifics |

### Document Generator (DocGen)

Generate structured multi-page documents from a natural-language prompt:

- **Four output formats:** PDF (searchable, styled), DOCX (editable Word), XLSX (Excel), and PPTX (PowerPoint with themed slide templates)
- **Prompt-driven generation** — describe the document type, content, and style; the LLM produces the full draft
- **Model selector** — choose any installed model from the Advanced options panel; defaults to the server-configured default model
- **Tone selector** — five writing registers: Formal, Professional, Simple, Persuasive, Academic
- **Length control** — Short (400–600 words), Medium (900–1 200 words), Long (2 000–3 000 words)
- **Output language** — 16 languages including English, Arabic, French, Spanish, German, Hindi, Tamil, Mandarin Chinese, Japanese, and more; non-Latin scripts stream reliably without "Stream interrupted" errors
- **Outline-first mode** — generate a structured outline first, review and edit it, then produce the full document from the refined outline
- **Section regeneration** — in rendered-preview mode, hover any `##`-level section to regenerate it with an optional custom instruction; streamed in-place and spliced back into the document
- **Rendered preview toggle** — switch between raw markdown (monospace) and a formatted ReactMarkdown view with table and list rendering
- **Copy as Markdown** — copy the full generated content to the clipboard in one click
- **Multi-document RAG context** — select specific indexed documents as source material so the LLM grounds the output in your knowledge base
- **Expanded prompt templates** — 4 domain-specific categories per format with 3–4 curated starter prompts per category
- **PPTX slide themes** — 6 visual themes: Executive Dark, Corporate Blue, Clean Light, Ocean Teal, Forest Green, Crimson Pro
- **Reference document upload** — attach a PDF, DOCX, XLSX, or TXT file; the LLM generates the output directly from its contents
- **Pin / star history** — star past generations; pinned items sort to the top of the history sidebar
- One-click download immediately after generation; re-download any previous generation from history
- Generation history with title, prompt, format, tone, and timestamp; delete individual entries
- **Feature access control** — Admin can independently enable or disable DocGen access for User and Viewer roles from **Admin → Feature Access**
- Available to all roles (admin, division_admin, user, viewer) subject to feature access settings

### Text Corrector

Convert any uploaded file to a clean, searchable output using the existing OCR pipeline plus an optional LLM correction pass:

- **Supported input formats:** PDF (searchable or scanned), DOCX, DOC, ODT, RTF, TXT, MD, CSV, PNG, JPG, JPEG, TIFF, BMP, WEBP (up to 50 MB)
- **Output formats:** Searchable PDF, DOCX (editable Word), plain TXT — all generated simultaneously; user downloads whichever they need
- **LLM correction:** optional post-OCR LLM pass using a **dedicated, independently configured backend** — separate from the document-indexing correction backend so it does not compete with RAG workloads
- **No content stored in DB** — only file metadata (name, type, size, status, timestamps, file paths) is persisted; all actual content lives in output files on disk
- Real-time job status: `pending → extracting → correcting → exporting → completed`
- Admin configures the dedicated Text Corrector backend from **Admin → AI Backends → Text Corrector Backend**
- Available to all roles

### Document Versioning

Track the full history of changes to any uploaded document:

- Each upload creates version 1; subsequent re-uploads of the same document bump the `version_number`
- **Save snapshot** — create a manual version checkpoint from the Documents page (History button per document)
- **Version history modal** — lists all snapshots with version number, filename, page count, chunk count, and date
- Version records are linked to the document and user who created them; stored in `document_versions`

### Document Expiry

Control the lifecycle of time-sensitive documents:

- Set an expiry date on any document from the Documents page (CalendarClock button)
- Expired documents are flagged (`is_expired = true`) and surfaced in an admin-accessible list (`GET /api/documents/expired`)
- Clear expiry at any time to restore normal status
- Useful for contracts, compliance documents, and time-limited access materials

### Per-Document Access Control

Fine-grained user-level access grants per document:

- Grant individual users `can_read` and/or `can_chat` permission on a specific document (ShieldCheck button in Documents page)
- Revoke access per user at any time
- Access grants are stored in `document_access` and enforced by the `_doc_access_filter` query helper across all document-serving endpoints
- Available to Division Admin and above

### Knowledge Gap Tracking

Automatic detection and admin resolution of unanswered questions:

- Any RAG query that returns no results above the relevance threshold is recorded as a knowledge gap (`query`, `max_score`, `result_count`, `user_id`, `division_id`, `created_at`)
- **Admin → Knowledge Gaps panel** — lists unresolved gaps with query text, result count, max similarity score, and date
- Admins can mark any gap as resolved with an optional resolution note
- Toggle to view resolved gaps for audit purposes
- Helps identify content that should be added to the knowledge base

### Chat History Search

Server-side full-text search across all chat sessions:

- Type in the session sidebar search box to query session **titles** and **message content** simultaneously
- Results are debounced (400 ms) and returned from `GET /api/chat/search?q=...`
- Clicking a result navigates directly to that session
- Works across the current user's full history

### Inline Citation Badges

Source references rendered as interactive UI elements in chat responses:

- The RAG pipeline injects `[1]`, `[2]` … markers into LLM responses at the point where a source was used
- The chat UI parses these markers and renders them as clickable superscript badges
- Clicking a badge highlights the corresponding source document chip in the sources panel
- Provides transparent attribution so users can trace every claim back to a specific document or web chunk

### Multi-Document Focused Chat

Scope a chat session to a specific subset of your indexed documents:

- Toggle multi-document mode via the Files icon in the chat empty state
- A checkbox selector lets you pick any combination of indexed documents
- The selected `document_ids` array is sent with each message; the retrieval pipeline post-filters results to those documents only
- Combine with division/category scoping for precise, context-controlled Q&A

### AI Backend Routing

- Three functions (Chat, Embedding, OCR Correction) each have an independently configurable backend: Ollama, vLLM, or AnythingLLM
- **Text Corrector** has its own dedicated backend slot — configure it separately to avoid contention with the upload pipeline
- Switching backends takes effect immediately — no restart needed (settings are cached for 30 seconds)
- Admin configures backends from **Admin → AI Backends**

### Login Flexibility

- Users can sign in with either their **username** or **email address** — whichever they prefer
- Passwords are hashed client-side (SHA-512) before transmission and stored as `bcrypt(sha512(plain))` — plain-text passwords never leave the browser

### Multimodal Vision-Language Chat

- Attach images directly in the chat interface for visual analysis and contextual Q&A alongside your documents.
- Backend seamlessly handles image payloads for Vision-Language Models (VLM) like Qwen-VL.

### High-Performance Reindexing & RAG Pipeline

- **Native PDF Fast Path**: PDFs with selectable text skip Stage 1 (OCR) and Stage 4 (LLM correction) entirely. A pdfminer.six pre-flight probe checks char density (≥ 300/page), word density (≥ 60/page), and garbage ratio (≤ 5%) — all three must pass.
- **DB-configured context sizes**: Embedding model context length (`embed_context_length`) and reranker context length (`reranker_context_length`) are stored in the database and auto-populated when the model is changed in Admin — no hardcoded values. Chunk size is validated against the embedding model's context window automatically.
- **Memory-Safe GPU Reindexing**: Uses Celery task isolation, manual garbage collection, and aggressive caching to prevent VRAM exhaustion and OOM crashes during heavy document indexing.
- **Accurate Retrieval**: Hybrid vector + BM25 search with cross-encoder reranking ensures high-quality, relevant context injection for RAG interactions.
- **Multilingual Embeddings**: Embedding retry-with-halving handles Indian and CJK scripts where character-to-token ratios are lower than Latin text — automatically retries with progressively shorter text on Ollama context-length errors. The initial truncation ratio is script-aware (0.5× for CJK/Indic, 2.0× for short contexts, 2.5× for long contexts) to avoid overflow on the first attempt.
- **Flexible Reranker**: Swap the cross-encoder model via `RERANKER_MODEL` env var. Tested with `ms-marco-MiniLM-L-6-v2`, `jinaai/jina-reranker-v2-base-multilingual`, and `mixedbread-ai/mxbai-rerank-large-v1`. Degrades gracefully to RRF order if the model fails to load.

### OCR Engine Selection

Admins select the engine from **Admin → OCR Engine** — no restart needed. The engine is stored in the database and read with a 30-second cache.

| Engine | Technology | Best for |
|--------|-----------|---------|
| **Surya** *(default)* | Neural, layout-aware | Multi-column, 90+ languages |
| **Tesseract** | LSTM, system binary | Clean printed text, fast, lightweight |
| **EasyOCR** | CRAFT + CRNN, GPU | General documents, 80+ languages |
| **docTR** | Mindee end-to-end | Document OCR with bounding boxes |
| **Qwen-VL** | Vision-language via Ollama | Complex layouts, formulas, tables |
| **Mistral OCR** | Cloud API | High-accuracy cloud OCR (requires API key) |

### LLM OCR Correction (Stage 4)

An optional LLM pass that fixes common OCR character errors (0↔O, 1↔l, rn↔m, broken words) after the OCR stage. Toggle from **Admin → AI Settings → LLM Correction**.

- Runs on: scanned PDFs, images
- Skipped for: native-text PDFs, DOCX, TXT, CSV
- Skipped automatically for documents exceeding `LLM_CORRECTION_MAX_CHARS` (default: ~20 pages)
- Backend: configured independently in **Admin → AI Backends → OCR Correction**
- Also applied when saving manual chunk edits (if enabled)

### SSE Streaming Reliability

All three streaming endpoints (Chat, DocGen, LetterAssist) use a hardened SSE pattern:

- A top-level `try/except` wraps the entire generator body — any unhandled exception yields a well-formed `{"type":"error"}` event instead of resetting the TCP connection
- `done` is always emitted unconditionally at the very end, even after an error — the browser never sees "Stream interrupted — the server may have closed the connection"
- DB history persistence is isolated in a separate `async with AsyncSessionLocal()` block after `done` is sent, so a commit failure cannot corrupt the client-visible stream
- Error events use `ensure_ascii=True` serialisation — safe for all Unicode content including Tamil, Arabic, and CJK scripts

### API Gateway Protection

- All traffic routed through Nginx (port 80) — backend never exposed directly
- Nginx stamps every proxied request with `X-Internal-Token`; the header cannot be forged by clients
- FastAPI rejects any `/api/*` request missing the correct token with `403 Forbidden`
- **Rate limiting**: login endpoint capped at 5 req/min per IP; all other API routes at 60 req/min
- Swagger UI disabled in production (`DEBUG=False`)
- Only `GET /api/health` is exempt from token validation

### Session Management

- JWT access token expires after 60 minutes
- Session warning modal appears 5 minutes before expiry
- User can extend the session up to **4 times × 15 minutes each**
- After max extensions, session ends and user must log in again
- Any 401 response (including admin force-logout) triggers immediate re-login
- Token JTI is Redis-blocklisted on logout

### Document Classification

- Hierarchical: **Division → Category → Sub-category → Document**
- Admins manage the hierarchy from the Admin Panel
- Division/category metadata stored on every pgvector chunk
- RAG queries automatically scoped to selected Division/Category
- Chat interface lets users pick scope before asking questions

### Search Pipeline

```
Query
  │
  ▼ Query rewriting (abbreviation expansion + vague follow-up enrichment)
  │
  ▼ pgvector ANN search  (cosine similarity, HNSW index)
  │   top 15 document chunks + top 10 web chunks
  │   score threshold: 0.30
  │
  ▼ BM25 keyword scoring  (hybrid: 70% vector + 30% keyword)
  │
  ▼ Cross-encoder rerank
  │   Default: ms-marco-MiniLM-L-6-v2 (fast, English)
  │   Multilingual: jinaai/jina-reranker-v2-base-multilingual (100+ languages)
  │   Alternative: mixedbread-ai/mxbai-rerank-large-v1
  │   Falls back to RRF order if model fails to load
  │
  ▼ Top results → LLM context → streaming response (via configured chat backend)
```

### Cloud Source Integration

Connect external cloud storage as document source inputs that sync and auto-index locally:

- **Supported providers:** Amazon S3, Google Drive, Dropbox
- Add a connection URI and optional credentials from **Documents → Cloud Sources**
- Files are downloaded and indexed through the same 5-stage processing pipeline as manual uploads
- Sync modes: `manual` (on-demand) or scheduled (`hourly` / `daily`)
- Per-source file list shows sync status, file sizes, and link to the indexed document

### Structured Data Extraction

Extract specific fields from one or more documents simultaneously and export the results as structured data:

- Define custom fields with a name and description (e.g. "Invoice Number", "Total Amount")
- AI reads each document via RAG context and extracts field values to a JSON object
- Bulk extraction across multiple documents in one request
- Export results as **JSON** or **CSV** for downstream processing
- Available from the **Extraction** tab (Division Admin and above)

### Template Variable Form Wizard

Automates filling in letter template placeholders before generation:

- Every admin-created letter template can contain `[PLACEHOLDER]` markers (e.g. `[RECIPIENT_NAME]`, `[DATE]`, `[REFERENCE_NUMBER]`)
- `GET /api/letter-assist/templates/{id}/variables` parses the template body and returns the list of required variables, excluding auto-filled fields such as `DATE` and `SUBJECT`
- The LetterAssist UI surfaces a pre-generation form where users fill in each variable value before triggering the LLM draft
- Ensures the model receives a fully populated template rather than a format with unfilled placeholders

### Mail Merge / Bulk Letter Generation

Generate personalised letters at scale from a single template:

- Go to **Mail Merge** in the sidebar → select a template → fill a recipient table (one row per recipient)
- Add up to **50 rows** per batch; each row is an independent set of `[PLACEHOLDER]` values
- Click **Generate All** — the backend substitutes placeholders per row and streams each letter through the LLM sequentially
- Results displayed in an accordion: expand any row to read, copy, or download the individual letter as `.txt`
- **Download All** exports every generated letter as a single `.txt` file with headers separating each result
- Suitable for official circulars, appointment letters, notices, and any scenario requiring personalised bulk correspondence

### Document Comparison

AI-powered side-by-side analysis of any two indexed documents:

- Go to **Compare Docs** → pick Document A and Document B from indexed documents
- Choose comparison aspects via chip toggles: *Purpose & Scope*, *Key Differences*, *Similarities*, *Dates & Versions*, *Recommendations* — or type a custom aspect
- Streams the analysis via SSE; the UI renders the response in Markdown with live token output
- A meta header identifies both documents (title, filename, ID) at the top of the comparison
- Backed by `/api/compare` which retrieves the top-6 chunks from each document via pgvector and feeds them as dual-context to the configured chat LLM

### Auto-Classification & Tagging

Every uploaded document is automatically classified by the LLM during indexing (Stage 5 — categorise):

- The `stage_categorize` task prompts the LLM to return:
  - `title` — extracted document title
  - `summary` — 2–3 sentence abstract
  - `tags` — relevant keyword tags
  - `classification` — one of: Policy, Circular, Order, Notice, Report, Contract, Letter, Form, Manual, Act, Notification, Tender, Invoice, Email, Other
  - `confidence` — float 0.0–1.0 representing model certainty
- `doc_classification` and `classification_confidence` are persisted to the `documents` table and displayed as a badge in the Documents page
- No manual tagging required — classifications are applied automatically on every upload and re-index

### Document Health Score

A 100-point quality score computed per document to surface indexing and metadata gaps:

- Trigger: click the **Health** button (heart icon) on any document row in the Documents page; pass `?refresh=true` to force recalculation
- Score is computed by `compute_health_score` Celery task across 8 criteria:

| Criterion | Max points |
|-----------|-----------|
| Indexed in pgvector | 20 |
| Has title | 15 |
| Has tags | 15 |
| Has description | 10 |
| Assigned to a division | 10 |
| Page count ≥ 1 | 10 |
| Chunk count ≥ 5 | 10 |
| Has a doc_type | 5 |
| No expiry or expiry > 30 days away | 5 |

- Results are stored in `health_score`, `health_issues` (JSONB list of failed criteria), and `health_checked_at`
- The Documents page shows a colour-coded badge: **green** (≥ 70), **yellow** (≥ 40), **red** (< 40)

### Semantic Search Dashboard

A dedicated full-text + vector search interface separate from the RAG chat:

- Go to **Search** → enter a query → results return immediately (no LLM, direct retrieval)
- Filter by **document type** (dropdown from all indexed doc types) and **result limit** (10 / 25 / 50)
- Each result shows filename, page number, a relevance score badge (colour-coded by confidence), and source type icon (document or web)
- Backed by `POST /api/search` which runs the same hybrid pgvector + BM25 pipeline used by the chat RAG, returning the top matching chunks with scores
- Useful for quickly locating a specific passage without starting a chat session

### Knowledge Base / FAQ Builder

A structured repository of curated Q&A articles accessible to all authenticated users:

- **All users** can browse, search, and read KB articles from the **Knowledge Base** page
- **Admins** can create, edit, and delete articles with a title, content (Markdown), answer, category, and tags; view count tracked automatically
- **Promote from chat** — any chat Q&A pair can be promoted to a KB article via `POST /api/kb/promote` (admin only); provides a one-click way to convert useful RAG answers into searchable reference articles
- Articles can be filtered by tag and searched by title/content
- `GET /api/kb/tags/all` returns a distinct tag list for the filter dropdown
- Articles set to `is_active = false` are hidden from non-admin users

### Audit Log

A tamper-evident record of all significant admin and user actions across the platform:

- Accessible at **Audit Log** (Central Admin only)
- Every call to admin-tier endpoints records an entry via the `log_action()` helper: `user_id`, `username`, `action` (e.g. `create_user`, `delete_document`, `change_settings`), `target_type`, `target_id`, `detail`, `ip_address`, `timestamp`
- **Filterable** by action type (dropdown of all distinct actions) and username (text search)
- **Paginated** — loads in pages of 50 with forward/back navigation
- **Clear old logs** — admin can delete entries older than N days (default 90) via a single button
- Backed by `/api/audit` with `GET /audit` (list + filter), `DELETE /audit/clear`, `GET /audit/actions`

### Document Expiry Notifications

Automated in-app alerts before documents expire:

- A **Celery beat** task (`notify_expiry_soon`) runs **daily** and scans for documents whose `expiry_date` falls within the next 30 days
- Any document owner who has not already received an expiry warning in the past 20 hours receives an `expiry_warning` notification
- Notifications appear in the **Notifications** page (bell icon in sidebar with a red unread-count badge)
- The badge polls every 60 seconds and shows `9+` when the count exceeds 9
- Users can mark individual notifications as read, mark all as read, or delete them; admins can also push broadcast notifications to all users or target a specific user via `POST /api/notifications/push`

### Usage Analytics Dashboard

Platform-wide usage statistics for admins:

- Accessible at **Analytics** (Admin / Division Admin)
- **Summary cards**: total documents, new docs this week, active users, chat sessions, total queries, letters generated, KB articles, open knowledge gaps, expiring-soon count, storage used, total pages, total chunks
- **Bar charts** — documents uploaded and chat queries over the last 30 days (pure CSS, no external chart library)
- **Top Documents** — ranked by chat session count (most accessed)
- **Top Users** — ranked by combined chat + letter sessions
- **Document Type Breakdown** — CSS progress-bar breakdown of doc types by count
- **Knowledge Gaps** — top 10 unanswered queries with max similarity score and resolved status
- Data sourced from 8 dedicated endpoints under `/api/analytics/`

### Email Import

Import `.eml` (RFC 2822) and `.msg` (Outlook) email files directly into the document library:

- **Admin-only** — the **Import Email** button appears in the Documents page only for Admin and Division Admin roles
- Accepts `.eml` and `.msg` files up to the configured `MAX_UPLOAD_SIZE_MB` limit
- Subject line and sender are extracted from the email headers and stored as the document title and description
- The email is saved to disk and queued through the same 5-stage Celery pipeline as any other upload (OCR, normalisation, embedding)
- Backed by `POST /api/documents/import-email` (requires `get_current_admin` dependency)

### Scheduled Web Recrawl & Change Alerts

Automatically keep crawled web sources fresh on a configurable schedule:

- Each web source can be set to auto-recrawl at **6 h / 12 h / daily / weekly** intervals from the **Web Sources** page (dropdown per source)
- The `recrawl_interval_hours` field is set via `PATCH /api/web-sources/{id}` and stored in the `web_sources` table
- A **Celery beat** task (`recrawl_web_source`) checks all sources with a non-null interval and re-crawls those whose `last_crawled_at` is older than their interval
- On completion, the source owner receives a **`recrawl_done`** in-app notification with a link to `/web-sources`
- The **Web Sources** page shows "Last crawled X ago" next to each source using `last_crawled_at`
- Set interval to **No auto-recrawl** to disable scheduling for a specific source at any time

### App Branding

Admins can fully white-label the application via **Admin → Branding & Security**:
- App name, tagline, logo (PNG/SVG), favicon
- Primary colour (hex picker — updates buttons, highlights, accents)
- Support email link on login page
- Password expiry policy

---

## Configuration

All settings in `.env`:

| Variable | Default | Description |
|----------|---------|-------------|
| `POSTGRES_USER` | `docuai` | Database user |
| `POSTGRES_PASSWORD` | — | Database password — **change before deploy** |
| `POSTGRES_HOST` | `db` | PostgreSQL host |
| `POSTGRES_PORT` | `5432` | PostgreSQL internal port |
| `OLLAMA_HOST` | `http://host.docker.internal:11434` | Ollama on host |
| `OLLAMA_EMBED_HOST` | *(falls back to OLLAMA_HOST)* | Separate Ollama instance for embeddings (optional) |
| `DEFAULT_MODEL` | `llama3.2` | Default Ollama chat / correction model |
| `EMBEDDING_MODEL` | `nomic-embed-text` | Ollama embedding model |
| `REDIS_URL` | `redis://redis:6379` | Redis service |
| `SECRET_KEY` | — | JWT signing key — **minimum 32 random characters** |
| `INTERNAL_API_TOKEN` | — | Nginx ↔ backend shared secret |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `60` | JWT access token lifetime |
| `REFRESH_TOKEN_EXPIRE_DAYS` | `7` | Refresh token lifetime |
| `OCR_ENGINE` | `surya` | Default OCR engine (overridden by DB setting) |
| `VISION_OCR_ENGINE` | `surya` | OCR engine for image files |
| `DOCLING_MAX_PAGES` | `80` | Skip Docling for PDFs larger than this |
| `MAX_UPLOAD_SIZE_MB` | `100` | Max file size per upload |
| `UPLOAD_DIR` | `/app/uploads` | Upload storage path inside container |
| `LLM_CORRECTION_MAX_CHARS` | `40000` | Max document size for Stage 4 LLM correction (~20 pages). Set to `0` to disable the limit. |
| `HF_TOKEN` | — | HuggingFace token (for gated models) |
| `MISTRAL_API_KEY` | — | Mistral API key (for Mistral OCR engine) |
| `MISTRAL_OCR_MODEL` | `mistral-ocr-latest` | Mistral OCR model name |
| `QWEN_VL_MODEL` | `qwen2.5vl:7b` | Qwen-VL model name in Ollama |
| `VLLM_HOST` | `http://svc-vllm:8000` | vLLM container URL (internal Docker network) |
| `VLLM_MODEL` | `Qwen/Qwen2.5-7B-Instruct` | HuggingFace model ID to load in vLLM |
| `VLLM_MAX_MODEL_LEN` | `8192` | vLLM max context window (lower = less VRAM) |
| `ANYTHINGLLM_HOST` | `http://svc-anythingllm:3001/api/openai` | AnythingLLM API URL — include `/api/openai` path prefix |
| `ANYTHINGLLM_JWT_SECRET` | *(placeholder)* | AnythingLLM internal JWT secret — **change before deploy** |
| `LOCALAI_HOST` | `http://svc-localai:8080` | LocalAI container URL (internal Docker network) |
| `SURYA_SERVICE_URL` | `http://svc-surya:8000` | Surya microservice URL |
| `TESSERACT_SERVICE_URL` | `http://svc-tesseract:8000` | Tesseract microservice URL |
| `EASYOCR_SERVICE_URL` | `http://svc-easyocr:8000` | EasyOCR microservice URL |
| `DOCTR_SERVICE_URL` | `http://svc-doctr:8000` | docTR microservice URL |
| `DOCLING_SERVICE_URL` | `http://svc-docling:8000` | Docling microservice URL |
| `MINERU_SERVICE_URL` | `http://svc-mineru:8000` | MinerU microservice URL |
| `PANDOC_SERVICE_URL` | `http://svc-pandoc:8000` | Pandoc microservice URL |
| `ADMIN_USERNAME` | `admin` | First-boot admin username |
| `ADMIN_EMAIL` | `admin@docuai.local` | First-boot admin email |
| `ADMIN_PASSWORD` | `Admin@1234!` | First-boot admin password — **change immediately** |

**Generating secrets:**

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"   # SECRET_KEY
python -c "import secrets; print(secrets.token_urlsafe(32))"   # INTERNAL_API_TOKEN
python -c "import secrets; print(secrets.token_urlsafe(32))"   # ANYTHINGLLM_JWT_SECRET
```

After updating `.env`:

```bash
docker compose up -d --build nginx backend
```

---

## Project Structure

```
DocuAI/
├── docuai.sh                        Interactive management script (start/stop/status/logs/desktop)
├── build.sh                         BuildKit build script
├── docker-compose.yml
├── .env
│
├── nginx/
│   └── nginx.conf.template          Nginx config — envsubst injects INTERNAL_API_TOKEN
│
├── docker/
│   └── init.sql
│
├── services/                        OCR / PDF microservices
│   ├── surya/                       Surya OCR (DetectionPredictor / RecognitionPredictor)
│   ├── tesseract/                   Tesseract OCR
│   ├── easyocr/                     EasyOCR
│   ├── doctr/                       docTR
│   ├── docling/                     Docling PDF extractor (layout-aware)
│   ├── mineru/                      MinerU text-layer extractor (PyMuPDF)
│   └── pandoc/                      Pandoc markdown normaliser
│
├── desktop/                         Electron desktop uploader
│   ├── launch.sh                    Auto-install + launch script
│   ├── main.js                      Electron main process + all HTTP logic
│   ├── preload.js                   Secure IPC bridge (contextBridge)
│   ├── package.json
│   └── renderer/
│       ├── index.html
│       ├── app.js                   Upload UI + session enforcement
│       └── styles.css
│
├── backend/
│   ├── Dockerfile.cpu               Backend web service (CPU)
│   ├── Dockerfile.gpu               Celery worker (GPU)
│   ├── Dockerfile.gpu.base          Heavy base layer — PyTorch CUDA
│   ├── requirements.cpu.txt
│   ├── requirements.gpu.txt
│   └── app/
│       ├── main.py                  FastAPI entry + gateway middleware + schema bootstrap
│       ├── bootstrap.py             First-boot admin seeder (idempotent)
│       ├── worker.py                Celery task chain (5-stage pipeline)
│       ├── core/
│       │   ├── config.py            Settings (reads .env)
│       │   ├── database.py          Async SQLAlchemy
│       │   ├── runtime_config.py    30s-cached DB reader (backends, models, OCR engine, context sizes)
│       │   ├── redis_client.py      Redis connection + JTI blocklist
│       │   └── security.py         JWT + bcrypt + session extension logic
│       ├── models/
│       │   ├── user.py              User + UserRole (admin / division_admin / user / viewer)
│       │   ├── document.py          Document + Chat + Division + Category models
│       │   ├── settings.py          AppSettings (branding, OCR engine, AI backends, context lengths)
│       │   ├── letter.py            LetterSession + LetterMessage + LetterTemplate
│       │   ├── doc_gen.py           DocGenHistory
│       │   └── text_correction.py   TextCorrectionJob (metadata only — no content)
│       ├── api/
│       │   ├── _sse.py              Shared SSE helper — err_event() used by all streaming endpoints
│       │   ├── auth.py              Login, logout, extend-session, /me
│       │   ├── documents.py         Upload, list, delete, reindex, chunk edit, versioning, expiry, access control, email import, health score
│       │   ├── chat.py              Streaming RAG chat + sessions + history search + knowledge gaps
│       │   ├── divisions.py         Divisions + categories + subcategories
│       │   ├── users.py             Profile + self-service password change
│       │   ├── admin.py             Admin CRUD — users (division-scoped), divisions, categories; stats
│       │   ├── settings.py          Branding + OCR engine + AI backends + context length overrides
│       │   ├── letter_assist.py     LetterAssist — sessions, streaming, templates CRUD, rephrase, smart reply, tone, template variables, mail merge
│       │   ├── doc_gen.py           DocGen — stream, outline, regen-section, pin, history (PDF/DOCX/XLSX/PPTX)
│       │   ├── text_corrector.py    Text Corrector upload, job tracking, multi-format download
│       │   ├── search.py            Semantic search — hybrid pgvector+BM25, doc-type filter
│       │   ├── compare.py           Document comparison — SSE streaming dual-context LLM diff
│       │   ├── notifications.py     In-app notifications — CRUD, push (admin), mark-read, unread count
│       │   ├── knowledge_base.py    KB articles — CRUD (admin write, all read), promote from chat, tag list
│       │   ├── analytics.py         Usage analytics — summary, docs/chats over time, top docs/users, storage, gaps
│       │   ├── audit_log.py         Audit log — log_action() helper, filterable list, clear old logs
│       │   └── websources.py        Web source crawl management + PATCH recrawl interval
│       └── services/
│           ├── document_processor.py  5-stage pipeline + Stage 4 LLM correction
│           ├── ocr_client.py          HTTP client for all OCR microservices
│           ├── extractor.py           Per-format text extractors
│           ├── embedding.py           Embedding client — script-aware truncation, retry-with-halving
│           ├── vector_store.py        pgvector layer (chunk store + update + search)
│           ├── pdf_service.py         Indexing entry + hybrid search
│           ├── web_search.py          Web chunk indexing + search
│           ├── ai_service.py          RAG stream — query rewrite + chat; context length catalogue
│           ├── letter_docx.py         Letterhead DOCX generator — 3-logo header, org block, body renderer (bullets, signatures, subject bold)
│           └── text_correction_service.py  OCR extract + optional LLM correct + PDF/DOCX/TXT export
│
└── frontend/
    ├── Dockerfile
    └── src/
        ├── App.tsx                   Routes + RBAC guards (AdminRoute / AdminOnlyRoute)
        ├── store/
        │   ├── authStore.ts          Zustand auth state (user incl. role + division_id)
        │   ├── themeStore.ts
        │   └── settingsStore.ts      App settings + AI backend state
        ├── services/
        │   └── api.ts                Axios client + 401 interceptor; all API modules incl. letter templates
        ├── components/
        │   ├── layout/
        │   │   └── AppLayout.tsx     Sidebar nav — role-aware visibility
        │   └── SessionTimeoutManager.tsx  Warning modal + extend-session
        └── pages/
            ├── LoginPage.tsx
            ├── DocumentsPage.tsx     Upload, chunk viewer + inline editor, versioning, expiry, access control, email import, health score badge
            ├── ChatPage.tsx          Scoped RAG chat; inline citations, history search, multi-doc mode
            ├── LetterAssistPage.tsx  Full letter toolkit — templates, smart reply, rephrase, tone, diff, versions
            ├── MailMergePage.tsx     Bulk letter generation — template picker, recipient table, accordion results, download all
            ├── DocGenPage.tsx        DocGen — format/tone/length/language/outline/regen/pin/multi-doc RAG
            ├── TextCorrectorPage.tsx OCR + LLM correction → searchable output download
            ├── SearchPage.tsx        Semantic search — query bar, doc-type filter, score badges, source type icons
            ├── ComparePage.tsx       Document comparison — doc picker, aspect chips, SSE-streamed Markdown result
            ├── NotificationsPage.tsx In-app notifications — read/unread, mark all read, delete, type-coded colours
            ├── KnowledgeBasePage.tsx KB article browser — search, tag filter, view modal; admin create/edit/delete
            ├── AnalyticsPage.tsx     Usage analytics — stat cards, CSS bar charts, top docs/users, gap table
            ├── AuditLogPage.tsx      Audit log — filterable by action/username, paginated, clear old logs
            ├── WebSourcesPage.tsx    Web source management + recrawl interval selector + last-crawled display
            └── AdminPage.tsx         Central Admin: all tabs incl. Letter Templates; Division Admin: Users only
```

---

## Useful Commands

```bash
# ── Management ────────────────────────────────────────────────────────────────
./docuai.sh                          # interactive menu
./docuai.sh start                    # full stack
./docuai.sh start core               # core only
./docuai.sh start pdf                # core + PDF services
./docuai.sh stop
./docuai.sh status
./docuai.sh urls                     # show service URLs
./docuai.sh logs worker              # tail worker logs
./docuai.sh logs backend
./docuai.sh desktop                  # launch Electron desktop app

# ── AI Backends ───────────────────────────────────────────────────────────────
./docuai.sh start anythingllm        # AnythingLLM (no GPU needed)
./docuai.sh start vllm               # vLLM GPU inference server
./docuai.sh start lmstudio           # LM Studio local server
./docuai.sh start localai            # LocalAI OpenAI-compatible server
./docuai.sh start llamacpp           # llama.cpp lightweight inference
./docuai.sh stop anythingllm
./docuai.sh stop localai
./docuai.sh stop llamacpp

# ── Build ─────────────────────────────────────────────────────────────────────
./build.sh                           # backend + worker + frontend (BuildKit cache)
./build.sh --all                     # base + app + OCR services + desktop + Ollama
./build.sh --base                    # GPU base image only (run once / ML dep changes)
./build.sh --ocr                     # OCR microservices
./build.sh --pdf                     # PDF microservices
./build.sh --desktop                 # Electron desktop app (Windows + Linux)
./build.sh --ollama                  # Install Ollama + pull required/optional models
./build.sh backend                   # rebuild a single compose service
sudo docker compose build svc-surya  # rebuild one microservice directly

# ── AI Backend Profiles (direct docker compose) ───────────────────────────────
docker compose --profile anythingllm up -d    # start AnythingLLM (no GPU needed)
docker compose --profile vllm up -d           # start vLLM GPU server
docker compose --profile localai up -d        # start LocalAI
docker compose --profile llamacpp up -d       # start llama.cpp
docker compose --profile anythingllm stop     # stop AnythingLLM only

# ── Database ──────────────────────────────────────────────────────────────────
docker exec -it docuai_postgres psql -U docuai -d docuai
docker exec -it docuai_postgres psql -U docuai -d docuai -c "\dt"

# Check indexed chunks
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT COUNT(*), metadata->>'filename' FROM document_chunks GROUP BY 2;"

# Check active backends
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT chat_backend, embedding_backend, correction_backend, llm_correction_enabled FROM app_settings WHERE id = 1;"

# Check embedding and reranker context lengths
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT embedding_model, embed_context_length, reranker_model, reranker_context_length FROM app_settings WHERE id = 1;"

# Check active OCR engine
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT ocr_engine FROM app_settings WHERE id = 1;"

# Check Text Corrector dedicated backend
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT text_correction_enabled, text_correction_backend, text_correction_model FROM app_settings WHERE id = 1;"

# Check Text Corrector jobs
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT id, original_filename, status, llm_correction_applied, created_at FROM text_correction_jobs ORDER BY created_at DESC LIMIT 20;"

# List letter templates
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT id, name, category, is_active FROM letter_templates ORDER BY category, name;"

# List users by role and division
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT u.username, u.role, d.name AS division FROM users u LEFT JOIN divisions d ON u.division_id = d.id ORDER BY u.role, u.username;"

# ── Worker / OCR ──────────────────────────────────────────────────────────────
docker compose logs -f worker | grep "Stage 1:"         # see which engine ran
docker compose logs -f worker | grep "Stage 4:"         # LLM correction status
docker compose logs -f worker | grep "Stage 1: page done"
docker compose exec worker nvidia-smi                   # GPU check

# Seed admin account (idempotent)
docker compose exec backend python -m app.bootstrap

# Full reindex
docker compose exec backend python reindex_all.py

# ── OCR microservice health ───────────────────────────────────────────────────
curl http://localhost:8001/health    # adjust port per container mapping

# ── Ollama (host) ─────────────────────────────────────────────────────────────
ollama list
ollama pull llama3.2

# ── AnythingLLM ───────────────────────────────────────────────────────────────
docker compose logs svc-anythingllm   # check startup logs
curl http://localhost:3001/api/ping   # health check

# ── LocalAI ───────────────────────────────────────────────────────────────────
docker compose logs svc-localai
curl http://localhost:8080/v1/models  # list loaded models

# ── llama.cpp ─────────────────────────────────────────────────────────────────
docker compose logs svc-llamacpp
curl http://localhost:8081/v1/models  # check server is responding

# ── LM Studio (host) ──────────────────────────────────────────────────────────
curl http://localhost:1234/v1/models  # check LM Studio server is running
```

---

## Encrypted PostgreSQL Volume

PostgreSQL data is stored in `data/postgres/`. For production, enable LUKS2 encryption:

```bash
sudo apt-get install -y cryptsetup

# One-time setup (creates 4 GB encrypted file)
sudo bash scripts/pg-vol-create.sh

# Normal workflow
sudo bash scripts/pg-vol-open.sh     # unlock before starting Docker
docker compose up -d
docker compose down
sudo bash scripts/pg-vol-close.sh   # lock when done
```

Backup — the encrypted file is safe to copy while locked:

```bash
docker compose down && sudo bash scripts/pg-vol-close.sh
cp data/postgres.enc /backup/postgres-$(date +%Y%m%d).enc
```

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Web app not opening | Check `./docuai.sh status` — nginx and backend must be running |
| `403 Direct API access not permitted` | `INTERNAL_API_TOKEN` mismatch — restart with `docker compose up -d --build nginx backend` |
| Surya `No module named 'surya.model'` | Rebuild: `sudo docker compose build svc-surya && sudo docker compose up -d svc-surya` |
| Surya crash-looping | Check logs: `./docuai.sh logs svc-surya` — ensure GPU memory is available |
| MinerU returns empty | Expected for scanned PDFs — PyMuPDF only extracts the text layer; per-page OCR runs instead |
| Scanned PDF indexed with no text | pdfminer probe may have passed on a mixed PDF — check logs for `Native PDF probe complete` with `is_native=true`; the thresholds (`_MIN_CHARS_PER_PAGE`, `_MIN_WORDS_PER_PAGE`) are in `document_processor.py` |
| Digital PDF going through OCR unnecessarily | pdfminer probe failed — PDF may have sparse text or high garbage ratio; check `Native PDF probe complete` log entry for which threshold failed |
| Docling timeout on large PDFs | Increase `DOCLING_MAX_PAGES` or reduce it to skip Docling for large files |
| OCR producing empty pages | Primary engine returned nothing; Tesseract fallback ran. Check `docker compose logs worker \| grep "fallback"` |
| `PermissionError at /app/models/huggingface` | `data/huggingface` owned by root — fix: `docker run --rm -v "$(pwd)/data/huggingface:/fix" --user root --entrypoint sh redis:7-alpine -c "chown -R 1000:1000 /fix"` |
| GPU not detected in worker | Install NVIDIA Container Toolkit: `sudo nvidia-ctk runtime configure --runtime=docker` |
| `could not select device driver "" with capabilities: [[gpu]]` | No GPU or NVIDIA runtime not configured — use CPU override: `docker compose -f docker-compose.yml -f docker-compose.cpu.yml up -d` |
| CPU-only: services crash on startup with GPU error | Make sure `docker-compose.cpu.yml` is included in every `docker compose` command on GPU-less machines |
| Ollama not reachable | Use `OLLAMA_HOST=http://host.docker.internal:11434` — `localhost` resolves to container |
| Ollama errors during upload + chat | Route chat to AnythingLLM or vLLM (Admin → AI Backends) so embedding and chat don't compete |
| AnythingLLM not reachable from DocuAI | Ensure `ANYTHINGLLM_HOST` includes the path prefix: `http://svc-anythingllm:3001/api/openai` |
| AnythingLLM chat returns 401 | Generate an API key in AnythingLLM Settings → API Keys and enter it in Admin → AI Backends |
| vLLM fails to start | Check `docker compose logs svc-vllm` — ensure `VLLM_MODEL` is set and GPU has enough VRAM |
| LocalAI returns 404 on models | No model files found — place GGUF files in `./data/models/localai/` and restart the container |
| llama.cpp returns connection refused | Container started but no model loaded — update the `command:` in `docker-compose.yml` to point to your GGUF file and restart |
| LM Studio not reachable from DocuAI | LM Studio server is not running — open LM Studio → Local Server → Start Server, then verify port 1234 |
| Stage 4 LLM correction skipped | Enable it in Admin → AI Settings; also check `LLM_CORRECTION_MAX_CHARS` — document may be too large |
| Redis `vm.overcommit_memory` warning | `sudo sysctl -w vm.overcommit_memory=1` + add to `/etc/sysctl.conf` |
| Session expires mid-upload (desktop) | Use the "Extend +15 min" button in the session warning — up to 4 extensions |
| Desktop app won't open (Linux) | Run `export DISPLAY=:0 && ./desktop/launch.sh` or install WSLg |
| Documents not indexing | `./docuai.sh logs worker` — check which stage failed |
| `vector` extension missing | Use `pgvector/pgvector:pg16` image, not `postgres:16-alpine` |
| Division Admin redirected to /chat instead of /dashboard | User's `role` field must be exactly `division_admin` — check DB: `SELECT username, role FROM users;` |
| Viewer can see upload button | Frontend RBAC guard checks `role === 'viewer'` — ensure the user's role in DB is exactly `viewer` |
| Division Admin sees documents from other divisions | Backend `_doc_access_filter` applies `WHERE division_id = ...` — ensure the user has a `division_id` set in the DB |
| LetterAssist sessions not saving | Check that `letter_sessions`, `letter_messages`, and `letter_templates` tables exist — all created automatically on startup |
| LetterAssist "Stream interrupted" for non-English | Fixed in current version — `done` event is always sent regardless of output language or encoding |
| LetterAssist template picker not appearing | Admin must create at least one template in **Admin → Letter Templates** for intent detection to trigger |
| LetterAssist template not showing in picker | Template may be inactive — check `is_active = true` in the `letter_templates` table |
| Letter template body not injected | Ensure `template_id` is sent in the stream request and the template `is_active = true` |
| Letterhead DOCX has no logos | Logo files must exist on disk — check `uploads/letter_logos/` inside the container; re-upload via Admin → Letter Templates → Letterhead tab |
| DOCX export still shows `=== DRAFT DOCUMENT ===` wrapper | Wrapper is stripped by `letter_docx.py`'s `_clean_content()` — ensure you are using the `/letter-assist/export-docx` endpoint, not the generic export |
| DOCX download filename is the session title, not `draft_timestamp.docx` | Ensure you are on the latest frontend build — the `a.download` attribute now always uses a generated timestamp |
| Letter body content is minimal in DOCX | The LLM body expansion instruction is in the user message — restart the backend to pick up the latest system prompt; also ensure the model has sufficient context window |
| LetterAssist model dropdown not appearing | Model list fetched from `/chat/models` — ensure the backend is reachable and at least one model is installed |
| DocGen model chips not appearing in Advanced options | Same as above — `/chat/models` must return a non-empty model list |
| LetterAssist or DocGen not visible for User / Viewer | Check **Admin → Feature Access** — the feature may be disabled for that role; Admin and Division Admin always retain access |
| DocGen download returns 404 | The generated file path may have been cleaned up — regenerate from the history entry |
| DocGen outline returns empty | Ensure the model supports long-form generation; try a shorter prompt or switch to a larger model |
| DocGen section regeneration has no effect | Section heading must match exactly — rendered view parses `## Heading` markers; ensure the original generation used `##`-level headings |
| DocGen "Stream interrupted" for non-English output | Fixed in current version — all streaming endpoints emit `done` unconditionally; ensure you are on the latest build |
| Document version snapshot not appearing | Ensure `document_versions` table exists — created automatically on startup via `CREATE TABLE IF NOT EXISTS` |
| Per-document access changes not enforced | Access control is enforced by `_doc_access_filter` in `documents.py` — check that the `document_access` table was created on startup |
| Knowledge gaps not appearing in admin | Low-score queries are only logged when `result_count == 0` or `max_score < threshold`; try a query that returns no results |
| Chat history search returns no results | Search runs over `title` and `content` columns — ensure the session has at least one message with matching text |
| Text Corrector job stuck in `extracting` | Check worker logs: `./docuai.sh logs worker \| grep "text_correction"` — ensure the uploaded file format is supported |
| Text Corrector LLM correction not running | Enable Text Corrector backend in **Admin → AI Backends → Text Corrector Backend** and set a model |
| Text Corrector PDF download blank | ReportLab requires the output directory to be writable — check container volume mounts |
| Swagger UI not accessible | Set `DEBUG=True` in `.env` and restart backend |
| Rate limit 429 on login | > 5 login attempts/min per IP — wait 1 min or adjust `login_zone` in `nginx.conf.template` |
| DNS failure during build | Add `{"dns":["8.8.8.8","8.8.4.4"]}` to `/etc/docker/daemon.json` and restart Docker |
| Packages re-downloading every build | Use `./build.sh` (BuildKit cache) instead of `docker compose build` |
| Ollama 500 "context length exceeded" on Indian/CJK text | Expected — embedding retries with half the text up to 4 times automatically. If all retries fail, the chunk is too large; reduce chunk size in Admin → Settings |
| Embedding context length wrong for model | Go to **Admin → Settings** → change the embedding model and save — `embed_context_length` is auto-populated from the model catalogue; override manually if needed |
| Reranker `max_length` wrong | Go to **Admin → Settings** → change the reranker model and save — `reranker_context_length` is auto-populated; override manually if needed |
| Reranker fails to load (`jina-ai/…` not found) | Correct org name is `jinaai/` (no hyphen): `jinaai/jina-reranker-v2-base-multilingual`. Falls back to RRF order automatically |
| `No module named 'einops'` in worker | Jina reranker requires einops — rebuild worker: `./build.sh worker` |
| Login 401 for existing users | Users can log in with email or username. Ensure the password hasn't expired (Admin → Branding & Security) |
| Desktop installers not available at `/downloads/` | Run `bash build.sh --desktop` first, then restart/reload nginx: `docker compose restart nginx` |
| Mail merge returns fewer results than rows submitted | Rows with a generation error are included with an `error` field; inspect the response JSON for per-row error messages — common cause is the LLM timing out on large templates |
| Mail merge template variables list is empty | Ensure the template body contains at least one `[PLACEHOLDER]` marker that is not in the auto-filled exclusion list (`DATE`, `SUBJECT`, `BODY`, etc.) |
| Document comparison returns "No content found" | Both documents must be indexed in pgvector — check that `is_indexed = true` for each document in the Documents page |
| Document comparison stream cuts off mid-response | The LLM context window may be exceeded by the combined chunk context; try reducing aspects or selecting shorter documents |
| Auto-classification not appearing on document cards | Requires at least one completed document-processing run — check worker logs for `stage_categorize` output; ensure the chat LLM is reachable |
| Auto-classification confidence always 0 | The LLM returned a non-numeric confidence value — check the raw LLM output in worker logs; some smaller models do not follow the JSON format reliably |
| Document health score shows `—` | Health score is computed on demand — click the heart icon on the document row to trigger the Celery task; score appears after the task completes |
| Health score never updates after clicking | `compute_health_score` task is queued but the Celery worker may be busy — check `./docuai.sh logs worker` for task progress |
| Semantic search returns no results | Ensure documents are indexed (`is_indexed = true`) and the embedding backend is reachable; also check that the query is not too short (< 3 chars) |
| Search page doc-type filter shows no options | `GET /api/search/doc-types` returns distinct `doc_type` values — ensure at least one document has a `doc_type` set |
| KB article not visible to regular users | Check that the article's `is_active = true` in the `knowledge_base` table; inactive articles are hidden from non-admins |
| Promote chat Q&A to KB fails | Requires Admin role — the `POST /api/kb/promote` endpoint uses `get_current_admin`; also ensure the chat session and message IDs are valid |
| Audit log actions dropdown is empty | `GET /api/audit/actions` returns distinct action types — no entries exist yet if no admin actions have been performed |
| Audit log "Clear old logs" removes all entries | The default is 90 days; if all entries are recent, nothing will be deleted — the endpoint only deletes entries older than the specified `days` parameter |
| Expiry notifications not appearing | The `notify_expiry_soon` Celery beat task runs once daily — check `./docuai.sh logs worker \| grep "notify_expiry"` to confirm it ran; also ensure documents have `expiry_date` set |
| Notification bell badge not updating | The badge polls every 60 seconds via `GET /api/notifications?limit=1`; if it stays stale, check that the notifications endpoint is reachable |
| Email import button not visible | The Import Email button is shown only to Admin and Division Admin roles; verify the user's `role` in the DB |
| Email import fails for `.msg` files | Requires the `extract-msg` Python package — ensure the backend image is up to date (`./build.sh backend`) |
| Web source recrawl notification not received | The `recrawl_done` notification is inserted at the end of the `recrawl_web_source` Celery task — check worker logs for any exception during the final DB commit |
| Recrawl interval dropdown has no effect | Ensure the PATCH request to `/api/web-sources/{id}` is reaching the backend; check Nginx logs and that the `recrawl_interval_hours` column exists in the `web_sources` table |
| Analytics page shows all zeros | The analytics endpoints read from `documents`, `chat_sessions`, `letter_sessions`, and `knowledge_base` tables — ensure at least some activity has occurred; new installs will show zeros |

---

## Security

See [SECURITY.md](SECURITY.md) for the full security posture and hardening checklist. Includes secure user authentication to prevent plain-text password transmission over the network.

**Minimum steps before production deployment:**

1. Generate strong secrets:
   ```bash
   python -c "import secrets; print(secrets.token_urlsafe(32))"   # → SECRET_KEY
   python -c "import secrets; print(secrets.token_urlsafe(32))"   # → INTERNAL_API_TOKEN
   python -c "import secrets; print(secrets.token_urlsafe(32))"   # → ANYTHINGLLM_JWT_SECRET
   ```
2. Set strong `POSTGRES_PASSWORD` and `ADMIN_PASSWORD` in `.env`
3. Add `.env` to `.gitignore`
4. Enable HTTPS in `nginx/nginx.conf.template`
5. Remove host port mappings for PostgreSQL (`5433`) and Redis (`6380`) from `docker-compose.yml`
6. Keep `DEBUG=False` in `.env`
7. Set `password_expiry_days` in **Admin → Branding & Security** (recommended: 90 days)
8. Change the default admin password immediately after first login
9. Set `ANYTHINGLLM_JWT_SECRET` to a random string before starting AnythingLLM

---

## Scaling

1. **Batch uploads** — use the Desktop App to queue files sequentially (prevents browser hangs)
2. **More Celery workers** — `docker compose up --scale worker=3`
3. **Increase concurrency** — add `--concurrency=4` to the Celery command in `docker-compose.yml`
4. **GPU acceleration** — Surya, EasyOCR, and docTR use CUDA automatically
5. **Larger LLM** — use `llama3.1:70b` for best quality (requires 40 GB+ RAM)
6. **Separate chat from embedding** — run AnythingLLM for chat (`--profile anythingllm`) and keep Ollama for embeddings to eliminate contention during uploads
7. **pgvector tuning** — increase HNSW `ef_construction` and `m` for large datasets
8. **Engine per batch** — change the OCR engine from Admin Panel between upload batches (e.g. Surya for multi-column, Tesseract for clean printed)
