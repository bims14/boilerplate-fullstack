package appeals

import (
	"bytes"
	"context"
	"errors"
	"io"
	"time"

	"github.com/google/uuid"

	"boilerplate/internal/modules/audit"
	"boilerplate/internal/modules/files"
	"boilerplate/internal/modules/jobs"
	"boilerplate/internal/modules/rag"
	"boilerplate/internal/platform/observability"
	"boilerplate/internal/platform/queue"
	"boilerplate/internal/shared/apperr"
	"boilerplate/internal/shared/pagination"
	"boilerplate/internal/shared/reqctx"
)

// Repository is declared by the consumer so tests can swap it for a fake.
type Repository interface {
	Create(ctx context.Context, owner uuid.UUID, fileID *uuid.UUID, raw, masked string, pii map[string]string) (Appeal, error)
	Get(ctx context.Context, id uuid.UUID) (Appeal, error)
	List(ctx context.Context, f Filter, p pagination.Params) ([]Appeal, int64, error)
	Update(ctx context.Context, a Appeal) (Appeal, error)
	SetJob(ctx context.Context, id, jobID uuid.UUID, status string) error
	Claim(ctx context.Context, id uuid.UUID) (int64, error)
	Delete(ctx context.Context, id uuid.UUID) error
	Stats(ctx context.Context, owner *uuid.UUID) (Stats, error)
}

type FileStore interface {
	Upload(ctx context.Context, p *reqctx.Principal, name string, r io.Reader, allowedExt ...string) (files.File, error)
	Open(ctx context.Context, p *reqctx.Principal, id uuid.UUID) (files.File, io.ReadCloser, error)
}

type JobQueue interface {
	Enqueue(ctx context.Context, owner *uuid.UUID, taskType string, payload any, opts ...queue.Option) (jobs.Job, error)
}

// PermissionLoader rebuilds a user's permissions inside the background job.
type PermissionLoader interface {
	Effective(ctx context.Context, userID uuid.UUID) (map[string]struct{}, error)
}

// TraceCleaner removes an appeal's LLM traces on deletion (data retention).
type TraceCleaner interface {
	DeleteTraces(ctx context.Context, traceID string) error
}

type Service struct {
	repo         Repository
	files        FileStore
	jobs         JobQueue
	perms        PermissionLoader
	pipeline     *Pipeline
	cache        *SemanticCache
	audit        audit.Recorder
	traceCleaner TraceCleaner
}

// SetTraceCleaner wires the observability store for trace cleanup on delete.
func (s *Service) SetTraceCleaner(tc TraceCleaner) { s.traceCleaner = tc }

func NewService(repo Repository, fs FileStore, jq JobQueue, perms PermissionLoader, pl *Pipeline, cache *SemanticCache, rec audit.Recorder) *Service {
	return &Service{repo: repo, files: fs, jobs: jq, perms: perms, pipeline: pl, cache: cache, audit: rec}
}

// load enforces ownership; a foreign appeal is reported as 404.
func (s *Service) load(ctx context.Context, p *reqctx.Principal, id uuid.UUID, perm string) (Appeal, error) {
	a, err := s.repo.Get(ctx, id)
	if err != nil {
		return Appeal{}, err
	}
	if !p.CanAccess(perm, a.OwnerID) {
		return Appeal{}, apperr.NotFound("appeal")
	}
	return a, nil
}

func (s *Service) Create(ctx context.Context, p *reqctx.Principal, req CreateRequest) (Appeal, error) {
	raw := req.Text
	var fileID *uuid.UUID
	if req.FileID != nil {
		f, rc, err := s.files.Open(ctx, p, *req.FileID)
		if err != nil {
			return Appeal{}, err
		}
		text, err := rag.ExtractText(f.OriginalName, rc)
		_ = rc.Close()
		if err != nil {
			return Appeal{}, apperr.BadRequest("не удалось извлечь текст из файла: " + apperr.From(err).Message)
		}
		raw = text
		fileID = req.FileID
	}
	if raw == "" {
		return Appeal{}, apperr.Validation(map[string]string{"text": "обращение не содержит текста"})
	}
	masked, pii := Mask(raw)
	a, err := s.repo.Create(ctx, p.UserID, fileID, raw, masked, pii)
	if err != nil {
		return Appeal{}, err
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.create", ResourceType: "appeal", ResourceID: a.ID.String(),
		Metadata: map[string]any{"chars": len([]rune(raw)), "masked": len(pii)}})
	return a, nil
}

