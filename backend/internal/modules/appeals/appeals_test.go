package appeals

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"boilerplate/internal/modules/ai"
	"boilerplate/internal/modules/audit"
	"boilerplate/internal/modules/files"
	"boilerplate/internal/modules/jobs"
	"boilerplate/internal/platform/queue"
	"boilerplate/internal/shared/apperr"
	"boilerplate/internal/shared/pagination"
	"boilerplate/internal/shared/reqctx"
	"boilerplate/internal/shared/testutil"
)

// ---- fakes ----

type fakeRepo struct {
	mu sync.Mutex
	m  map[uuid.UUID]Appeal
}

func newFakeRepo() *fakeRepo { return &fakeRepo{m: map[uuid.UUID]Appeal{}} }

func (r *fakeRepo) Create(_ context.Context, owner uuid.UUID, fileID *uuid.UUID, raw, masked string, pii map[string]string) (Appeal, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	a := Appeal{ID: uuid.New(), OwnerID: owner, Status: StatusNew, SourceFileID: fileID, RawText: raw,
		MaskedText: masked, PIIMap: pii, Entities: map[string]any{}, LawRefs: []LawRef{}, Pipeline: []Stage{}, CreatedAt: time.Now()}
	r.m[a.ID] = a
	return a, nil
}
func (r *fakeRepo) Get(_ context.Context, id uuid.UUID) (Appeal, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	a, ok := r.m[id]
	if !ok {
		return Appeal{}, apperr.NotFound("appeal")
	}
	return a, nil
}
func (r *fakeRepo) List(_ context.Context, f Filter, p pagination.Params) ([]Appeal, int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []Appeal
	for _, a := range r.m {
		if f.OwnerID != nil && a.OwnerID != *f.OwnerID {
			continue
		}
		if f.Status != "" && a.Status != f.Status {
			continue
		}
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	total := int64(len(out))
	lo := min(int(p.Offset()), len(out))
	hi := min(lo+int(p.Limit()), len(out))
	return out[lo:hi], total, nil
}
func (r *fakeRepo) Update(_ context.Context, a Appeal) (Appeal, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.m[a.ID] = a
	return a, nil
}
func (r *fakeRepo) SetJob(_ context.Context, id, jobID uuid.UUID, status string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	a := r.m[id]
	a.JobID, a.Status = &jobID, status
	r.m[id] = a
	return nil
}
func (r *fakeRepo) Claim(_ context.Context, id uuid.UUID) (int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	a, ok := r.m[id]
	if !ok {
		return 0, apperr.NotFound("appeal")
	}
	switch a.Status {
	case StatusNew, StatusFailed, StatusRejected, StatusNeedsHuman:
		a.Status = StatusProcessing
		r.m[id] = a
		return 1, nil
	}
	return 0, nil
}
func (r *fakeRepo) Delete(_ context.Context, id uuid.UUID) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.m, id)
	return nil
}
func (r *fakeRepo) Stats(_ context.Context, _ *uuid.UUID) (Stats, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return Stats{Total: int64(len(r.m))}, nil
}

type fakeFiles struct {
	lastUpload []byte
	lastName   string
}

func (f *fakeFiles) Upload(_ context.Context, _ *reqctx.Principal, name string, r io.Reader, _ ...string) (files.File, error) {
	b, _ := io.ReadAll(r)
	f.lastUpload, f.lastName = b, name
	return files.File{ID: uuid.New(), OriginalName: name, Mime: "application/pdf", Size: int64(len(b))}, nil
}
func (f *fakeFiles) Open(_ context.Context, _ *reqctx.Principal, _ uuid.UUID) (files.File, io.ReadCloser, error) {
	return files.File{OriginalName: "appeal.txt"}, io.NopCloser(strings.NewReader("текст обращения")), nil
}

type fakeJobs struct {
	lastType string
	lastPay  any
}

func (j *fakeJobs) Enqueue(_ context.Context, _ *uuid.UUID, taskType string, payload any, _ ...queue.Option) (jobs.Job, error) {
	j.lastType, j.lastPay = taskType, payload
	return jobs.Job{ID: uuid.New(), Type: taskType}, nil
}

type fakePerms struct{}

