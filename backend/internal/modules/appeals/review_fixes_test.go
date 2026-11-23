package appeals

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"

	"boilerplate/internal/modules/ai"
	"boilerplate/internal/modules/jobs"
	"boilerplate/internal/platform/queue"
	"boilerplate/internal/shared/apperr"
)

func TestPIIExtendedForms(t *testing.T) {
	cases := []struct{ raw, secret string }{
		{"Иванов Иван Ильич просит ответ", "Иванов Иван Ильич"},
		{"Ахмедов Расул оглы обратился", "Ахмедов Расул оглы"},
		{"Заявитель Иванов Иван просит ответ", "Иванов Иван"},
		{"Адрес: г. Москва, Тверская 7, кв. 10", "г. Москва"},
		{"Адрес: г. Москва, Тверская 7, кв. 10", "кв. 10"},
		{"проживает ул. Ленина, дом 5, кв 10", "кв 10"},
		{"проживает ул. Ленина, дом 5, кв 10", "дом 5"},
	}
	for _, c := range cases {
		masked, m := Mask(c.raw)
		if strings.Contains(masked, c.secret) {
			t.Fatalf("PII %q leaked in %q", c.secret, masked)
		}
		if Reidentify(masked, m) != c.raw {
			t.Fatalf("reidentify mismatch for %q", c.raw)
		}
	}
}

func TestPIIPrecision(t *testing.T) {
	// Common non-PII phrases must not be masked by the context rule.
	for _, s := range []string{"от имени заявителя", "прошу отменить решение", "ответ от департамента"} {
		masked, _ := Mask(s)
		if masked != s {
			t.Fatalf("over-masking: %q → %q", s, masked)
		}
	}
}

func TestCitationsOutOfRange(t *testing.T) {
	if citationsCovered("Ответ [1] и [7]", 2) {
		t.Fatal("out-of-range citation [7] must be rejected")
	}
	if !citationsCovered("Ответ [1] и [2]", 2) {
		t.Fatal("valid citations must pass")
	}
	if citationsCovered("ответ без ссылок", 2) {
		t.Fatal("missing citations must fail")
	}
	if citationsCovered("Ответ [1]", 0) {
		t.Fatal("no references means no valid citation")
	}
}

func TestProcessClaimConflict(t *testing.T) {
	e := newEnv()
	a, _ := e.svc.Create(ctx, e.alice, CreateRequest{Text: "жалоба"})
	if _, err := e.svc.Process(ctx, e.alice, a.ID); err != nil {
		t.Fatalf("first process: %v", err)
	}
	// Now processing: a second Process must conflict, not start a second job.
	if _, err := e.svc.Process(ctx, e.alice, a.ID); !apperr.Is(err, "appeal_busy") {
		t.Fatalf("second process: %v", err)
	}
}

type failingJobs struct{}

func (failingJobs) Enqueue(context.Context, *uuid.UUID, string, any, ...queue.Option) (jobs.Job, error) {
	return jobs.Job{}, apperr.Unavailable("queue_unavailable", "down")
}

func TestProcessRevertsClaimWhenQueueDown(t *testing.T) {
	e := newEnv()
	e.svc.jobs = failingJobs{}
	a, _ := e.svc.Create(ctx, e.alice, CreateRequest{Text: "жалоба"})
	if _, err := e.svc.Process(ctx, e.alice, a.ID); !apperr.Is(err, "queue_unavailable") {
		t.Fatalf("expected queue error: %v", err)
	}
	got, _ := e.repo.Get(ctx, a.ID)
	if got.Status != StatusNew {
		t.Fatalf("claim must be reverted on enqueue failure, status=%s", got.Status)
	}
}

type failingModel struct {
	fakeModel
	err error
}

func (m *failingModel) Generate(context.Context, ai.Request) (*ai.Response, error) {
	return nil, m.err
}
func (m *failingModel) Step(context.Context, ai.Request, func(string)) (*ai.Response, error) {
	return nil, m.err
}

func TestProcessRetryKeepsProcessing(t *testing.T) {
	e := newEnv()
	a, _ := e.svc.Create(ctx, e.alice, CreateRequest{Text: "жалоба"})
	_ = e.repo.SetJob(ctx, a.ID, uuid.New(), StatusProcessing)
	// Transient failure on a non-last attempt: status stays processing for retry.
	e.svc.pipeline = NewPipeline(&failingModel{err: apperr.Unavailable("ai_unavailable", "down")}, fakeRetriever{}, fakeTools{}, nil)
	in := processPayload{AppealID: a.ID, UserID: e.alice.UserID}
	retryCtx := queue.WithInfo(ctx, queue.Info{Retry: 0, MaxRetry: 2})
	if _, err := e.svc.processAppeal(retryCtx, in, func(int, string) {}); err == nil {
		t.Fatal("expected error")
	}
	got, _ := e.repo.Get(ctx, a.ID)
	if got.Status != StatusProcessing {
		t.Fatalf("non-last failure must keep processing, got %s", got.Status)
	}
	// Skip-retry failure: marked failed immediately.
	e.svc.pipeline = NewPipeline(&failingModel{err: fmt.Errorf("%w: bad input", queue.ErrSkipRetry)}, fakeRetriever{}, fakeTools{}, nil)
	_ = e.repo.SetJob(ctx, a.ID, uuid.New(), StatusProcessing)
	if _, err := e.svc.processAppeal(ctx, in, func(int, string) {}); err == nil {
		t.Fatal("expected error")
	}
	got, _ = e.repo.Get(ctx, a.ID)
	if got.Status != StatusFailed {
		t.Fatalf("skip-retry failure must mark failed, got %s", got.Status)
	}
}
