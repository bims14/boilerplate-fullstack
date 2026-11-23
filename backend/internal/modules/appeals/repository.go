package appeals

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"boilerplate/internal/platform/db"
	"boilerplate/internal/platform/db/sqlcgen"
	"boilerplate/internal/shared/apperr"
	"boilerplate/internal/shared/pagination"
)

type PgRepository struct{ q *sqlcgen.Queries }

func NewRepository(pool *pgxpool.Pool) *PgRepository { return &PgRepository{q: sqlcgen.New(pool)} }

func marshal(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil || b == nil {
		return []byte("{}")
	}
	return b
}

func toAppeal(a sqlcgen.Appeal, err error) (Appeal, error) {
	if db.IsNoRows(err) {
		return Appeal{}, apperr.NotFound("appeal")
	}
	if err != nil {
		return Appeal{}, err
	}
	out := Appeal{
		ID: a.ID, OwnerID: a.OwnerID, Status: a.Status, SourceFileID: a.SourceFileID,
		RawText: a.RawText, MaskedText: a.MaskedText, Category: a.Category, Confidence: a.Confidence,
		Draft: a.Draft, ApprovedText: a.ApprovedText, ExportFileID: a.ExportFileID,
		CostUSD: a.CostUsd, InputTokens: a.InputTokens, OutputTokens: a.OutputTokens,
		ProcessingMs: a.ProcessingMs, JobID: a.JobID, Error: a.Error, CreatedAt: a.CreatedAt, UpdatedAt: a.UpdatedAt,
	}
	out.PIIMap = map[string]string{}
	_ = json.Unmarshal(a.PiiMap, &out.PIIMap)
	out.Entities = map[string]any{}
	_ = json.Unmarshal(a.Entities, &out.Entities)
	out.LawRefs = []LawRef{}
	_ = json.Unmarshal(a.LawRefs, &out.LawRefs)
	out.Pipeline = []Stage{}
	_ = json.Unmarshal(a.Pipeline, &out.Pipeline)
	return out, nil
}

func (r *PgRepository) Create(ctx context.Context, owner uuid.UUID, fileID *uuid.UUID, raw, masked string, pii map[string]string) (Appeal, error) {
	return toAppeal(r.q.CreateAppeal(ctx, sqlcgen.CreateAppealParams{
		OwnerID: owner, SourceFileID: fileID, RawText: raw, MaskedText: masked, PiiMap: marshal(pii)}))
}

func (r *PgRepository) Get(ctx context.Context, id uuid.UUID) (Appeal, error) {
	return toAppeal(r.q.GetAppeal(ctx, id))
}

func (r *PgRepository) List(ctx context.Context, f Filter, p pagination.Params) ([]Appeal, int64, error) {
	rows, err := r.q.ListAppeals(ctx, sqlcgen.ListAppealsParams{OwnerID: f.OwnerID, Status: f.Status, Q: f.Query, Lim: p.Limit(), Off: p.Offset()})
	if err != nil {
		return nil, 0, err
	}
	total, err := r.q.CountAppeals(ctx, sqlcgen.CountAppealsParams{OwnerID: f.OwnerID, Status: f.Status, Q: f.Query})
	if err != nil {
		return nil, 0, err
	}
	out := make([]Appeal, len(rows))
	for i, row := range rows {
		out[i], _ = toAppeal(row, nil)
	}
	return out, total, nil
}

func (r *PgRepository) Update(ctx context.Context, a Appeal) (Appeal, error) {
	return toAppeal(r.q.UpdateAppeal(ctx, sqlcgen.UpdateAppealParams{
		ID: a.ID, Status: a.Status, Category: a.Category, Confidence: a.Confidence,
		Entities: marshal(a.Entities), LawRefs: marshal(a.LawRefs), Draft: a.Draft, ApprovedText: a.ApprovedText,
		ExportFileID: a.ExportFileID, Pipeline: marshal(a.Pipeline), CostUsd: a.CostUSD,
		InputTokens: a.InputTokens, OutputTokens: a.OutputTokens, ProcessingMs: a.ProcessingMs, Error: a.Error}))
}

func (r *PgRepository) SetJob(ctx context.Context, id, jobID uuid.UUID, status string) error {
	return r.q.SetAppealJob(ctx, sqlcgen.SetAppealJobParams{ID: id, JobID: &jobID, Status: status})
}

// Claim atomically moves an appeal into processing; 0 rows means it was already
// claimed or is in a terminal state (the caller returns 409).
func (r *PgRepository) Claim(ctx context.Context, id uuid.UUID) (int64, error) {
	return r.q.ClaimAppeal(ctx, id)
}

func (r *PgRepository) Delete(ctx context.Context, id uuid.UUID) error {
	n, err := r.q.DeleteAppeal(ctx, id)
	if err != nil {
		return err
	}
	if n == 0 {
		return apperr.NotFound("appeal")
	}
	return nil
}

func (r *PgRepository) Stats(ctx context.Context, owner *uuid.UUID) (Stats, error) {
	row, err := r.q.AppealStats(ctx, owner)
	if err != nil {
		return Stats{}, err
	}
	return Stats{
		Total: row.Total, New: row.NewCount, Processing: row.ProcessingCount, Review: row.ReviewCount,
		Approved: row.ApprovedCount, Rejected: row.RejectedCount, NeedsHuman: row.NeedsHumanCount, Failed: row.FailedCount,
		AvgProcessingMs: row.AvgProcessingMs, AvgCostUSD: row.AvgCostUsd, InputTokens: row.InputTokens, OutputTokens: row.OutputTokens,
	}, nil
}