func (fakePerms) Effective(context.Context, uuid.UUID) (map[string]struct{}, error) {
	return map[string]struct{}{PermProcess: {}, PermApprove: {}, PermRead: {}, PermWrite: {}, "ai:use": {}, "rag:read": {}}, nil
}

type fakeProvider struct{}

func (fakeProvider) Name() string  { return "fake" }
func (fakeProvider) Model() string { return "fake-1" }
func (fakeProvider) Ready() error  { return nil }
func (fakeProvider) Generate(context.Context, ai.Request) (*ai.Response, error) {
	return &ai.Response{}, nil
}
func (fakeProvider) Stream(context.Context, ai.Request, func(string)) (*ai.Response, error) {
	return &ai.Response{}, nil
}
func (fakeProvider) Embed(context.Context, []string) ([][]float32, ai.Usage, error) {
	return nil, ai.Usage{}, nil
}

type fakeModel struct{ classifyConf float64 }

func (m *fakeModel) conf() float64 {
	if m.classifyConf == 0 {
		return 0.95
	}
	return m.classifyConf
}
func (m *fakeModel) ChatProvider() ai.Provider                           { return fakeProvider{} }
func (m *fakeModel) MaxTokens() int                                      { return 1000 }
func (m *fakeModel) CheckLimit(context.Context, *reqctx.Principal) error { return nil }
func (m *fakeModel) RecordUsage(_ context.Context, _ *reqctx.Principal, model, _ string, u ai.Usage) ai.UsageInfo {
	return ai.UsageInfo{Model: model, InputTokens: u.InputTokens, OutputTokens: u.OutputTokens, CostUSD: 0.001}
}
func (m *fakeModel) Embed(_ context.Context, texts []string) ([][]float32, error) {
	out := make([][]float32, len(texts))
	for i := range texts {
		out[i] = []float32{1, 0, 0}
	}
	return out, nil
}
func (m *fakeModel) Generate(_ context.Context, req ai.Request) (*ai.Response, error) {
	return m.respond(req)
}
func (m *fakeModel) Step(_ context.Context, req ai.Request, _ func(string)) (*ai.Response, error) {
	return m.respond(req)
}
func (m *fakeModel) respond(req ai.Request) (*ai.Response, error) {
	resp := func(s string) *ai.Response {
		return &ai.Response{Content: s, Model: "fake-1", FinishReason: "stop", Usage: ai.Usage{InputTokens: 10, OutputTokens: 5}}
	}
	switch {
	case strings.Contains(req.System, "Classifier"):
		b, _ := json.Marshal(classifyResult{Category: "zhkh", Confidence: m.conf()})
		return resp(string(b)), nil
	case strings.Contains(req.System, "Extractor"):
		return resp(`{"entities":{"услуга":"ЖКХ"}}`), nil
	case strings.Contains(req.System, "LegalResearcher"):
		last := req.Messages[len(req.Messages)-1]
		if last.Role == ai.RoleUser {
			return &ai.Response{Model: "fake-1", FinishReason: "tool_calls", Usage: ai.Usage{InputTokens: 10, OutputTokens: 5},
				ToolCalls: []ai.ToolCall{{ID: "c1", Name: "search_laws", Arguments: json.RawMessage(`{"query":"жкх"}`)}}}, nil
		}
		return resp("Найдены нормы ЖКХ."), nil
	case strings.Contains(req.System, "Writer"):
		return resp("Уважаемый [ФИО_1]! Рассмотрев обращение, сообщаем [1]."), nil
	case strings.Contains(req.System, "Reviewer"):
		return resp(`{"verdict":"pass"}`), nil
	}
	return resp("ok"), nil
}

var testRef = LawRef{DocumentID: uuid.New(), DocumentName: "Закон о ЖКХ", ChunkID: uuid.New(),
	Snippet: "Статья 1", Score: 0.9, Content: "Статья 1. Порядок предоставления услуг ЖКХ."}

type fakeRetriever struct{}

func (fakeRetriever) RetrieveShared(_ context.Context, _, collection string, _ int) ([]ai.Citation, error) {
	if collection == "laws" {
		return []ai.Citation{{DocumentID: testRef.DocumentID, DocumentName: testRef.DocumentName, ChunkID: testRef.ChunkID,
			Snippet: testRef.Snippet, Score: testRef.Score, Content: testRef.Content}}, nil
	}
	return []ai.Citation{{DocumentName: "Шаблон", Content: "Шаблон ответа: Уважаемый заявитель..."}}, nil
}

