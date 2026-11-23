//go:build integration

package integration

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"boilerplate/internal/modules/ai"
	"boilerplate/internal/modules/appeals"
	"boilerplate/internal/modules/files"
	"boilerplate/internal/modules/rag"
	"boilerplate/internal/platform/config"
	"boilerplate/internal/platform/observability"
	"boilerplate/internal/shared/apperr"
	"boilerplate/internal/shared/pagination"
)

func TestAppealsRepository(t *testing.T) {
	repo := appeals.NewRepository(pool)
	alice, bob := newUser(t), newUser(t)
	pii := map[string]string{"[ФИО_1]": "Иванов Иван Иванович"}
	a, err := repo.Create(ctx, alice.ID, nil, "Иванов Иван Иванович просит ответ", " [ФИО_1] просит ответ", pii)
	if err != nil || a.Status != appeals.StatusNew {
		t.Fatalf("%+v %v", a, err)
	}
	if a.PIIMap["[ФИО_1]"] != "Иванов Иван Иванович" {
		t.Fatalf("pii_map jsonb round-trip: %+v", a.PIIMap)
	}
	// jsonb fields survive Update → Get.
	a.Status, a.Category, a.Confidence = appeals.StatusReview, "zhkh", 0.95
	a.Entities = map[string]any{"услуга": "ЖКХ"}
	a.LawRefs = []appeals.LawRef{{DocumentID: uuid.New(), DocumentName: "Закон", ChunkID: uuid.New(), Snippet: "ст.1", Score: 0.9, Content: "текст"}}
	a.Pipeline = []appeals.Stage{{Name: "classifier", Status: "ok", Summary: "zhkh", DurationMS: 10, InputTokens: 5, OutputTokens: 3, CostUSD: 0.001}}
	a.Draft, a.CostUSD, a.InputTokens, a.ProcessingMs = "Ответ [1]", 0.002, 8, 1234
	if _, err := repo.Update(ctx, a); err != nil {
		t.Fatal(err)
	}
	got, err := repo.Get(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Category != "zhkh" || got.Entities["услуга"] != "ЖКХ" || len(got.LawRefs) != 1 || len(got.Pipeline) != 1 || got.PIIMap["[ФИО_1]"] == "" {
		t.Fatalf("jsonb round-trip lost data: %+v", got)
	}
	// Ownership filter + stats.
	if _, err := repo.Create(ctx, bob.ID, nil, "bob", "bob", nil); err != nil {
		t.Fatal(err)
	}
	pg := pagination.Params{Page: 1, PerPage: 10}
	if _, total, _ := repo.List(ctx, appeals.Filter{OwnerID: &alice.ID}, pg); total != 1 {
		t.Fatalf("alice sees %d", total)
	}
	if _, total, _ := repo.List(ctx, appeals.Filter{Status: appeals.StatusReview}, pg); total != 1 {
		t.Fatalf("status filter: %d", total)
	}
	st, err := repo.Stats(ctx, &alice.ID)
	if err != nil || st.Total != 1 || st.Review != 1 || st.AvgProcessingMs != 1234 {
		t.Fatalf("stats: %+v %v", st, err)
	}
	// CHECK constraint rejects unknown statuses.
	bad := a
	bad.Status = "bogus"
	if _, err := repo.Update(ctx, bad); err == nil {
		t.Fatal("status CHECK must reject unknown statuses")
	}
	if err := repo.Delete(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Get(ctx, a.ID); !apperr.Is(err, "not_found") {
		t.Fatalf("deleted appeal: %v", err)
	}
}

func TestRAGSharedSearch(t *testing.T) {
	owner, other := newUser(t), newUser(t)
	frepo := files.NewRepository(pool)
	rrepo := rag.NewRepository(pool)
	store := rag.NewPgVectorStore(pool)
	m := ai.NewMock()
	seed := func(u uuid.UUID, collection, text string) {
		f, err := frepo.Create(ctx, files.File{ID: uuid.New(), OwnerID: u, StorageKey: uuid.NewString() + ".txt",
			OriginalName: "law.txt", Mime: "text/plain", Size: 1, SHA256: "x"})
		if err != nil {
			t.Fatal(err)
		}
		doc, err := rrepo.Create(ctx, u, collection, f.ID, "law.txt")
		if err != nil {
			t.Fatal(err)
		}
		vecs, _, _ := m.Embed(ctx, []string{text})
		if err := store.Replace(ctx, doc, []rag.Chunk{{Index: 0, Content: text, Embedding: vecs[0]}}); err != nil {
			t.Fatal(err)
		}
		if _, err := rrepo.SetStatus(ctx, doc.ID, rag.StatusReady, "", 1); err != nil {
			t.Fatal(err)
		}
	}
	seed(owner.ID, "laws", "ЖКХ начисления за коммунальные услуги статья 1")
	seed(other.ID, "laws", "ЖКХ содержание общего имущества статья 2")
	seed(owner.ID, "private", "Секретный документ частной коллекции")

	q, _, _ := m.Embed(ctx, []string{"ЖКХ коммунальные услуги"})
	hits, err := store.SearchShared(ctx, rag.Query{Collection: "laws", Embedding: q[0], TopK: 5})
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 2 {
		t.Fatalf("shared search must span owners in the corpus collection: %d", len(hits))
	}
	// A private collection is not part of the shared corpus.
	priv, err := store.SearchShared(ctx, rag.Query{Collection: "private", Embedding: q[0], TopK: 5})
	if err != nil {
		t.Fatal(err)
	}
	if len(priv) != 1 {
		t.Fatalf("store searches the given collection; the service allowlist gates it: %d", len(priv))
	}
	// Service-level allowlist rejects non-shared collections.
	svc := rag.NewService(rrepo, nil, nil, rag.NewChunker(800, 100), mockEmbed{m}, store, nil, nil, rag.Options{TopK: 4, MinScore: 0.0})
	if _, err := svc.RetrieveShared(ctx, "запрос", "private", 4); !apperr.Is(err, "validation_failed") {
		t.Fatalf("RetrieveShared must reject non-corpus collections: %v", err)
	}
	cites, err := svc.RetrieveShared(ctx, "ЖКХ коммунальные услуги", "laws", 4)
	if err != nil || len(cites) != 2 {
		t.Fatalf("RetrieveShared laws: %d %v", len(cites), err)
	}
}

type mockEmbed struct{ m *ai.Mock }

func (e mockEmbed) Embed(ctx context.Context, texts []string) ([][]float32, error) {
	v, _, err := e.m.Embed(ctx, texts)
	return v, err
}

func TestSemanticCache(t *testing.T) {
	cache := appeals.NewSemanticCache(pool, mockEmbed{ai.NewMock()})
	cache.TTL = time.Hour
	type val struct {
		Category string `json:"category"`
	}
	if err := cache.Put(ctx, "classify", "жалоба на жкх начисления", val{Category: "zhkh"}); err != nil {
		t.Fatal(err)
	}
	var got val
	hit, err := cache.Get(ctx, "classify", "жалоба на жкх начисления", &got)
	if err != nil || !hit || got.Category != "zhkh" {
		t.Fatalf("identical query must hit: hit=%v got=%+v err=%v", hit, got, err)
	}
	var miss val
	hit, _ = cache.Get(ctx, "classify", "совершенно другой текст про экологию и отходы", &miss)
	if hit {
		t.Fatal("dissimilar query must miss")
	}
	// Namespace isolation.
	var ns val
	hit, _ = cache.Get(ctx, "laws", "жалоба на жкх начисления", &ns)
	if hit {
		t.Fatal("another namespace must not hit")
	}
	if rate, err := cache.HitRate(ctx); err != nil || rate <= 0 || rate > 1 {
		t.Fatalf("hit rate = %v err = %v", rate, err)
	}
	if err := cache.FlushNamespace(ctx, "classify"); err != nil {
		t.Fatal(err)
	}
	hit, _ = cache.Get(ctx, "classify", "жалоба на жкх начисления", &got)
	if hit {
		t.Fatal("flushed namespace must miss")
	}
}

func TestLLMTraces(t *testing.T) {
	rec := observability.NewRecorder(pool, config.LangfuseConfig{})
	rctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go rec.Run(rctx)
	p := observability.WrapProvider(ai.NewMock(), rec, 1.0, 2.0)
	traceID := uniq("appeal")
	marked := observability.WithTrace(rctx, traceID, "appeal")
	req := ai.Request{Messages: []ai.Message{{Role: ai.RoleUser, Content: "жалоба на жкх"}}}
	if _, err := p.Generate(marked, req); err != nil {
		t.Fatal(err)
	}
	var traces []observability.Trace
	eventually(t, "trace stored", func() bool {
		traces, _ = rec.Traces(ctx, traceID)
		return len(traces) == 1
	})
	if traces[0].Kind != "generate" || traces[0].InputTokens == 0 || traces[0].TraceID != traceID {
		t.Fatalf("trace: %+v", traces[0])
	}
}
