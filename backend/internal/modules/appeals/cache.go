package appeals

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Embedder turns text into a vector (implemented by *ai.Service).
type Embedder interface {
	Embed(ctx context.Context, texts []string) ([][]float32, error)
}

// SemanticCache caches deterministic pipeline calls by embedding similarity.
// It lives in Postgres/pgvector so it works without Redis (ADR 0006). A hit
// requires cosine similarity >= Threshold within the same namespace and dims.
// Hit-rate accounting is stored in the database so the worker (which runs the
// pipeline) and the API (which serves the dashboard) share the same numbers.
type SemanticCache struct {
	pool      *pgxpool.Pool
	embed     Embedder
	Threshold float64
	TTL       time.Duration
}

func NewSemanticCache(pool *pgxpool.Pool, embed Embedder) *SemanticCache {
	return &SemanticCache{pool: pool, embed: embed, Threshold: 0.97, TTL: 24 * time.Hour}
}

func vectorLiteral(v []float32) string {
	var b strings.Builder
	b.WriteByte('[')
	for i, x := range v {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.FormatFloat(float64(x), 'g', -1, 32))
	}
	b.WriteByte(']')
	return b.String()
}

func (c *SemanticCache) account(ctx context.Context, namespace string, hit bool) {
	inc := 0
	if hit {
		inc = 1
	}
	_, _ = c.pool.Exec(context.WithoutCancel(ctx), `
		INSERT INTO semantic_cache_stats (namespace, lookups, hits) VALUES ($1, 1, $2)
		ON CONFLICT (namespace) DO UPDATE
		SET lookups = semantic_cache_stats.lookups + 1, hits = semantic_cache_stats.hits + $2`,
		namespace, inc)
}

// Get unmarshals a cached response into dst when a similar enough query exists.
func (c *SemanticCache) Get(ctx context.Context, namespace, query string, dst any) (bool, error) {
	vectors, err := c.embed.Embed(ctx, []string{query})
	if err != nil || len(vectors) != 1 {
		return false, err
	}
	hit := false
	defer func() { c.account(ctx, namespace, hit) }()
	v := vectors[0]
	var resp []byte
	var score float64
	err = c.pool.QueryRow(ctx, `
		SELECT response, 1 - (embedding <=> $1::vector) AS score
		FROM semantic_cache
		WHERE namespace = $2 AND dims = $3 AND expires_at > now()
		ORDER BY embedding <=> $1::vector
		LIMIT 1`,
		vectorLiteral(v), namespace, len(v)).Scan(&resp, &score)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	if score < c.Threshold {
		return false, nil
	}
	if err := json.Unmarshal(resp, dst); err != nil {
		return false, nil
	}
	hit = true
	_, _ = c.pool.Exec(ctx, `UPDATE semantic_cache SET hits = hits + 1
		WHERE id = (SELECT id FROM semantic_cache WHERE namespace = $1 AND dims = $2 AND expires_at > now()
			ORDER BY embedding <=> $3::vector LIMIT 1)`, namespace, len(v), vectorLiteral(v))
	return true, nil
}

// Put stores a response for the query and opportunistically purges expired rows.
func (c *SemanticCache) Put(ctx context.Context, namespace, query string, val any) error {
	vectors, err := c.embed.Embed(ctx, []string{query})
	if err != nil || len(vectors) != 1 {
		return err
	}
	resp, err := json.Marshal(val)
	if err != nil {
		return err
	}
	_, err = c.pool.Exec(ctx, `
		INSERT INTO semantic_cache (namespace, query, embedding, dims, response, expires_at)
		VALUES ($1, $2, $3::vector, $4, $5, $6)`,
		namespace, query, vectorLiteral(vectors[0]), len(vectors[0]), resp, time.Now().UTC().Add(c.TTL))
	if err != nil {
		return err
	}
	_, _ = c.pool.Exec(context.WithoutCancel(ctx), `DELETE FROM semantic_cache WHERE expires_at < now()`)
	return nil
}

// HitRate is the database-wide cache hit ratio (for the dashboard).
func (c *SemanticCache) HitRate(ctx context.Context) (float64, error) {
	var lookups, hits int64
	err := c.pool.QueryRow(ctx, `SELECT COALESCE(sum(lookups), 0), COALESCE(sum(hits), 0) FROM semantic_cache_stats`).Scan(&lookups, &hits)
	if err != nil {
		return 0, err
	}
	if lookups == 0 {
		return 0, nil
	}
	return float64(hits) / float64(lookups), nil
}

// FlushNamespace drops cached entries after the corpus is reindexed.
func (c *SemanticCache) FlushNamespace(ctx context.Context, namespace string) error {
	_, err := c.pool.Exec(ctx, `DELETE FROM semantic_cache WHERE namespace = $1`, namespace)
	return err
}
