# Product Requirements Document (PRD): Private Business Brain — v0.1 Reference Seed

- **Version:** 0.1.0 (Initial Engineering Sprint)
- **Author:** Mbiplang Ardel (Bluehouse Technologies)
- **Target Repository:** `github.com/jothamardel/private-business-brain`
- **License:** Apache 2.0
- **Primary Stack:** NestJS (TypeScript), PostgreSQL 17 (`pgvector`), DeepInfra (OpenAI-compatible API with drop-in local Ollama fallback)

---

## 1. Objective & Strategic Purpose

Build and publish a working, runnable **v0.1 Reference Seed** of **Private Business Brain**.

Rather than shipping a heavy end-user frontend in v0.1, this initial sprint validates our core architectural thesis: **maintainable, privacy-preserving, low-footprint Community AI Infrastructure (CAI)** designed for resource-constrained schools, cooperatives, and SMEs. Document ingestion, role-based access filtering, hybrid search, pluggable model routing, and automated backup/recovery all operate cleanly inside a minimal container footprint that local innovation hubs can sustain without dedicated DevOps teams.

### Success Definition (v0.1 Done Criteria)
1. A reproducible `docker-compose.yml` running **PostgreSQL 17 (`pgvector`)** and the **NestJS** API service.
2. A modular **NestJS** codebase organized explicitly around the **4 Architectural Layers** (`knowledge`, `models`, `governance`, `operations`).
3. Working, verified HTTP endpoints for:
   - Document ingestion (`POST /api/v1/knowledge/documents`)
   - Permission-filtered, source-cited Q&A (`POST /api/v1/knowledge/query`)
   - Institutional data portability export (`GET /api/v1/governance/export`)
   - Day-two system diagnostics (`GET /api/v1/ops/health`)
4. Tested one-command disaster recovery scripts (`scripts/backup.sh` and `scripts/restore.sh`) with SHA-256 checksum verification and optional AES-256 encryption.
5. Complete `README.md`, `docs/PRD.md`, and `docs/ARCHITECTURE.md` committed to the public repository.

---

## 2. Scope & Non-Goals

| In Scope (v0.1 Sprint) | Out of Scope (Deferred to Q1/Q2 Roadmap) |
| :--- | :--- |
| NestJS modular monolith (`Knowledge`, `Models`, `Governance`, `Operations`) | Full web dashboard / Next.js frontend UI |
| Single-database PostgreSQL 17 + `pgvector` + `tsvector` architecture | Live WhatsApp Business Cloud webhook integration (adapter stub only) |
| Plain-text, Markdown, CSV, and text-based PDF ingestion + overlap chunking | Scanned-image OCR pipelines |
| Pre-retrieval SQL RBAC filtering (`department` + `min_role`) | Multi-tenant OAuth2 / enterprise SSO federation |
| Hybrid retrieval (`pgvector` cosine similarity + `tsvector` full-text rank) | Web UI for backup scheduling |
| Unified `ModelRouterService` wired to **DeepInfra** (with `.env` switch to local **Ollama**) | Multi-hop autonomous agents |
| CLI backup & restore shell scripts (`scripts/backup.sh`, `scripts/restore.sh`) | Kubernetes / Helm deployment manifests |

---

## 3. System Architecture & Inference Configuration

### 3.1 Core Stack
- **API & Orchestration:** Node.js 22 LTS + NestJS 11 (TypeScript strict mode)
- **Database & Vector Store:** PostgreSQL 17 (`pgvector/pgvector:pg17`)
- **Database Driver:** `pg` connection pool with parameterized SQL
- **Document Parsing:** `pdf-parse` (for `.pdf`) and native UTF-8 parsing (for `.md`, `.txt`, `.csv`)
- **Inference & Embeddings:** Unified OpenAI-compatible HTTP client targeting **DeepInfra** (`https://api.deepinfra.com/v1/openai`), switchable to local **Ollama** (`http://host.docker.internal:11434/v1`) via `.env` with zero code changes.

### 3.2 Embedding Dimension Alignment
`BAAI/bge-base-en-v1.5` (DeepInfra) and `nomic-embed-text` (Ollama) both output **768-dimensional** vectors (`VECTOR(768)`), allowing institutions to switch between external and local inference without re-indexing existing document chunks.

---

## 4. Functional Requirements by Layer

1. **`KnowledgeModule` (Layer 1: Private Knowledge Engine)**
   - Document ingestion (`POST /api/v1/knowledge/documents`) via `multipart/form-data` or JSON, SHA-256 deduplication (`409 Conflict` on duplicates), overlap chunking (`800` chars / `150` overlap), PDF page-number tracking, and structured CSV row formatting.
   - Pre-filtered hybrid search & cited Q&A (`POST /api/v1/knowledge/query`) combining cosine similarity and `ts_rank_cd` with strict SQL-boundary RBAC and inline `[Title | Chunk #N]` citations.
   - Document listing (`GET /api/v1/knowledge/documents`) and admin deletion (`DELETE /api/v1/knowledge/documents/:id`).
2. **`ModelsModule` (Layer 2: Flexible AI Infrastructure)**
   - OpenAI-compatible `ModelRouterService` supporting batched 768-d embeddings, grounded chat completions (`temperature: 0.1`), configurable timeouts, and reachability checks.
3. **`GovernanceModule` (Layer 3: Privacy, Portability & Access Control)**
   - `GovernanceGuard` validating `x-actor-id`, `x-actor-role`, `x-actor-department` (plus optional `PBB_API_KEY`).
   - `GET /api/v1/governance/export` (`admin` only) returning zero-lock-in JSON export of documents, chunks, and query audit logs.
4. **`OperationsModule` (Layer 4: Day-Two Maintenance & Resilience)**
   - `GET /api/v1/ops/health` reporting PostgreSQL + `pgvector` health, corpus counts, DB footprint, and AI upstream reachability.
   - `scripts/backup.sh` and `scripts/restore.sh` supporting custom-format dumps, SHA-256 verification, and optional AES-256-CBC encryption.

