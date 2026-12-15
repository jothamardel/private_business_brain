# Architecture Blueprint: Private Business Brain (v0.1)

## 1. Design Thesis

Private Business Brain is structured as a **single-database, four-layer NestJS modular monolith** designed for low operational overhead in resource-constrained institutional environments:

```mermaid
flowchart LR
    Client["HTTP Client / Future Channels"] --> Guard["Layer 3: GovernanceGuard\n(Role + Department + Optional API Key)"]
    Guard --> Knowledge["Layer 1: KnowledgeModule\n(Ingest, Chunker, Hybrid Search, Citations)"]
    Guard --> Governance["Layer 3: GovernanceModule\n(Zero-Lock-In JSON Export)"]
    Ops["Layer 4: OperationsModule\n(Health & Footprint Diagnostics)"] --> DB
    Ops --> Models
    Knowledge --> DB[("PostgreSQL 17 + pgvector\ndocuments, document_chunks, query_audit_logs")]
    Knowledge --> Models["Layer 2: ModelsModule\n(OpenAI-Compatible ModelRouterService)"]
    Governance --> DB
    Models --> DeepInfra["DeepInfra API\n(Default External)"]
    Models --> Ollama["Local Ollama\n(Offline Drop-In)"]
```

---

## 2. The Four Architectural Layers

### Layer 1: Private Knowledge Engine (`src/knowledge/`)
- **Ingestion (`POST /api/v1/knowledge/documents`)**:
  - Accepts `multipart/form-data` (`.txt`, `.md`, `.csv`, `.pdf`) or JSON (`title`, `content`, `department`, `min_role`).
  - Extracts page-numbered text from PDFs (`pdf-parse` page callbacks) and converts CSV rows into header-annotated records (`Header: Value | ...`) so tabular rows remain self-describing inside chunks.
  - Normalizes extracted text and computes a SHA-256 checksum to prevent duplicate indexing (`409 Conflict`).
  - Splits text into ~800-character chunks with ~150-character trailing overlap respecting paragraph and sentence boundaries (`chunker.util.ts`).
  - Generates 768-d embeddings and inserts `documents` + `document_chunks` atomically inside a PostgreSQL transaction.
- **Pre-Filtered Hybrid Search (`POST /api/v1/knowledge/query`)**:
  - Executes permission filtering **inside SQL before ranking or LLM prompt assembly**:
    ```sql
    WHERE d.min_role = ANY($allowed_roles::text[])
      AND ($is_admin = TRUE OR d.department = 'general' OR d.department = $actor_department)
    ```
  - Combines semantic cosine similarity with PostgreSQL full-text ranking:
    $$\text{hybrid\_score} = 0.7 \cdot \max(\text{cosine\_sim}, 0) + 0.3 \cdot \frac{\text{ts\_rank\_cd}}{1 + \text{ts\_rank\_cd}}$$
  - Short-circuits with a deterministic refusal if zero authorized chunks match.
  - Instructs the LLM to cite every claim inline as `[Title | Chunk #N]` and records every query in `query_audit_logs`.

### Layer 2: Flexible AI Infrastructure (`src/models/`)
- `ModelRouterService` targets any OpenAI-compatible `/embeddings` and `/chat/completions` endpoint using Node 22's built-in `fetch` with `AbortSignal.timeout(AI_TIMEOUT_MS)`.
- Embeddings are batched in groups of 32 and strictly validated to be **768 dimensions** (`BAAI/bge-base-en-v1.5` on DeepInfra or `nomic-embed-text` on Ollama).
- Switching between cloud inference (DeepInfra) and 100% air-gapped local inference (Ollama) requires only updating `.env` variables—no code changes or vector re-indexing.

### Layer 3: Privacy, Portability & Access Control (`src/governance/`)
- **Hierarchical Roles** (`roles.util.ts`): `staff` (1) < `manager` (2) < `admin` (3).
- **SQL-Safe Role Matching**: Role ranks are mapped in TypeScript to an explicit allowed-roles array (`staff` -> `['staff']`, `manager` -> `['staff', 'manager']`, `admin` -> `['staff', 'manager', 'admin']`) passed as `$1::text[]` to avoid alphabetical string-comparison hazards (`'admin' < 'manager' < 'staff'`).
- **Ingestion Guardrails**: Non-admin actors can only upload into `'general'` or their own department, and cannot assign a `min_role` higher than their own role.
- **Zero-Lock-In Export (`GET /api/v1/governance/export`)**: Admin-only endpoint exporting `documents`, `document_chunks` (with `?includeEmbeddings=true` optional), and `query_audit_logs` as downloadable JSON.

### Layer 4: Day-Two Maintenance & Resilience (`src/operations/` + `scripts/`)
- **Live Diagnostics (`GET /api/v1/ops/health`)**: Verifies PostgreSQL + `pgvector`, reports row counts and `pg_database_size`, and probes upstream AI `/models` reachability (returning `200` with `status: "ok" | "degraded"`, or `503` if PostgreSQL is unavailable).
- **Atomic Backup & Restore (`scripts/backup.sh`, `scripts/restore.sh`)**:
  - Uses `pg_dump -Fc` against the running Docker `db` container (or local `DATABASE_URL` fallback).
  - Supports optional AES-256-CBC PBKDF2 encryption (`BACKUP_PASSPHRASE`) and enforces `.sha256` verification prior to `pg_restore`.

---

## 3. Single-Database Footprint & Data Model

Keeping documents, RBAC metadata, `tsvector` search columns, `VECTOR(768)` embeddings (HNSW index), and `query_audit_logs` inside a single PostgreSQL 17 database ensures:
1. Transactional consistency between document metadata and vector chunks.
2. Atomic single-file backups via `pg_dump`.
3. Minimal container RAM/CPU footprint (no separate Redis, Celery, or external vector DB required in v0.1).

---

## 4. Q1/Q2 Extension Points

Future adapters (such as a **WhatsApp Business Cloud webhook adapter** or **Next.js admin portal**) integrate cleanly in front of `KnowledgeService.queryKnowledge(actor, dto)` by mapping external channel identities (e.g., verified phone numbers) to an `ActorContext` (`{ id, role, department }`) without altering retrieval, RBAC, or model routing.