type fakeTools struct{}

func (fakeTools) Call(context.Context, *reqctx.Principal, string, json.RawMessage) (string, error) {
	b, _ := json.Marshal([]LawRef{testRef})
	return string(b), nil
}

type env struct {
	repo  *fakeRepo
	files *fakeFiles
	jobs  *fakeJobs
	svc   *Service
	audit *audit.Memory
	alice *reqctx.Principal
	bob   *reqctx.Principal
	admin *reqctx.Principal
}

func newEnv() env {
	rec := audit.NewMemory()
	repo, fs, jq := newFakeRepo(), &fakeFiles{}, &fakeJobs{}
	pl := NewPipeline(&fakeModel{}, fakeRetriever{}, fakeTools{}, nil)
	return env{
		repo: repo, files: fs, jobs: jq,
		svc:   NewService(repo, fs, jq, fakePerms{}, pl, nil, rec),
		audit: rec,
		alice: reqctx.NewPrincipal(uuid.New(), "alice@example.com", PermRead, PermWrite, PermProcess, PermApprove),
		bob:   reqctx.NewPrincipal(uuid.New(), "bob@example.com", PermRead, PermWrite, PermProcess, PermApprove),
		admin: reqctx.NewPrincipal(uuid.New(), "admin@example.com", PermRead, PermWrite, PermProcess, PermApprove, PermReadAny, PermWriteAny, PermProcessAny, PermApproveAny),
	}
}

func (e env) router(p *reqctx.Principal) http.Handler {
	h := NewHandler(e.svc)
	return testutil.Router(p, func(r chi.Router) { h.Routes(r) })
}

var ctx = context.Background()

// ---- PII ----

func TestPIIMasking(t *testing.T) {
	raw := "Заявитель Иванов Иван Иванович, тел +7 916 123-45-67, email ivanov@mail.ru, паспорт 45 10 123456, СНИЛС 123-456-789 01, адрес ул. Ленина, дом 5"
	masked, m := Mask(raw)
	for _, secret := range []string{"Иванов Иван Иванович", "+7 916 123-45-67", "ivanov@mail.ru", "45 10 123456", "123-456-789 01", "ул. Ленина"} {
		if strings.Contains(masked, secret) {
			t.Fatalf("PII leaked into masked text: %q still in %q", secret, masked)
		}
	}
	if len(m) == 0 {
		t.Fatal("expected placeholders")
	}
	if got := Reidentify(masked, m); got != raw {
		t.Fatalf("reidentify mismatch:\n got %q\nwant %q", got, raw)
	}
	if kinds := DetectPII(raw); len(kinds) < 4 {
		t.Fatalf("DetectPII found too little: %v", kinds)
	}
	if kinds := DetectPII(masked); len(kinds) != 0 {
		t.Fatalf("masked text must be clean, got %v", kinds)
	}
}

func TestCheckCompliance(t *testing.T) {
	pii, ok := CheckCompliance("Ответ [1] без данных", 1)
	if len(pii) != 0 || !ok {
		t.Fatalf("clean draft: pii=%v ok=%v", pii, ok)
	}
	pii, _ = CheckCompliance("Иванов Иван Иванович получил ответ", 1)
	if len(pii) == 0 {
		t.Fatal("expected PII detection")
	}
	if _, ok := CheckCompliance("ответ без ссылок", 2); ok {
		t.Fatal("expected missing citations")
	}
}

// ---- pipeline ----

