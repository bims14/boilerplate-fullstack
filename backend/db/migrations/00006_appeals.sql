-- +goose Up
CREATE TABLE appeals (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    status         text NOT NULL DEFAULT 'new'
                   CHECK (status IN ('new', 'processing', 'review', 'approved', 'rejected', 'needs_human', 'failed')),
    source_file_id uuid REFERENCES files (id) ON DELETE SET NULL,
    raw_text       text NOT NULL DEFAULT '',
    masked_text    text NOT NULL DEFAULT '',
    pii_map        jsonb NOT NULL DEFAULT '{}',
    category       text NOT NULL DEFAULT '',
    confidence     double precision NOT NULL DEFAULT 0,
    entities       jsonb NOT NULL DEFAULT '{}',
    law_refs       jsonb NOT NULL DEFAULT '[]',
    draft          text NOT NULL DEFAULT '',
    approved_text  text NOT NULL DEFAULT '',
    export_file_id uuid REFERENCES files (id) ON DELETE SET NULL,
    pipeline       jsonb NOT NULL DEFAULT '[]',
    cost_usd       double precision NOT NULL DEFAULT 0,
    input_tokens   bigint NOT NULL DEFAULT 0,
    output_tokens  bigint NOT NULL DEFAULT 0,
    processing_ms  bigint NOT NULL DEFAULT 0,
    job_id         uuid,
    error          text NOT NULL DEFAULT '',
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX appeals_owner_idx ON appeals (owner_id, created_at DESC);
CREATE INDEX appeals_status_idx ON appeals (status);

-- Semantic cache for deterministic pipeline calls (classify_request, search_laws).
-- pgvector instead of Redis so the cache works without Redis (ADR 0006).
CREATE TABLE semantic_cache (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    namespace  text NOT NULL,
    query      text NOT NULL,
    embedding  vector NOT NULL,
    dims       integer NOT NULL,
    response   jsonb NOT NULL,
    hits       bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX semantic_cache_ns_idx ON semantic_cache (namespace, dims, expires_at);

-- Cross-process hit-rate accounting (the pipeline runs in the worker, the
-- dashboard reads from the API).
CREATE TABLE semantic_cache_stats (
    namespace text PRIMARY KEY,
    lookups   bigint NOT NULL DEFAULT 0,
    hits      bigint NOT NULL DEFAULT 0
);

-- +goose Down
DROP TABLE semantic_cache_stats, semantic_cache, appeals;
