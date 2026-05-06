# DocuAI — Intelligent Document Chat System

A production-ready, fully local AI-powered document analysis and chat platform. Upload PDFs, DOCX, images, and more — index them with a multi-stage processing pipeline and chat with them using a local LLM — **no data leaves your server**.

---

## Quick Start

```bash
# Start the full stack (interactive menu)
./docuai.sh

# Or directly
./docuai.sh start          # full stack (core + OCR + PDF services)
./docuai.sh start core     # core only  (db, redis, api, worker, web)
./docuai.sh start ocr      # core + OCR microservices
./docuai.sh stop
./docuai.sh status
```

Open **http://localhost** in your browser.  
Default admin credentials: `admin` / `Admin@1234!` — **change on first login**.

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
    │
    Ollama  (runs on host — GPU-accelerated LLM + embeddings)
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
    ▼  Stage 1 — Extraction / OCR
    │
    │  PDFs with embedded text layer:
    │    1. Docling (layout-aware, skipped for PDFs > DOCLING_MAX_PAGES)
    │    2. MinerU via PyMuPDF  (text-layer fallback — returns empty for scanned PDFs)
    │    Either returns text → normalise → done
    │
    │  Scanned PDFs + images (per-page OCR):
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
    ▼  Stage 2 — Layout Analysis (YOLOv8 DocLayNet)
    │  Detects: Title, Section-header, Text, List, Table, Figure
    │  Reorders text to match visual reading order
    │  Skipped for: native-text PDFs, digital text files
    │
    ▼  Stage 3 — Text Normalisation (always runs)
    │  Unicode NFC, ligature expansion, mojibake repair,
    │  soft-hyphen removal, hyphenated line-break joining
    │
    ▼  Stage 4 — LLM OCR Correction (chunked, concurrent)
    │  Fixes OCR substitutions: 0↔O, 1↔l, rn↔m, broken/merged words
    │  Skipped for: native-text PDFs, DOCX, TXT, CSV
    │
    ▼  Stage 5 — Chunk → Embed → pgvector Store
       SentenceSplitter (512 chars, 100 overlap)
       Ollama nomic-embed-text (768-dim)
       PostgreSQL INSERT … ON CONFLICT DO UPDATE
```

### Stage Routing

| File / condition | S1 OCR | S2 Layout | S3 Norm | S4 LLM fix | S5 Store |
|---|---|---|---|---|---|
| PDF — native text (pdfminer probe passes) | ✗ | ✗ | ✓ | ✗ | ✓ |
| PDF — text layer (Docling / MinerU succeeds) | Docling/MinerU | ✓ | ✓ | ✓ | ✓ |
| PDF — scanned / image-only | ✓ (admin engine) | ✓ | ✓ | ✓ | ✓ |
| Image (PNG, JPG …) | ✓ (admin engine) | ✓ | ✓ | ✓ | ✓ |
| DOCX, TXT, CSV, XLSX, HTML … | ✗ | ✗ | ✓ | ✗ | ✓ |

### Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18 + TypeScript + Tailwind CSS + Vite |
| Desktop App | Electron 31 — native upload client for Ubuntu/Windows |
| Backend | FastAPI (Python 3.10) + SQLAlchemy async |
| Database | PostgreSQL 16 (`pgvector/pgvector:pg16`) |
| Vector Store | pgvector — stored inside PostgreSQL |
| AI / LLM (primary) | Ollama — llama3.2, mistral, deepseek-r1, qwen2.5, etc. |
| AI / LLM (optional) | vLLM (high-throughput GPU server) or AnythingLLM (Generic OpenAI API) |
| Embeddings | nomic-embed-text via Ollama, or any model via vLLM / AnythingLLM |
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
| Layout analysis | YOLOv8 DocLayNet |
| Search | pgvector ANN + BM25 + cross-encoder rerank |
| Auth | JWT (access 60 min + refresh 7 days, session extension × 4) |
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

## Prerequisites

- Docker & Docker Compose v2+
- NVIDIA GPU + NVIDIA Container Toolkit (for the Celery worker)
- Ollama installed on the **host** machine
- 8 GB+ RAM (16 GB recommended)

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

### 2. NVIDIA Container Toolkit (GPU worker)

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

```bash
chmod +x build.sh
./build.sh          # uses BuildKit cache — much faster on rebuilds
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
| API Docs | http://localhost/api/docs *(only when `DEBUG=True`)* |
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

  1  🚀  Start — full stack (core + OCR + PDF)
  2  ⚡  Start — core only
  3  🔧  Start — core + OCR
  4  ⏹   Stop  — all services
  5  🔄  Restart
  6  📋  View logs
  7  🏗️  Build / Rebuild images
  8  🖥️  Launch Desktop App
  0  ✖   Exit