func TestPipelineRun(t *testing.T) {
	pl := NewPipeline(&fakeModel{}, fakeRetriever{}, fakeTools{}, nil)
	a := &Appeal{MaskedText: "жалоба на жкх [ФИО_1]", Entities: map[string]any{}, LawRefs: []LawRef{}}
	p := reqctx.NewPrincipal(uuid.New(), "op@example.com", PermProcess, "ai:use", "rag:read")
	if err := pl.Run(ctx, p, a, func(int, string) {}); err != nil {
		t.Fatal(err)
	}
	if a.Status != StatusReview || a.Category != "zhkh" {
		t.Fatalf("status=%s category=%s", a.Status, a.Category)
	}
	if len(a.LawRefs) == 0 {
		t.Fatal("expected law refs from the research tool loop")
	}
	if !strings.Contains(a.Draft, "[1]") {
		t.Fatalf("draft must cite refs: %q", a.Draft)
	}
	if len(a.Pipeline) != 5 {
		t.Fatalf("expected 5 stages, got %d", len(a.Pipeline))
	}
	if a.CostUSD <= 0 || a.InputTokens == 0 {
		t.Fatalf("usage not accounted: cost=%v tokens=%d", a.CostUSD, a.InputTokens)
	}
}

func TestPipelineEscalation(t *testing.T) {
	pl := NewPipeline(&fakeModel{classifyConf: 0.5}, fakeRetriever{}, fakeTools{}, nil)
	a := &Appeal{MaskedText: "непонятное обращение"}
	p := reqctx.NewPrincipal(uuid.New(), "op@example.com", PermProcess)
	if err := pl.Run(ctx, p, a, func(int, string) {}); err != nil {
		t.Fatal(err)
	}
	if a.Status != StatusNeedsHuman {
		t.Fatalf("low confidence must escalate, got %s", a.Status)
	}
	if a.Draft != "" {
		t.Fatal("escalated appeal must have no draft")
	}
}

// ---- service ----

func TestServiceOwnership(t *testing.T) {
	e := newEnv()
	a, err := e.svc.Create(ctx, e.alice, CreateRequest{Text: "моё обращение"})
	if err != nil || a.OwnerID != e.alice.UserID {
		t.Fatalf("%+v %v", a, err)
	}
	if _, err := e.svc.Get(ctx, e.bob, a.ID); !apperr.Is(err, "not_found") {
		t.Fatalf("foreign read: %v", err)
	}
	if _, err := e.svc.Approve(ctx, e.bob, a.ID); !apperr.Is(err, "not_found") {
		t.Fatalf("foreign approve: %v", err)
	}
	if _, err := e.svc.Get(ctx, e.admin, a.ID); err != nil {
		t.Fatalf("admin read: %v", err)
	}
	if err := e.svc.Delete(ctx, e.alice, a.ID); err != nil {
		t.Fatal(err)
	}
	want := []string{"appeals.create", "appeals.delete"}
	if got := e.audit.Actions(); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("audit=%v want %v", got, want)
	}
}

