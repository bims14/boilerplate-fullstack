-- name: CreateAppeal :one
INSERT INTO appeals (owner_id, source_file_id, raw_text, masked_text, pii_map)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: GetAppeal :one
SELECT * FROM appeals WHERE id = $1;

-- name: ListAppeals :many
SELECT * FROM appeals
WHERE (sqlc.narg('owner_id')::uuid IS NULL OR owner_id = sqlc.narg('owner_id'))
  AND (sqlc.arg('status')::text = '' OR status = sqlc.arg('status'))
  AND (sqlc.arg('q')::text = '' OR raw_text ILIKE '%' || sqlc.arg('q') || '%' OR category ILIKE '%' || sqlc.arg('q') || '%')
ORDER BY created_at DESC, id
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');

-- name: CountAppeals :one
SELECT count(*) FROM appeals
WHERE (sqlc.narg('owner_id')::uuid IS NULL OR owner_id = sqlc.narg('owner_id'))
  AND (sqlc.arg('status')::text = '' OR status = sqlc.arg('status'))
  AND (sqlc.arg('q')::text = '' OR raw_text ILIKE '%' || sqlc.arg('q') || '%' OR category ILIKE '%' || sqlc.arg('q') || '%');

-- name: UpdateAppeal :one
UPDATE appeals SET
    status = $2, category = $3, confidence = $4, entities = $5, law_refs = $6,
    draft = $7, approved_text = $8, export_file_id = $9, pipeline = $10,
    cost_usd = $11, input_tokens = $12, output_tokens = $13, processing_ms = $14,
    error = $15, updated_at = now()
WHERE id = $1 RETURNING *;

-- name: SetAppealJob :exec
UPDATE appeals SET job_id = $2, status = $3, updated_at = now() WHERE id = $1;

-- name: ClaimAppeal :execrows
UPDATE appeals SET status = 'processing', updated_at = now()
WHERE id = $1 AND status IN ('new', 'failed', 'rejected', 'needs_human');

-- name: DeleteAppeal :execrows
DELETE FROM appeals WHERE id = $1;

-- name: AppealStats :one
SELECT
    count(*) AS total,
    count(*) FILTER (WHERE status = 'new') AS new_count,
    count(*) FILTER (WHERE status = 'processing') AS processing_count,
    count(*) FILTER (WHERE status = 'review') AS review_count,
    count(*) FILTER (WHERE status = 'approved') AS approved_count,
    count(*) FILTER (WHERE status = 'rejected') AS rejected_count,
    count(*) FILTER (WHERE status = 'needs_human') AS needs_human_count,
    count(*) FILTER (WHERE status = 'failed') AS failed_count,
    COALESCE(avg(processing_ms) FILTER (WHERE processing_ms > 0), 0)::double precision AS avg_processing_ms,
    COALESCE(avg(cost_usd) FILTER (WHERE cost_usd > 0), 0)::double precision AS avg_cost_usd,
    COALESCE(sum(input_tokens), 0)::bigint AS input_tokens,
    COALESCE(sum(output_tokens), 0)::bigint AS output_tokens
FROM appeals
WHERE (sqlc.narg('owner_id')::uuid IS NULL OR owner_id = sqlc.narg('owner_id'));