```

**CLI usage (non-interactive):**

```bash
./docuai.sh start [full|core|ocr|pdf]
./docuai.sh stop
./docuai.sh restart [full|core|ocr|pdf]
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

```bash
# Examples
docker compose up -d                          # core only
docker compose --profile ocr up -d           # core + OCR
docker compose --profile pdf up -d           # core + PDF
docker compose --profile full up -d          # everything
```

---

## Desktop App

A lightweight Electron desktop uploader for uploading documents without going through the browser. Designed for scenarios where the web app hangs on large multi-PDF batches.

**Features:**
- Login with the same credentials as the web app
- File picker + drag-and-drop (PDF, DOCX, XLSX, images, and all other supported formats)
- Per-file **tags** input + shared **Division / Category / Sub-category / Document Type** — same fields as the web app
- **Sequential uploads** — files go one at a time, no browser hanging
- Real-time status per file: Waiting → Uploading → Processing → **Indexed ✓**
- Session enforcement: same token expiry, session extension (×4), and auto-logout as the web app
- After upload, indexing continues in the background — the window can be closed

**Run on Ubuntu:**

```bash
# From the DocuAI root
./docuai.sh desktop

# Or directly
cd desktop
./launch.sh           # installs Node.js and Electron dependencies on first run, then launches
```

**Or from the management menu:** option `8 — 🖥️ Launch Desktop App`

**First-time setup (done automatically by `launch.sh`):**
```bash
# If running manually
sudo apt-get install -y nodejs libgtk-3-0 libgbm1 libnss3 libasound2
cd desktop
npm install
npm start
```

---

## OCR Microservices

Each OCR engine runs as a separate lightweight FastAPI container. The Celery worker calls them over HTTP — engine changes take effect immediately with no worker rebuild.

| Container | Profile | Health check |
|-----------|---------|-------------|
| `svc-surya` | ocr, full | `GET /health` |
| `svc-tesseract` | ocr, full | `GET /health` |
| `svc-easyocr` | ocr, full | `GET /health` |
| `svc-doctr` | ocr, full | `GET /health` |
| `svc-docling` | pdf, full | `GET /health` |
| `svc-mineru` | pdf, full | `GET /health` |
| `svc-pandoc` | full | `GET /health` |

**Surya** uses the predictor API (`DetectionPredictor` / `RecognitionPredictor`) and auto-detects the installed version (≥0.13 predictor, 0.5–0.12 new API, 0.4.x old API).

**Docling** is always tried first for PDFs with an embedded text layer. It is skipped for PDFs exceeding `DOCLING_MAX_PAGES` (default: 80) to avoid blocking.

**MinerU** uses PyMuPDF for text-layer extraction — no config files or YOLO models required.

**Tesseract** is the automatic per-page fallback — if the primary engine returns empty for a page, Tesseract retries it silently.

---

## Features

### Multimodal Vision-Language Chat

- Attach images directly in the chat interface for visual analysis and contextual Q&A alongside your documents.
- Backend seamlessly handles image payloads for Vision-Language Models (VLM) like Qwen-VL.

### High-Performance Reindexing & RAG Pipeline