func TestServiceCreateMasksPII(t *testing.T) {
	e := newEnv()
	a, err := e.svc.Create(ctx, e.alice, CreateRequest{Text: "Заявитель Петров Пётр Петрович, тел 89161234567"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(a.MaskedText, "Петров Пётр Петрович") {
		t.Fatal("create must mask PII")
	}
	if len(a.PIIMap) == 0 {
		t.Fatal("expected pii map")
	}
	// The API view must not expose raw text or the map.
	b, _ := json.Marshal(a)
	if strings.Contains(string(b), "Петров") || strings.Contains(string(b), "pii_map") {
		t.Fatalf("raw PII exposed in JSON: %s", b)
	}
}

func TestServiceApproveExport(t *testing.T) {
	e := newEnv()
	a, _ := e.svc.Create(ctx, e.alice, CreateRequest{Text: "Заявитель Сидоров Сидор Сидорович просит ответ"})
	// Drive the pipeline directly to reach review.
	a.Status = StatusProcessing
	pl := NewPipeline(&fakeModel{}, fakeRetriever{}, fakeTools{}, nil)
	if err := pl.Run(ctx, e.alice, &a, func(int, string) {}); err != nil {
		t.Fatal(err)
	}
	a, _ = e.repo.Update(ctx, a)
	// Export before approval is rejected.
	if _, err := e.svc.Export(ctx, e.alice, a.ID); !apperr.Is(err, "appeal_not_approved") {
		t.Fatalf("export before approve: %v", err)
	}
	approved, err := e.svc.Approve(ctx, e.alice, a.ID)
	if err != nil || approved.Status != StatusApproved {
		t.Fatalf("approve: %+v %v", approved, err)
	}
	f, err := e.svc.Export(ctx, e.alice, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(e.files.lastUpload, []byte("%PDF-")) {
		t.Fatalf("export must produce a PDF, got %q", e.files.lastUpload[:min(8, len(e.files.lastUpload))])
	}
	if f.ID == uuid.Nil {
		t.Fatal("expected stored file")
	}
}

func TestProcessJobIdempotency(t *testing.T) {
	e := newEnv()
	a, _ := e.svc.Create(ctx, e.alice, CreateRequest{Text: "жалоба на жкх"})
	_ = e.repo.SetJob(ctx, a.ID, uuid.New(), StatusProcessing)
	in := processPayload{AppealID: a.ID, UserID: e.alice.UserID}
	noop := func(int, string) {}
	res, err := e.svc.processAppeal(ctx, in, noop)
	if err != nil {
		t.Fatal(err)
	}
	if res.(map[string]any)["status"] != StatusReview {
		t.Fatalf("first run: %v", res)
	}
	// Redelivery: already processed → skipped no-op.
	res2, err := e.svc.processAppeal(ctx, in, noop)
	if err != nil {
		t.Fatal(err)
	}
	if res2.(map[string]any)["skipped"] != true {
		t.Fatalf("redelivery must skip: %v", res2)
	}
}

// ---- HTTP ----

func TestHTTPCrud(t *testing.T) {
	e := newEnv()
	h := e.router(e.alice)
	rec := testutil.Do(t, h, "POST", "/appeals/", map[string]string{"text": "  жалоба на жкх  "})
	testutil.Want(t, rec, http.StatusCreated)
	a := testutil.Decode[Appeal](t, rec)
	if a.Status != StatusNew || a.MaskedText != "жалоба на жкх" {
		t.Fatalf("%+v", a)
	}
	testutil.Want(t, testutil.Do(t, h, "GET", "/appeals/"+a.ID.String(), nil), http.StatusOK)
	testutil.Want(t, testutil.Do(t, h, "GET", "/appeals/?page=1&per_page=5", nil), http.StatusOK)
	list := testutil.Decode[pagination.Response[Appeal]](t, testutil.Do(t, h, "GET", "/appeals/", nil))
	if list.Meta.Total != 1 {
		t.Fatalf("%+v", list)
	}
	testutil.Want(t, testutil.Do(t, h, "DELETE", "/appeals/"+a.ID.String(), nil), http.StatusNoContent)
	testutil.Want(t, testutil.Do(t, h, "GET", "/appeals/"+a.ID.String(), nil), http.StatusNotFound)
}

func TestHTTPValidationAndGuards(t *testing.T) {
	e := newEnv()
	h := e.router(e.alice)
	cases := []struct {
		method, path string
		body         any
		status       int
		code         string
	}{
		{"POST", "/appeals/", map[string]string{}, 422, "validation_failed"},
		{"POST", "/appeals/", "{broken", 400, "bad_request"},
		{"GET", "/appeals/not-a-uuid", nil, 400, "bad_request"},
		{"GET", "/appeals/?status=weird", nil, 422, "validation_failed"},
		{"GET", "/appeals/" + uuid.NewString(), nil, 404, "not_found"},
		{"GET", "/appeals/?scope=all", nil, 403, "forbidden"},
	}
	for _, c := range cases {
		rec := testutil.Do(t, h, c.method, c.path, c.body)
		if rec.Code != c.status || testutil.ErrorCode(t, rec) != c.code {
			t.Errorf("%s %s: got %d %s, want %d %s", c.method, c.path, rec.Code, rec.Body.String(), c.status, c.code)
		}
	}
	a, _ := e.svc.Create(ctx, e.alice, CreateRequest{Text: "secret"})
	path := "/appeals/" + a.ID.String()
	noPerms := reqctx.NewPrincipal(uuid.New(), "nobody@example.com")
	testutil.Want(t, testutil.Do(t, e.router(nil), "GET", path, nil), http.StatusUnauthorized)
	testutil.Want(t, testutil.Do(t, e.router(noPerms), "GET", path, nil), http.StatusForbidden)
	testutil.Want(t, testutil.Do(t, e.router(e.bob), "GET", path, nil), http.StatusNotFound)
	testutil.Want(t, testutil.Do(t, e.router(e.admin), "GET", path, nil), http.StatusOK)
}
