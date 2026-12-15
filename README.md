# Private Business Brain (v0.1 Reference Seed)

Private Business Brain gives resource-constrained schools, cooperatives, and SMEs private AI over their own documents, accessible via WhatsApp and maintainable without dedicated software engineers.

This v0.1 Reference Seed is built with **NestJS (TypeScript)**, **PostgreSQL 17 (`pgvector` + `tsvector`)**, and an OpenAI-compatible **Model Router** supporting **DeepInfra** by default and **local Ollama** via `.env`.

> **License:** Apache 2.0  
> **Architecture Docs:** [docs/PRD.md](docs/PRD.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

---

## Architectural Layers

1. **`src/knowledge/` — Private Knowledge Engine:** Document ingestion (`.txt`, `.md`, `.csv`, `.pdf`), SHA-256 deduplication, overlap chunking (`800` chars / `150` overlap), and pre-filtered hybrid search (`pgvector` cosine similarity + PostgreSQL `ts_rank_cd`).
2. **`src/models/` — Flexible AI Infrastructure:** OpenAI-compatible `ModelRouterService` standardized on **768-d embeddings** (`BAAI/bge-base-en-v1.5` on DeepInfra or `nomic-embed-text` on Ollama).
3. **`src/governance/` — Privacy, Portability & RBAC:** Pre-retrieval SQL role/department filtering (`staff < manager < admin`), query audit logging, and admin-only JSON data export (`GET /api/v1/governance/export`).
4. **`src/operations/` & `scripts/` — Day-Two Maintenance:** Health & database footprint diagnostics (`GET /api/v1/ops/health`) plus checksum-verified, optionally AES-256-encrypted `backup.sh` and `restore.sh`.

---

## Quick Start (Docker Compose)

1. **Configure environment:**
   ```bash
   cp .env.example .env
   # Set AI_API_KEY in .env (for DeepInfra), or switch to local Ollama (see below)
   ```

2. **Start PostgreSQL 17 (`pgvector`) and the NestJS API:**
   ```bash
   docker compose up -d --build
   ```

3. **Verify system health:**
   ```bash
   curl -s http://localhost:3000/api/v1/ops/health | jq
   ```

---

## Inference Configuration (DeepInfra Default vs. Local Ollama)

By default, the Model Router targets **DeepInfra** (`768`-d embeddings via `BAAI/bge-base-en-v1.5`):

```env
AI_MODE=external
LLM_BASE_URL=https://api.deepinfra.com/v1/openai
LLM_MODEL=Qwen/Qwen2.5-7B-Instruct
EMBED_BASE_URL=https://api.deepinfra.com/v1/openai
EMBED_MODEL=BAAI/bge-base-en-v1.5
AI_API_KEY=your_deepinfra_api_key
```

### Switching to 100% Offline Local Mode (Ollama)

Update `.env` without changing any application code or re-indexing existing 768-d vectors:

```env
AI_MODE=local
LLM_BASE_URL=http://host.docker.internal:11434/v1
LLM_MODEL=qwen2.5:7b-instruct
EMBED_BASE_URL=http://host.docker.internal:11434/v1
EMBED_MODEL=nomic-embed-text
AI_API_KEY=ollama
```

---

## API Usage Examples

All `knowledge` and `governance` endpoints expect caller identity headers:
- `x-actor-id` (e.g., `ada@bluehouse.org`)
- `x-actor-role` (`staff` | `manager` | `admin`)
- `x-actor-department` (e.g., `general`, `admin`, `finance`)
- Optional `x-api-key` if `PBB_API_KEY` is configured in `.env`.

### 1. Ingest Documents
```bash
# JSON ingestion (general staff guide)
curl -X POST http://localhost:3000/api/v1/knowledge/documents \
  -H "Content-Type: application/json" \
  -H "x-actor-id: admin-1" \
  -H "x-actor-role: admin" \
  -H "x-actor-department: admin" \
  -d '{
    "title": "Bluehouse Staff Guide",
    "department": "general",
    "min_role": "staff",
    "content": "Standard office hours are 09:00 to 17:00 WAT. Leave requests must be submitted 5 working days in advance."
  }'

# Multipart file upload (restricted admin/manager policy)
curl -X POST http://localhost:3000/api/v1/knowledge/documents \
  -H "x-actor-id: admin-1" \
  -H "x-actor-role: admin" \
  -H "x-actor-department: admin" \
  -F "file=@./executive-policy.pdf" \
  -F "title=Executive Compensation Policy" \
  -F "department=admin" \
  -F "min_role=manager"
```

### 2. Permission-Filtered Hybrid Q&A
```bash
# Staff query (returns cited answer from general guide)
curl -X POST http://localhost:3000/api/v1/knowledge/query \
  -H "Content-Type: application/json" \
  -H "x-actor-id: staff-1" \
  -H "x-actor-role: staff" \
  -H "x-actor-department: engineering" \
  -d '{"question": "What are the office hours?", "topK": 5}'

# Staff query targeting restricted policy (zero unauthorized chunks retrieved)
curl -X POST http://localhost:3000/api/v1/knowledge/query \
  -H "Content-Type: application/json" \
  -H "x-actor-id: staff-1" \
  -H "x-actor-role: staff" \
  -H "x-actor-department: engineering" \
  -d '{"question": "What is the executive compensation policy?"}'
```

### 3. Institutional Data Export (Admin Only)
```bash
curl -o pbb-export.json \
  -H "x-actor-id: admin-1" \
  -H "x-actor-role: admin" \
  -H "x-actor-department: admin" \
  "http://localhost:3000/api/v1/governance/export"
```

---

## Backup & Disaster Recovery

```bash
# Create backup (.dump or .dump.enc if BACKUP_PASSPHRASE is set) + .sha256
./scripts/backup.sh

# Verify SHA-256, decrypt if needed, restore, and verify row counts
./scripts/restore.sh ./backups/pbb_YYYYMMDD_HHMMSS.dump
```

---

## Local Development & Tests

```bash
npm install
npm run typecheck
npm test
npm run build
```