- **Memory-Safe GPU Reindexing**: Uses Celery task isolation, manual garbage collection, and aggressive caching to prevent VRAM exhaustion and OOM crashes during heavy document indexing.
- **Accurate Retrieval**: Fine-tuned cross-encoder reranking (`ms-marco-MiniLM-L-6-v2`) and expanded embedding sizes ensure high-quality, relevant context injection for RAG interactions.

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
  ▼ Cross-encoder rerank  (ms-marco-MiniLM-L-6-v2)
  │
  ▼ Top results → LLM context → Ollama streaming response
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
| `DEFAULT_MODEL` | `llama3.2` | Default Ollama chat model |
| `EMBEDDING_MODEL` | `nomic-embed-text` | Embedding model |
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
| `HF_TOKEN` | — | HuggingFace token (for gated models) |
| `MISTRAL_API_KEY` | — | Mistral API key (for Mistral OCR engine) |
| `MISTRAL_OCR_MODEL` | `mistral-ocr-latest` | Mistral OCR model name |
| `QWEN_VL_MODEL` | `qwen2.5vl:7b` | Qwen-VL model name in Ollama |
| `SURYA_SERVICE_URL` | `http://svc-surya:8000` | Surya microservice URL |
| `TESSERACT_SERVICE_URL` | `http://svc-tesseract:8000` | Tesseract microservice URL |
| `EASYOCR_SERVICE_URL` | `http://svc-easyocr:8000` | EasyOCR microservice URL |
| `DOCTR_SERVICE_URL` | `http://svc-doctr:8000` | docTR microservice URL |
| `DOCLING_SERVICE_URL` | `http://svc-docling:8000` | Docling microservice URL |
| `MINERU_SERVICE_URL` | `http://svc-mineru:8000` | MinerU microservice URL |
| `PANDOC_SERVICE_URL` | `http://svc-pandoc:8000` | Pandoc microservice URL |
| `FRONTEND_URL` | `http://localhost:3000` | CORS allowed origin |
| `ADMIN_USERNAME` | `admin` | First-boot admin username |
| `ADMIN_EMAIL` | `admin@docuai.local` | First-boot admin email |
| `ADMIN_PASSWORD` | `Admin@1234!` | First-boot admin password — **change immediately** |

**Generating secrets:**

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"   # SECRET_KEY
python -c "import secrets; print(secrets.token_urlsafe(32))"   # INTERNAL_API_TOKEN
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
│   ├── Dockerfile.gpu.base          Heavy base layer — PyTorch CUDA, YOLOv8
│   ├── requirements.cpu.txt
│   ├── requirements.gpu.txt
│   └── app/
│       ├── main.py                  FastAPI entry + gateway middleware + schema bootstrap
│       ├── bootstrap.py             First-boot admin seeder (idempotent)
│       ├── worker.py                Celery task chain (5-stage pipeline)
│       ├── core/
│       │   ├── config.py            Settings (reads .env)
│       │   ├── database.py          Async SQLAlchemy
│       │   ├── runtime_config.py    30s-cached DB reader (OCR engine, model names)
│       │   ├── redis_client.py      Redis connection + JTI blocklist
│       │   └── security.py         JWT + bcrypt + session extension logic
│       ├── models/
│       │   ├── user.py
│       │   ├── document.py          Document + Chat + Division + Category models
│       │   └── settings.py          AppSettings (branding + OCR engine)
│       ├── api/
│       │   ├── auth.py              Login, logout, extend-session, /me
│       │   ├── documents.py         Upload, list, delete, reindex
│       │   ├── chat.py              Streaming RAG chat + sessions
│       │   ├── divisions.py         Divisions + categories + subcategories
│       │   ├── users.py             Profile + self-service password change
│       │   ├── admin.py             Admin CRUD — users, divisions, categories
│       │   └── settings.py          Branding + OCR engine selection
│       └── services/
│           ├── document_processor.py  5-stage pipeline orchestration
│           ├── ocr_client.py          HTTP client for all OCR microservices
│           ├── extractor.py           Per-format text extractors
│           ├── embedding.py           Ollama embedding client
│           ├── vector_store.py        pgvector layer
│           ├── pdf_service.py         Indexing entry + hybrid search
│           ├── web_search.py          Web chunk indexing + search
│           └── ai_service.py          RAG stream (query rewrite + Ollama)
│
└── frontend/
    ├── Dockerfile
    └── src/
        ├── App.tsx
        ├── store/
        │   ├── authStore.ts          Zustand auth state
        │   ├── themeStore.ts
        │   └── settingsStore.ts      App branding state
        ├── services/
        │   └── api.ts                Axios client + 401 interceptor
        ├── components/
        │   ├── layout/
        │   └── SessionTimeoutManager.tsx  Warning modal + extend-session
        └── pages/
            ├── LoginPage.tsx
            ├── DocumentsPage.tsx     Upload with Division/Category/Tags
            ├── ChatPage.tsx          Scoped RAG chat
            └── AdminPage.tsx         Users · Divisions · Branding · OCR Engine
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
./build.sh                           # all services (BuildKit cache)
./build.sh backend
./build.sh worker
sudo docker compose build svc-surya  # rebuild one microservice

