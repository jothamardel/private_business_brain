CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Documents Table (Metadata & Access Governance)
CREATE TABLE IF NOT EXISTS documents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    title TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    department TEXT NOT NULL DEFAULT 'general',       -- e.g., 'general', 'admin', 'academic', 'finance'
    min_role TEXT NOT NULL DEFAULT 'staff',           -- 'staff' | 'manager' | 'admin'
    checksum_sha256 TEXT NOT NULL UNIQUE,             -- Prevents duplicate ingestion
    uploaded_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Document Chunks Table (Text, Full-Text Search & Vector Embeddings)
CREATE TABLE IF NOT EXISTS document_chunks (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    page_number INTEGER,
    content TEXT NOT NULL,
    search_tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
    embedding VECTOR(768) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for fast pre-filtered hybrid retrieval
CREATE INDEX IF NOT EXISTS idx_documents_dept_role ON documents (department, min_role);
CREATE INDEX IF NOT EXISTS idx_chunks_document_id ON document_chunks (document_id);
CREATE INDEX IF NOT EXISTS idx_chunks_tsv ON document_chunks USING GIN (search_tsv);
CREATE INDEX IF NOT EXISTS idx_chunks_embedding ON document_chunks USING hnsw (embedding vector_cosine_ops);

-- 3. Query Audit Log (Accountability & Pilot Evaluation Metrics)
CREATE TABLE IF NOT EXISTS query_audit_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    actor_id TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    actor_department TEXT NOT NULL,
    query_text TEXT NOT NULL,
    cited_document_ids UUID[] NOT NULL DEFAULT '{}',
    model_provider TEXT NOT NULL,
    latency_ms INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

