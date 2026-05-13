# DocuAI — Intelligent Document Chat System

A production-ready, fully local AI-powered document analysis and productivity platform. Upload PDFs, DOCX, images, and more — index them with a multi-stage processing pipeline, chat with them using a local LLM, draft letters and documents with AI assistance, and convert scanned files to searchable output — **no data leaves your server**.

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
       SentenceSplitter (chunk size and overlap auto-tuned per model)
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
| AI / Chat (optional) | vLLM (GPU server) or AnythingLLM (OpenAI-compatible proxy) |
| Embeddings | Configurable: Ollama / vLLM / AnythingLLM |
| OCR Correction | Configurable: Ollama / vLLM / AnythingLLM (Stage 4) |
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
| RBAC | Three-tier: Central Admin / Division Admin / User — division-scoped document and user management |
| Letter drafting | LetterAssist — persistent AI writing sessions with attachment context |
| Document generation | DocGen — prompt → PDF / DOCX / TXT in one click |
| Text correction | Text Corrector — OCR + optional LLM correction → searchable PDF / DOCX / TXT |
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

| Service | URL |
|---------|-----|
| Web App | http://localhost |
| Chat | http://localhost/chat |
| LetterAssist | http://localhost/letter-assist |
| Doc Generator | http://localhost/doc-gen |
| Text Corrector | http://localhost/text-corrector |
| Documents | http://localhost/documents *(admin / division_admin)* |
| Admin Panel | http://localhost/admin *(admin / division_admin)* |
| Models | http://localhost/models *(central admin only)* |
| API Docs | http://localhost/api/docs *(only when `DEBUG=True`)* |
| AnythingLLM UI | http://localhost:3001 *(when --profile anythingllm is running)* |
| PostgreSQL | localhost:5433 (internal — do not expose in production) |
| Redis | localhost:6380 (internal — do not expose in production) |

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

  OCR Services
    Surya OCR            ✔  running
    Tesseract            ✔  running
    ...

  What would you like to do?

  1  🚀  Start  — full stack  (core + OCR + PDF)
  2  ⚡  Start  — core only   (db, redis, api, worker, web)
  3  🔧  Start  — core + OCR  (adds surya, tesseract, easyocr, doctr)
  4  🤖  Start  — AnythingLLM (local OpenAI-compatible chat, no GPU)
  5  ⚙️   Start  — vLLM        (GPU inference server)
  6  ⏹   Stop   — all services
  7  🔄  Restart services
  8  📋  View logs
  9  🏗️  Build / Rebuild images
  10 🖥️  Launch Desktop App
  0  ✖   Exit
```

**CLI usage (non-interactive):**

```bash
./docuai.sh start [full|core|ocr|pdf|anythingllm|vllm]
./docuai.sh stop
./docuai.sh stop [anythingllm|vllm]
./docuai.sh restart [full|core|ocr|anythingllm|vllm]
./docuai.sh status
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
| `pdf` | core + svc-docling, svc-mineru | Text-layer PDFs with layout |
| `full` | all of the above + svc-pandoc | Full processing capability |
| `anythingllm` | core + svc-anythingllm | Local OpenAI-compatible chat backend (no GPU) |
| `vllm` | core + svc-vllm | GPU inference server (requires NVIDIA GPU) |

