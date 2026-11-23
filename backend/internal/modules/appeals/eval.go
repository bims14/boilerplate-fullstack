package appeals

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"

	"boilerplate/internal/modules/audit"
	"boilerplate/internal/modules/jobs"
	"boilerplate/internal/platform/queue"
	"boilerplate/internal/shared/reqctx"
)

//go:embed testdata/golden.json
var goldenRaw []byte

// EvalCase is one labelled appeal for the classification benchmark.
type EvalCase struct {
	Text     string `json:"text"`
	Category string `json:"category"`
}

// EvalReport is the benchmark outcome: accuracy plus a confusion matrix
// (actual category → predicted category counts).
type EvalReport struct {
	Total     int                       `json:"total"`
	Correct   int                       `json:"correct"`
	Accuracy  float64                   `json:"accuracy"`
	Escalated int                       `json:"escalated"`
	Confusion map[string]map[string]int `json:"confusion"`
}

// GoldenSet loads the fixed benchmark (10 categories × 10 appeals). Few-shot
// examples for the classifier prompt must come from a different pool.
func GoldenSet() ([]EvalCase, error) {
	var cases []EvalCase
	if err := json.Unmarshal(goldenRaw, &cases); err != nil {
		return nil, err
	}
	return cases, nil
}

// Evaluate classifies every case and scores the result. It uses the same
// ClassifyText path as production, so the number reflects real behaviour.
func Evaluate(ctx context.Context, p *reqctx.Principal, pl *Pipeline, cases []EvalCase, progress func(int, string)) (EvalReport, error) {
	rep := EvalReport{Confusion: map[string]map[string]int{}}
	for i, c := range cases {
		cat, conf, err := pl.ClassifyText(ctx, p, c.Text)
		if err != nil {
			return rep, err
		}
		rep.Total++
		if conf < pl.Confidence {
			rep.Escalated++
		}
		if cat == c.Category {
			rep.Correct++
		}
		if rep.Confusion[c.Category] == nil {
			rep.Confusion[c.Category] = map[string]int{}
		}
		rep.Confusion[c.Category][cat]++
		if progress != nil {
			progress((i+1)*100/len(cases), fmt.Sprintf("%d/%d обращений", i+1, len(cases)))
		}
	}
	if rep.Total > 0 {
		rep.Accuracy = float64(rep.Correct) / float64(rep.Total)
	}
	return rep, nil
}

type evalPayload struct {
	UserID string     `json:"user_id"`
	Cases  []EvalCase `json:"cases"`
}

// registerEval wires the benchmark job (called from RegisterJobs).
func (s *Service) registerEval(j *jobs.Service) {
	j.Register(TaskEval, func(ctx context.Context, run *jobs.Run) (any, error) {
		var in evalPayload
		if err := run.Decode(&in); err != nil {
			return nil, err
		}
		uid, err := uuid.Parse(in.UserID)
		if err != nil {
			return nil, err
		}
		perms, err := s.perms.Effective(ctx, uid)
		if err != nil {
			return nil, err
		}
		p := &reqctx.Principal{UserID: uid, Perms: perms}
		ctx = reqctx.WithPrincipal(ctx, p)
		// Benchmark the classifier itself, not the production cache.
		evalPl := NewPipeline(s.pipeline.model, s.pipeline.rag, s.pipeline.tools, nil)
		return Evaluate(ctx, p, evalPl, in.Cases, func(pct int, msg string) { run.Progress(pct, msg) })
	}, queue.MaxRetry(1), queue.Timeout(10*time.Minute))
}

// StartEval enqueues the benchmark over the golden set.
func (s *Service) StartEval(ctx context.Context, p *reqctx.Principal) (jobs.Job, error) {
	cases, err := GoldenSet()
	if err != nil {
		return jobs.Job{}, err
	}
	job, err := s.jobs.Enqueue(ctx, &p.UserID, TaskEval, evalPayload{UserID: p.UserID.String(), Cases: cases})
	if err != nil {
		return jobs.Job{}, err
	}
	s.audit.Record(ctx, audit.Event{Action: "appeals.eval", ResourceType: "appeal_eval", ResourceID: job.ID.String(),
		Metadata: map[string]any{"cases": len(cases)}})
	return job, nil
}
