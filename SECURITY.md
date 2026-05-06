# Security Policy — DocuAI

This document describes the security architecture of DocuAI, known issues, and the hardening steps required before a production or government deployment.

---

## Table of Contents

1. [Security Architecture](#security-architecture)
2. [Authentication & Authorisation](#authentication--authorisation)
3. [Password Policy](#password-policy)
4. [Data Privacy](#data-privacy)
5. [API Security](#api-security)
6. [Infrastructure](#infrastructure)
7. [Production Hardening Checklist](#production-hardening-checklist)
8. [Known Issues & Remediation Status](#known-issues--remediation-status)
9. [Reporting a Vulnerability](#reporting-a-vulnerability)

---

## Security Architecture

DocuAI is designed as a **fully on-premise** system. No document content, user data, or queries are sent to external services. All AI inference runs on the local Ollama instance.

```
Internet
    │
    ▼  (HTTPS — see hardening checklist)
  Nginx (reverse proxy, TLS termination)
    │
    ├──▶ React SPA (served as static files)
    │
    └──▶ FastAPI backend
              │
              ├── PostgreSQL (internal Docker network only)
              ├── Redis (internal Docker network only)
              └── Ollama (host-only — no internet)
```

All LLM inference, OCR, embeddings, and document storage operate entirely within your server. There are no external API calls to OpenAI, Anthropic, or any cloud service.

---

## Authentication & Authorisation

### JWT Tokens

| Property | Value |
|----------|-------|
| Algorithm | HS256 |
| Access token lifetime | 60 minutes |
| Refresh token lifetime | 7 days |
| Signing secret | Configurable via `SECRET_KEY` in `.env` |

The signing secret must be at least 32 randomly generated characters. See [production hardening checklist](#production-hardening-checklist) for how to generate one.

> **Known gap:** JWT tokens cannot be revoked before expiry (no token blacklist). Logout clears the client-side token but a stolen token remains valid for up to 60 minutes. Mitigation: keep the access token lifetime short (60 min is already set). For higher-security environments, implement a Redis token blacklist on the `/auth/logout` endpoint.

### Password Hashing

All passwords are hashed using **bcrypt** via `passlib`. Plain-text passwords are never stored or logged.

### Role-Based Access Control

| Role | Permissions |
|------|-------------|
| `admin` | Full access — user management, branding settings, all documents |
| `user` | Upload documents, chat, manage own documents |
| `viewer` | Chat and view documents only — no upload, no delete |

Document ownership is enforced at the API layer. Users can only access their own documents unless the document is marked public or the user is an admin.

**No self-registration.** All user accounts are created by admins only. The `/register` route redirects to `/login`.

### Refresh Token

Refresh tokens are issued at login but there is currently no `/auth/refresh` endpoint. This is a known gap — users must re-login when their 60-minute access token expires. A refresh endpoint is planned.

---

## Password Policy

Password policy is configured by admins in **Admin → Branding & Security** and stored in the database.

| Setting | Default | Notes |
|---------|---------|-------|
| Minimum length | 8 characters | Enforced at API level |
| Must differ from current | Yes | Enforced at API level |
| Expiry days | 90 | Set to 0 to disable |

### Password Expiry Flow

1. Admin sets `password_expiry_days` (e.g. 90) in the admin panel
2. At login, the backend checks `users.password_changed_at` (falls back to `created_at` if never changed)
3. If the password is older than the configured number of days, the login response includes `must_change_password: true`
4. The frontend redirects to `/change-password?forced=1`
5. The user **cannot access any other page** until a new password is set
6. On successful change, `password_changed_at` is updated and the timer resets

### Self-Service Password Change

Users can change their own password at any time by navigating to `/change-password`. They must provide their current password to proceed. Admins can reset any user's password from the Admin Panel without knowing the current password.

### Recommended Policy for Government Deployments

| Setting | Recommended value |
|---------|-------------------|
| Password expiry | 90 days |
| Minimum length | 12 characters (override at code level — `users.py`) |
| Admin password rotation | Every 60 days |
| Default admin password | Change on first login — enforced by policy |

---

## Data Privacy

### Data Storage

| Data | Storage | Encrypted at rest |
|------|---------|-------------------|
| User credentials | PostgreSQL (`hashed_password` — bcrypt) | No (filesystem) |
| Document files | Local filesystem (`/app/uploads/`) | No (filesystem) |
| Document text / vectors | PostgreSQL + pgvector | No (filesystem) |
| Chat history | PostgreSQL | No (filesystem) |
| App settings / branding | PostgreSQL | No (filesystem) |

> **Recommendation for sensitive deployments:** Enable PostgreSQL full-disk encryption at the OS level (dm-crypt/LUKS on the host) or use an encrypted volume for the Docker data directory. This covers all data at rest with a single configuration.

### Data in Transit

All internal Docker network traffic is unencrypted (containers on the same bridge network). The Nginx reverse proxy is the only public-facing entry point.

**HTTPS must be enabled on Nginx before production deployment.** Without HTTPS, credentials and document content are transmitted in plain text over the network.

### What Leaves the Server

| Data | Destination | Conditions |
|------|-------------|------------|
| Nothing | — | Default — all AI and processing is local |
| Ollama prompts | Host `localhost:11434` | Only if `OLLAMA_HOST` is set to the host — still local |
| Web crawl requests | Target URLs | Only when admin adds a web source via Web Sources tab |

---

## API Security

### Input Validation

- All request bodies are validated with **Pydantic** models
- File uploads enforce a whitelist of allowed extensions and a 100 MB size limit
- Email fields use Pydantic `EmailStr` validator
- Admin password resets enforce minimum 8-character length

### SQL Injection

All database queries use **SQLAlchemy ORM** with parameterised queries. Raw SQL is not used anywhere in the application. SQL injection is not possible through the API.

### File Upload Security

| Control | Implementation |
|---------|---------------|
| Extension whitelist | Enforced in `extractor.py` |
| Size limit | 100 MB per file (configurable via `MAX_UPLOAD_SIZE_MB`) |
| Unique filenames | UUID-based — no user-supplied filenames on disk |
| User isolation | Files stored under `/app/uploads/{user_id}/` |
| No code execution | Files are parsed, not executed |

### CORS

CORS is configured to allow the frontend origin only. Wildcard origins are not used. The allowed origin is set via `FRONTEND_URL` in `.env`.

> **Known gap:** `allow_methods=["*"]` and `allow_headers=["*"]` are currently set. These should be restricted to the specific methods and headers the API uses.

### Rate Limiting

**No rate limiting is currently implemented.** This means:

- The `/auth/login` endpoint is vulnerable to brute-force password attacks
- High-volume upload or chat requests are not throttled

**Recommended fix:** Add `slowapi` (FastAPI rate limiting) or configure Nginx `limit_req` for the `/api/auth/login` endpoint.

---

## Infrastructure

### Docker Network Isolation

All backend services (PostgreSQL, Redis, backend, worker, frontend) run on a single Docker bridge network and cannot be reached from outside Docker unless a port mapping is defined.

**Current port mappings (change before production):**

| Service | Internal | External | Risk |
|---------|----------|----------|------|
| PostgreSQL | 5432 | 5433 | Database exposed to host network |
| Redis | 6379 | 6380 | Cache exposed to host network (no auth) |
| Nginx | 80 | 8080 | Expected — public entry point |

Remove the `5433` and `6380` port mappings from `docker-compose.yml` for production. The backend container can still reach both services by their Docker service names (`db`, `redis`).

### Redis Authentication

Redis is currently configured without a password. This is safe when no host port is exposed. If you expose port 6380 or put Redis on a shared network, add `requirepass` to the Redis configuration.

### Secrets Management

Secrets (`SECRET_KEY`, `POSTGRES_PASSWORD`) are stored in `.env`.

| Risk | Mitigation |
|------|------------|
| `.env` committed to git | Add `.env` to `.gitignore`; remove from history with `git filter-branch` or BFG |
| Weak `SECRET_KEY` | Generate with `python -c "import secrets; print(secrets.token_urlsafe(32))"` |
| Default admin password | Change on first login; override via `ADMIN_PASSWORD` env var before first boot |

For enterprise/government deployments, replace `.env` with a secrets manager (HashiCorp Vault, AWS Secrets Manager, Azure Key Vault) and inject secrets as environment variables at container startup.

### HTTPS / TLS

HTTPS is **not configured by default**. Nginx listens on port 80 (HTTP) only.

**This must be fixed before any production deployment.** See the [HTTPS setup](#https-setup) section in the hardening checklist.

---

## Production Hardening Checklist

### Critical (must fix before go-live)

- [ ] **Generate a strong SECRET_KEY**
  ```bash
  python -c "import secrets; print(secrets.token_urlsafe(32))"
  # Paste result into .env as SECRET_KEY=...
  ```

- [ ] **Change default admin password** immediately after first login, or set `ADMIN_PASSWORD` in `.env` before first boot

- [ ] **Enable HTTPS on Nginx** (see HTTPS setup below)

- [ ] **Remove `.env` from git** if it has been committed:
  ```bash
  echo ".env" >> .gitignore
  git rm --cached .env
  git commit -m "remove .env from tracking"
  ```

- [ ] **Remove database and Redis host port mappings** from `docker-compose.yml`:
  ```yaml
  # Remove or comment out these lines:
  # ports:
  #   - "5433:5432"   ← PostgreSQL
  #   - "6380:6379"   ← Redis
  ```

### High Priority

- [ ] **Add rate limiting to `/api/auth/login`** — use `slowapi` or Nginx `limit_req`:
  ```nginx
  limit_req_zone $binary_remote_addr zone=login:10m rate=5r/m;
  location /api/auth/login {
      limit_req zone=login burst=3 nodelay;
      proxy_pass http://backend;
  }
  ```

- [ ] **Set password expiry** in Admin → Branding & Security (recommended: 90 days)

- [ ] **Add security headers to Nginx**:
  ```nginx
  add_header X-Content-Type-Options    "nosniff"       always;
  add_header X-Frame-Options           "DENY"          always;
  add_header X-XSS-Protection          "1; mode=block" always;
  add_header Referrer-Policy           "strict-origin" always;
  add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
  add_header Content-Security-Policy   "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';" always;
  ```

- [ ] **Restrict CORS headers** in `backend/app/main.py`:
  ```python
  allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
  allow_headers=["Authorization", "Content-Type"]
  ```

- [ ] **Add Redis authentication** if Redis port must be exposed:
  ```yaml
  # docker-compose.yml
  redis:
    command: redis-server --requirepass your-redis-password
  ```

### Medium Priority

- [ ] **Enable PostgreSQL SSL** for data in transit between backend and database
- [ ] **Encrypt the data volume** at OS level (dm-crypt/LUKS) for data at rest
- [ ] **Implement token blacklist** on logout using Redis (to enable true session invalidation)
- [ ] **Add a `/auth/refresh` endpoint** so access tokens can be renewed without re-login
- [ ] **Add user self-service password change link** to the app sidebar/profile menu
- [ ] **Restrict SQL echo logging** — ensure `DEBUG=False` in `.env` for production (SQL queries are logged when DEBUG is enabled)
- [ ] **Review PII in admin API responses** — consider whether `last_login` and `email` need to be exposed in user list responses

### HTTPS Setup

**Option A — Let's Encrypt (recommended for internet-facing deployment)**

```bash
sudo apt install certbot
certbot certonly --standalone -d yourdomain.example.com
```

Then update `nginx/nginx.conf`:
```nginx
server {
    listen 80;
    server_name yourdomain.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name yourdomain.example.com;

    ssl_certificate     /etc/letsencrypt/live/yourdomain.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.example.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;

    # ... existing proxy rules
}
```

**Option B — Self-signed certificate (for internal/government intranet)**

```bash
openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
  -keyout nginx/certs/server.key \
  -out nginx/certs/server.crt \
  -subj "/C=IN/ST=State/L=City/O=YourOrg/CN=docuai.internal"
```

Mount the certs in `docker-compose.yml` and reference them in `nginx.conf`.

---

## Known Issues & Remediation Status

| # | Issue | Severity | Status |
|---|-------|----------|--------|
| 1 | No HTTPS by default | Critical | Open — see hardening checklist |
| 2 | Weak default SECRET_KEY placeholder | Critical | Open — must be changed in `.env` |
| 3 | Default admin password in codebase | Critical | Mitigated — change via env var or first-login; password is NOT sent to external services |
| 4 | PostgreSQL port exposed to host | High | Open — remove port mapping in production |
| 5 | Redis exposed to host with no auth | High | Open — remove port mapping in production |
| 6 | No rate limiting on login endpoint | High | Open — add via slowapi or Nginx |
| 7 | JWT logout does not invalidate token | High | Open — token valid for 60 min after logout |
| 8 | No refresh token endpoint | High | Open — users must re-login after 60 min |
| 9 | No database encryption at rest | Medium | Open — use OS-level disk encryption |
| 10 | CORS methods/headers not restricted | Medium | Open — restrict in production |
| 11 | No security headers in Nginx | Medium | Open — add to nginx.conf |
| 12 | SQL queries logged when DEBUG=True | Medium | Mitigated — DEBUG defaults to False |
| 13 | Password hashing | ✅ Fixed | bcrypt via passlib |
| 14 | SQL injection | ✅ Fixed | SQLAlchemy ORM (parameterised queries) |
| 15 | File upload type validation | ✅ Fixed | Extension whitelist + size limit |
| 16 | Path traversal in file upload | ✅ Fixed | UUID filenames + os.path.join |
| 17 | Role-based access control | ✅ Fixed | admin / user / viewer enforced |
| 18 | Document ownership isolation | ✅ Fixed | User ID checked on all document endpoints |
| 19 | Password expiry enforcement | ✅ Fixed | Admin-configurable; forced change on login |
| 20 | User self-service password change | ✅ Fixed | `/change-password` page + API endpoint |
| 21 | App branding without code changes | ✅ Fixed | Admin panel → Branding & Security |

---

## Reporting a Vulnerability

If you discover a security vulnerability in DocuAI, please report it responsibly:

1. **Do not** open a public GitHub issue for security vulnerabilities
2. Email the maintainer at the support email configured in your deployment
3. Include a description of the issue, steps to reproduce, and potential impact
4. Allow reasonable time for a fix before public disclosure

Security fixes will be documented in this file with their remediation status updated.