```bash
# GPU machine
docker compose up -d                               # core only
docker compose --profile ocr up -d                # core + OCR
docker compose --profile pdf up -d                # core + PDF
docker compose --profile full up -d               # everything
docker compose --profile anythingllm up -d        # core + AnythingLLM
docker compose --profile vllm up -d               # core + vLLM (GPU required)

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

### Recommended Split (avoids Ollama contention)

When a large document upload is running, Ollama handles embedding (Stage 5) and optionally OCR correction (Stage 4). Routing chat through a separate backend prevents timeout errors for users asking questions simultaneously.

```
Chat & RAG      → AnythingLLM  (separate process, isolated from upload workload)
Embedding       → Ollama       (fast embedding model — nomic-embed-text)
OCR Correction  → Ollama       (only runs during upload, if enabled)
```

Configure in **Admin → AI Backends** after starting the relevant profile.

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

### All-Ollama (default)

No additional setup — Ollama is used for everything out of the box. All three functions default to `ollama` unless changed in Admin.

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

### Three-Tier Role-Based Access Control (RBAC)

DocuAI supports three distinct roles with carefully scoped permissions:

| Role | Access |
|------|--------|
| **Central Admin** (`admin`) | Full access to every feature and setting — Models, AI Backends, Branding, OCR Engine, all Divisions, all Documents, all Users |
| **Division Admin** (`division_admin`) | Access to Dashboard, Documents (own division only), Chat, LetterAssist, DocGen, Text Corrector, Web Sources, Cloud Sync, Extraction; can create/manage users in their own division; cannot access Models or Admin settings |
| **User** (`user` / `viewer`) | Chat (all division data), LetterAssist, DocGen, Text Corrector; documents scoped to own uploads |

**Division Admin scoping rules:**
- Document list and stats: restricted to documents whose `division_id` matches the admin's division
- User management: can create users with `user` or `viewer` role only; cannot elevate to `division_admin` or `admin`
- Admin Panel: shows only the User Management tab; Divisions, OCR, AI Backends, and Branding tabs are hidden
- Statistics: counts reflect their division only

Central Admins assign users to divisions when creating or editing accounts, and can promote users to Division Admin.

### LetterAssist

A dedicated AI writing assistant for drafting formal letters, memos, and correspondence:

- Persistent sessions with full conversation history — resume any draft at any time
- Attach supporting documents (PDF, DOCX, TXT, etc.) as context — the LLM reads the attachment and incorporates relevant information into the letter
- Streaming responses for a responsive writing experience
- Session list in the sidebar with auto-generated titles
- Archive/unarchive sessions to keep the workspace tidy
- Uses the same configurable chat backend as RAG chat (Ollama / vLLM / AnythingLLM)
- Available to all roles (admin, division_admin, user, viewer)

### Document Generator (DocGen)

Generate structured multi-page documents from a natural-language prompt:

- Supports three output formats: **PDF** (searchable, styled), **DOCX** (editable Word), and **TXT**
- Prompt-driven generation — describe the document type, content, and tone; the LLM produces the full draft
- One-click download in any supported format immediately after generation
- Full generation history with title, prompt, format, and timestamp
- Re-download any previous generation from history
- Available to all roles (admin, division_admin, user, viewer)

### Text Corrector

Convert any uploaded file to a clean, searchable output using the existing OCR pipeline plus an optional LLM correction pass:

- **Supported input formats:** PDF (searchable or scanned), DOCX, DOC, ODT, RTF, TXT, MD, CSV, PNG, JPG, JPEG, TIFF, BMP, WEBP (up to 50 MB)
- **Output formats:** Searchable PDF, DOCX (editable Word), plain TXT — all generated simultaneously; user downloads whichever they need
- **LLM correction:** optional post-OCR LLM pass using a **dedicated, independently configured backend** — separate from the document-indexing correction backend so it does not compete with RAG workloads
- **No content stored in DB** — only file metadata (name, type, size, status, timestamps, file paths) is persisted; all actual content lives in output files on disk
- Real-time job status: `pending → extracting → correcting → exporting → completed`
- Admin configures the dedicated Text Corrector backend from **Admin → AI Backends → Text Corrector Backend**
- Available to all roles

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

- **Native PDF Fast Path**: PDFs with selectable text skip Stage 1 (OCR) and Stage 4 (LLM correction) entirely. A pdfminer.six pre-flight probe checks char density (≥ 300/page), word density (≥ 60/page), and garbage ratio (≤ 5%) — all three must pass. Digital PDFs index significantly faster with no OCR overhead.
- **Memory-Safe GPU Reindexing**: Uses Celery task isolation, manual garbage collection, and aggressive caching to prevent VRAM exhaustion and OOM crashes during heavy document indexing.
- **Accurate Retrieval**: Hybrid vector + BM25 search with cross-encoder reranking ensures high-quality, relevant context injection for RAG interactions.
- **Multilingual Embeddings**: Embedding retry-with-halving handles Indian and CJK scripts where character-to-token ratios are lower than Latin text — automatically retries with progressively shorter text on Ollama context-length errors.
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
│       │   ├── runtime_config.py    30s-cached DB reader (backends, models, OCR engine)
│       │   ├── redis_client.py      Redis connection + JTI blocklist
│       │   └── security.py         JWT + bcrypt + session extension logic
│       ├── models/
│       │   ├── user.py              User + UserRole (admin / division_admin / user / viewer)
│       │   ├── document.py          Document + Chat + Division + Category models
│       │   ├── settings.py          AppSettings (branding, OCR engine, AI backends, text corrector)
│       │   ├── letter.py            LetterSession + LetterMessage
│       │   ├── doc_gen.py           DocGenHistory
│       │   └── text_correction.py   TextCorrectionJob (metadata only — no content)
│       ├── api/
│       │   ├── auth.py              Login, logout, extend-session, /me
│       │   ├── documents.py         Upload, list, delete, reindex, chunk edit — RBAC scoped
│       │   ├── chat.py              Streaming RAG chat + sessions
│       │   ├── divisions.py         Divisions + categories + subcategories
│       │   ├── users.py             Profile + self-service password change
│       │   ├── admin.py             Admin CRUD — users (division-scoped), divisions, categories; stats
│       │   ├── settings.py          Branding + OCR engine + AI backend + text corrector backend
│       │   ├── letter_assist.py     LetterAssist sessions + streaming drafting + attachment upload
│       │   ├── doc_gen.py           DocGen — prompt → PDF / DOCX / TXT + history
│       │   └── text_corrector.py    Text Corrector upload, job tracking, multi-format download
│       └── services/
│           ├── document_processor.py  5-stage pipeline + Stage 4 LLM correction
│           ├── ocr_client.py          HTTP client for all OCR microservices
│           ├── extractor.py           Per-format text extractors
│           ├── embedding.py           Embedding client (Ollama / vLLM / AnythingLLM)
│           ├── vector_store.py        pgvector layer (chunk store + update + search)
│           ├── pdf_service.py         Indexing entry + hybrid search
│           ├── web_search.py          Web chunk indexing + search
│           ├── ai_service.py          RAG stream — query rewrite + chat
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
        │   └── api.ts                Axios client + 401 interceptor; all API modules
        ├── components/
        │   ├── layout/
        │   │   └── AppLayout.tsx     Sidebar nav — role-aware visibility (Models hidden from Div Admin)
        │   └── SessionTimeoutManager.tsx  Warning modal + extend-session
        └── pages/
            ├── LoginPage.tsx
            ├── DocumentsPage.tsx     Upload, chunk viewer + inline editor (RBAC-scoped)
            ├── ChatPage.tsx          Scoped RAG chat (all divisions for users)
            ├── LetterAssistPage.tsx  AI letter drafting with attachment context
            ├── DocGenPage.tsx        Prompt-driven document generation (PDF/DOCX/TXT)
            ├── TextCorrectorPage.tsx OCR + LLM correction → searchable output download
            └── AdminPage.tsx         Central Admin: all tabs; Division Admin: Users tab only
```