# ── Database ──────────────────────────────────────────────────────────────────
docker exec -it docuai_postgres psql -U docuai -d docuai
docker exec -it docuai_postgres psql -U docuai -d docuai -c "\dt"

# Check indexed chunks
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT COUNT(*), metadata->>'filename' FROM document_chunks GROUP BY 2;"

# Check active OCR engine
docker exec -it docuai_postgres psql -U docuai -d docuai \
  -c "SELECT ocr_engine FROM app_settings WHERE id = 1;"

# ── Worker / OCR ──────────────────────────────────────────────────────────────
docker compose logs -f worker | grep "Stage 1:"         # see which engine ran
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
| Docling timeout on large PDFs | Increase `DOCLING_MAX_PAGES` or reduce it to skip Docling for large files |
| OCR producing empty pages | Primary engine returned nothing; Tesseract fallback ran. Check `docker compose logs worker | grep "fallback"` |
| `PermissionError at /app/models/huggingface` | `data/huggingface` owned by root — fix: `docker run --rm -v "$(pwd)/data/huggingface:/fix" --user root --entrypoint sh redis:7-alpine -c "chown -R 1000:1000 /fix"` |
| GPU not detected in worker | Install NVIDIA Container Toolkit: `sudo nvidia-ctk runtime configure --runtime=docker` |
| Ollama not reachable | Use `OLLAMA_HOST=http://host.docker.internal:11434` — `localhost` resolves to container |
| Redis `vm.overcommit_memory` warning | `sudo sysctl -w vm.overcommit_memory=1` + add to `/etc/sysctl.conf` |
| Session expires mid-upload (desktop) | Use the "Extend +15 min" button in the session warning — up to 4 extensions |
| Desktop app won't open (Linux) | Run `export DISPLAY=:0 && ./desktop/launch.sh` or install WSLg |
| Documents not indexing | `./docuai.sh logs worker` — check which stage failed |
| `vector` extension missing | Use `pgvector/pgvector:pg16` image, not `postgres:16-alpine` |
| Swagger UI not accessible | Set `DEBUG=True` in `.env` and restart backend |
| Rate limit 429 on login | > 5 login attempts/min per IP — wait 1 min or adjust `login_zone` in `nginx.conf.template` |
| DNS failure during build | Add `{"dns":["8.8.8.8","8.8.4.4"]}` to `/etc/docker/daemon.json` and restart Docker |
| Packages re-downloading every build | Use `./build.sh` (BuildKit cache) instead of `docker compose build` |

---

## Security

See [SECURITY.md](SECURITY.md) for the full security posture and hardening checklist. Includes secure user authentication to prevent plain-text password transmission over the network.

**Minimum steps before production deployment:**

1. Generate strong secrets:
   ```bash
   python -c "import secrets; print(secrets.token_urlsafe(32))"   # → SECRET_KEY
   python -c "import secrets; print(secrets.token_urlsafe(32))"   # → INTERNAL_API_TOKEN
   ```
2. Set strong `POSTGRES_PASSWORD` and `ADMIN_PASSWORD` in `.env`
3. Add `.env` to `.gitignore`
4. Enable HTTPS in `nginx/nginx.conf.template`
5. Remove host port mappings for PostgreSQL (`5433`) and Redis (`6380`) from `docker-compose.yml`
6. Keep `DEBUG=False` in `.env`
7. Set `password_expiry_days` in **Admin → Branding & Security** (recommended: 90 days)
8. Change the default admin password immediately after first login

---

## Scaling

1. **Batch uploads** — use the Desktop App to queue files sequentially (prevents browser hangs)
2. **More Celery workers** — `docker compose up --scale worker=3`
3. **Increase concurrency** — add `--concurrency=4` to the Celery command in `docker-compose.yml`
4. **GPU acceleration** — Surya, EasyOCR, docTR, and YOLOv8 use CUDA automatically
5. **Larger LLM** — use `llama3.1:70b` for best quality (requires 40 GB+ RAM)
6. **pgvector tuning** — increase HNSW `ef_construction` and `m` for large datasets
7. **Engine per batch** — change the OCR engine from Admin Panel between upload batches (e.g. Surya for multi-column, Tesseract for clean printed)