func (s *Service) Get(ctx context.Context, p *reqctx.Principal, id uuid.UUID) (Appeal, error) {
	return s.load(ctx, p, id, PermRead)
}

func (s *Service) List(ctx context.Context, p *reqctx.Principal, f Filter, all bool, pg pagination.Params) ([]Appeal, int64, error) {
	if all {
		if !p.Can(PermReadAny) {
			return nil, 0, apperr.MissingPermission(PermReadAny)
		}
	} else {
		f.OwnerID = &p.UserID
	}
	return s.repo.List(ctx, f, pg)
}

func (s *Service) Update(ctx context.Context, p *reqctx.Principal, id uuid.UUID, req UpdateRequest) (Appeal, error) {
	a, err := s.load(ctx, p, id, PermWrite)
	if err != nil {
		return Appeal{}, err
	}
	if a.Status != StatusReview && a.Status != StatusNeedsHuman {
		return Appeal{}, apperr.Conflict("appeal_not_editable", "черновик можно править только на стадии проверки")
	}
	if req.Draft != nil {
		a.Draft = *req.Draft
	}
	out, err := s.repo.Update(ctx, a)
	if err != nil {
		return Appeal{}, err
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.update", ResourceType: "appeal", ResourceID: id.String()})
	return out, nil
}

func (s *Service) Delete(ctx context.Context, p *reqctx.Principal, id uuid.UUID) error {
	if _, err := s.load(ctx, p, id, PermWrite); err != nil {
		return err
	}
	if err := s.repo.Delete(ctx, id); err != nil {
		return err
	}
	if s.traceCleaner != nil {
		_ = s.traceCleaner.DeleteTraces(ctx, id.String())
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.delete", ResourceType: "appeal", ResourceID: id.String()})
	return nil
}

type processPayload struct {
	AppealID uuid.UUID `json:"appeal_id"`
	UserID   uuid.UUID `json:"user_id"`
}

// Process enqueues the pipeline job. Re-running is allowed from new, failed,
// rejected and needs_human states.
func (s *Service) Process(ctx context.Context, p *reqctx.Principal, id uuid.UUID) (jobs.Job, error) {
	a, err := s.load(ctx, p, id, PermProcess)
	if err != nil {
		return jobs.Job{}, err
	}
	switch a.Status {
	case StatusNew, StatusFailed, StatusRejected, StatusNeedsHuman:
	default:
		return jobs.Job{}, apperr.Conflict("appeal_busy", "обращение уже обрабатывается или утверждено")
	}
	if err := s.pipeline.model.ChatProvider().Ready(); err != nil {
		return jobs.Job{}, err
	}
	// Claim before enqueue so a fast worker never sees a non-processing row,
	// and two concurrent Process calls cannot both start the pipeline.
	n, err := s.repo.Claim(ctx, id)
	if err != nil {
		return jobs.Job{}, err
	}
	if n == 0 {
		return jobs.Job{}, apperr.Conflict("appeal_busy", "обращение уже обрабатывается или утверждено")
	}
	job, err := s.jobs.Enqueue(ctx, &p.UserID, TaskProcess, processPayload{AppealID: id, UserID: p.UserID})
	if err != nil {
		_, _ = s.repo.Update(context.WithoutCancel(ctx), a) // revert the claim
		return jobs.Job{}, err
	}
	if err := s.repo.SetJob(ctx, id, job.ID, StatusProcessing); err != nil {
		return jobs.Job{}, err
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.process", ResourceType: "appeal", ResourceID: id.String(),
		Metadata: map[string]any{"job_id": job.ID.String()}})
	return job, nil
}

func (s *Service) Approve(ctx context.Context, p *reqctx.Principal, id uuid.UUID) (Appeal, error) {
	a, err := s.load(ctx, p, id, PermApprove)
	if err != nil {
		return Appeal{}, err
	}
	if a.Status != StatusReview {
		return Appeal{}, apperr.Conflict("appeal_not_reviewable", "утвердить можно только черновик на проверке")
	}
	a.ApprovedText = a.Draft
	a.Status = StatusApproved
	out, err := s.repo.Update(ctx, a)
	if err != nil {
		return Appeal{}, err
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.approve", ResourceType: "appeal", ResourceID: id.String()})
	return out, nil
}

func (s *Service) Reject(ctx context.Context, p *reqctx.Principal, id uuid.UUID) (Appeal, error) {
	a, err := s.load(ctx, p, id, PermApprove)
	if err != nil {
		return Appeal{}, err
	}
	if a.Status != StatusReview && a.Status != StatusNeedsHuman {
		return Appeal{}, apperr.Conflict("appeal_not_reviewable", "отклонить можно только черновик на проверке")
	}
	a.Status = StatusRejected
	out, err := s.repo.Update(ctx, a)
	if err != nil {
		return Appeal{}, err
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.reject", ResourceType: "appeal", ResourceID: id.String()})
	return out, nil
}

// Export renders the approved answer to PDF, restoring personal data from the
// server-side map. The PDF is stored as the caller's file.
func (s *Service) Export(ctx context.Context, p *reqctx.Principal, id uuid.UUID) (files.File, error) {
	a, err := s.load(ctx, p, id, PermApprove)
	if err != nil {
		return files.File{}, err
	}
	if a.Status != StatusApproved || a.ApprovedText == "" {
		return files.File{}, apperr.Conflict("appeal_not_approved", "экспорт доступен только для утверждённого ответа")
	}
	body := Reidentify(a.ApprovedText, a.PIIMap)
	title := "Ответ на обращение " + id.String()[:8]
	data, err := RenderPDF(title, body)
	if err != nil {
		return files.File{}, apperr.Internal(err)
	}
	f, err := s.files.Upload(ctx, p, "appeal-"+id.String()[:8]+".pdf", bytes.NewReader(data), ".pdf")
	if err != nil {
		return files.File{}, err
	}
	a.ExportFileID = &f.ID
	if _, err := s.repo.Update(ctx, a); err != nil {
		return files.File{}, err
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.export", ResourceType: "appeal", ResourceID: id.String(),
		Metadata: map[string]any{"file_id": f.ID.String()}})
	return f, nil
}

func (s *Service) Stats(ctx context.Context, p *reqctx.Principal, all bool) (Stats, error) {
	var owner *uuid.UUID
	if all {
		if !p.Can(PermReadAny) {
			return Stats{}, apperr.MissingPermission(PermReadAny)
		}
	} else {
		owner = &p.UserID
	}
	st, err := s.repo.Stats(ctx, owner)
	if err != nil {
		return Stats{}, err
	}
	if s.cache != nil {
		st.CacheHitRate, _ = s.cache.HitRate(ctx)
	}
	return st, nil
}

// RegisterJobs wires the pipeline into the queue.
func (s *Service) RegisterJobs(j *jobs.Service) {
	j.Register(TaskProcess, s.processJob, queue.MaxRetry(2), queue.Timeout(5*time.Minute))
	s.registerEval(j)
}

func (s *Service) processJob(ctx context.Context, run *jobs.Run) (any, error) {
	var in processPayload
	if err := run.Decode(&in); err != nil {
		return nil, err
	}
	return s.processAppeal(ctx, in, func(pct int, msg string) { run.Progress(pct, msg) })
}

func (s *Service) processAppeal(ctx context.Context, in processPayload, progress func(int, string)) (any, error) {
	perms, err := s.perms.Effective(ctx, in.UserID)
	if err != nil {
		return nil, err
	}
	p := &reqctx.Principal{UserID: in.UserID, Perms: perms}
	ctx = reqctx.WithPrincipal(ctx, p)
	ctx = observability.WithTrace(ctx, in.AppealID.String(), "appeal")
	a, err := s.repo.Get(ctx, in.AppealID)
	if err != nil {
		return nil, err
	}
	// Idempotency: a redelivered job for an already-processed appeal is a no-op.
	if a.Status != StatusProcessing {
		return map[string]any{"appeal_id": a.ID, "status": a.Status, "skipped": true}, nil
	}
	start := time.Now()
	runErr := s.pipeline.Run(ctx, p, &a, progress)
	a.ProcessingMs = time.Since(start).Milliseconds()
	if runErr != nil {
		// Only mark failed on the last attempt; earlier failures stay
		// processing so the queue retry re-runs the pipeline.
		if queue.InfoFrom(ctx).Last() || errors.Is(runErr, queue.ErrSkipRetry) {
			a.Status, a.Error = StatusFailed, apperr.From(runErr).Message
			_, _ = s.repo.Update(context.WithoutCancel(ctx), a)
		}
		return nil, runErr
	}
	if _, err := s.repo.Update(context.WithoutCancel(ctx), a); err != nil {
		return nil, err
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.processed", ResourceType: "appeal", ResourceID: a.ID.String(),
		Metadata: map[string]any{"status": a.Status, "category": a.Category, "cost_usd": a.CostUSD, "processing_ms": a.ProcessingMs}})
	return map[string]any{"appeal_id": a.ID, "status": a.Status, "category": a.Category, "cost_usd": a.CostUSD}, nil
}