---

## Useful Commands

```bash
# ── Management ────────────────────────────────────────────────────────────────
./docuai.sh                          # interactive menu
./docuai.sh start                    # full stack
./docuai.sh start core               # core only
./docuai.sh stop
./docuai.sh status
./docuai.sh logs worker              # tail worker logs
./docuai.sh logs backend
./docuai.sh desktop                  # launch Electron desktop app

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

# ── AI Backend Profiles ───────────────────────────────────────────────────────
docker compose --profile anythingllm up -d    # start AnythingLLM (no GPU needed)
docker compose --profile vllm up -d           # start vLLM GPU server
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

# Check active OCR engine
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT ocr_engine FROM app_settings WHERE id = 1;"

# Check Text Corrector dedicated backend
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT text_correction_enabled, text_correction_backend, text_correction_model FROM app_settings WHERE id = 1;"

# Check Text Corrector jobs
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT id, original_filename, status, llm_correction_applied, created_at FROM text_correction_jobs ORDER BY created_at DESC LIMIT 20;"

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
| Stage 4 LLM correction skipped | Enable it in Admin → AI Settings; also check `LLM_CORRECTION_MAX_CHARS` — document may be too large |
| Redis `vm.overcommit_memory` warning | `sudo sysctl -w vm.overcommit_memory=1` + add to `/etc/sysctl.conf` |
| Session expires mid-upload (desktop) | Use the "Extend +15 min" button in the session warning — up to 4 extensions |
| Desktop app won't open (Linux) | Run `export DISPLAY=:0 && ./desktop/launch.sh` or install WSLg |
| Documents not indexing | `./docuai.sh logs worker` — check which stage failed |
| `vector` extension missing | Use `pgvector/pgvector:pg16` image, not `postgres:16-alpine` |
| Division Admin redirected to /chat instead of /dashboard | User's `role` field must be exactly `division_admin` — check DB: `SELECT username, role FROM users;` |
| Division Admin sees documents from other divisions | Backend `_doc_access_filter` applies `WHERE division_id = ...` — ensure the user has a `division_id` set in the DB |
| LetterAssist sessions not saving | Check that `letter_sessions` and `letter_messages` tables exist — they are created automatically on startup |
| DocGen download returns 404 | The generated file path may have been cleaned up — regenerate from the history entry |
| Text Corrector job stuck in `extracting` | Check worker logs: `./docuai.sh logs worker \| grep "text_correction"` — ensure the uploaded file format is supported |
| Text Corrector LLM correction not running | Enable Text Corrector backend in **Admin → AI Backends → Text Corrector Backend** and set a model |
| Text Corrector PDF download blank | ReportLab requires the output directory to be writable — check container volume mounts |
| Swagger UI not accessible | Set `DEBUG=True` in `.env` and restart backend |
| Rate limit 429 on login | > 5 login attempts/min per IP — wait 1 min or adjust `login_zone` in `nginx.conf.template` |
| DNS failure during build | Add `{"dns":["8.8.8.8","8.8.4.4"]}` to `/etc/docker/daemon.json` and restart Docker |
| Packages re-downloading every build | Use `./build.sh` (BuildKit cache) instead of `docker compose build` |
| Ollama 500 "context length exceeded" on Indian/CJK text | Expected — embedding retries with half the text up to 4 times automatically. If all retries fail, the chunk is too large; reduce `CHUNK_SIZE` |
| Reranker fails to load (`jina-ai/…` not found) | Correct org name is `jinaai/` (no hyphen): `jinaai/jina-reranker-v2-base-multilingual`. Falls back to RRF order automatically |
| `No module named 'einops'` in worker | Jina reranker requires einops — rebuild worker: `./build.sh worker` |
| Login 401 for existing users | Users can log in with email or username. Ensure the password hasn't expired (Admin → Branding & Security) |
| Desktop installers not available at `/downloads/` | Run `bash build.sh --desktop` first, then restart/reload nginx: `docker compose restart nginx` |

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
