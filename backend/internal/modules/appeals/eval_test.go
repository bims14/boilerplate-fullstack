package appeals

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"

	"boilerplate/internal/modules/ai"
	"boilerplate/internal/shared/reqctx"
)

// evalModel is a deterministic keyword classifier standing in for a tuned LLM.
type evalModel struct{ fakeModel }

func (m evalModel) Generate(_ context.Context, req ai.Request) (*ai.Response, error) {
	return m.respond(req)
}
func (m evalModel) Step(_ context.Context, req ai.Request, _ func(string)) (*ai.Response, error) {
	return m.respond(req)
}

func (evalModel) respond(req ai.Request) (*ai.Response, error) {
	text := ""
	for i := len(req.Messages) - 1; i >= 0; i-- {
		if req.Messages[i].Role == ai.RoleUser {
			text = strings.ToLower(req.Messages[i].Content)
			break
		}
	}
	cat := "prochee"
	switch {
	case containsAny(text, "жкх", "отоплен", "коммунал", "управляющ", "лифт", "подъезд", "благоустрой", "водоснабж", "капитальн"):
		cat = "zhkh"
	case containsAny(text, "пособи", "пенс", "выплат", "субсиди", "малоимущ", "ветеран", "материальн", "льгот", "безработиц", "многодетн"):
		cat = "soczashchita"
	case containsAny(text, "врач", "поликлин", "лекар", "больниц", "анализ", "вакцин", "госпитал", "реабилитац", "препарат", "диспансер", "медицин", "лечени"):
		cat = "zdravoohranenie"
	case containsAny(text, "школ", "детск", "сад", "учебник", "егэ", "образоват", "класс", "питани"):
		cat = "obrazovanie"
	case containsAny(text, "автобус", "дорог", "тротуар", "переход", "остановк", "маршрут", "перевозчик", "проезж", "освещен", "транспорт", "проездн"):
		cat = "transport"
	case containsAny(text, "участ", "земл", "кадастр", "гараж", "пай", "застройк", "постройк"):
		cat = "zemlya"
	case containsAny(text, "магазин", "товар", "торг", "кафе", "потребител", "ярмарк", "рынок", "алкогол", "цен"):
		cat = "torgovlya"
	case containsAny(text, "свалк", "отход", "эколог", "рек", "дерев", "полигон", "загрязн", "мусор", "утилиз", "окружающ", "вырубк"):
		cat = "ekologiya"
	case containsAny(text, "полици", "безопас", "собак", "камер", "пожарн", "пиротехн", "патрул", "террор", "дружин", "притон"):
		cat = "bezopasnost"
	}
	return &ai.Response{Content: `{"category":"` + cat + `","confidence":0.95}`, Model: "eval", FinishReason: "stop",
		Usage: ai.Usage{InputTokens: 10, OutputTokens: 5}}, nil
}

func containsAny(s string, subs ...string) bool {
	for _, sub := range subs {
		if strings.Contains(s, sub) {
			return true
		}
	}
	return false
}

func TestGoldenSet(t *testing.T) {
	cases, err := GoldenSet()
	if err != nil {
		t.Fatal(err)
	}
	if len(cases) != 100 {
		t.Fatalf("golden set must have 100 cases, got %d", len(cases))
	}
	per := map[string]int{}
	for _, c := range cases {
		if !categoryKeys[c.Category] {
			t.Fatalf("unknown category %q", c.Category)
		}
		per[c.Category]++
	}
	if len(per) != len(Categories) {
		t.Fatalf("expected %d categories, got %d", len(Categories), len(per))
	}
	for k, n := range per {
		if n != 10 {
			t.Fatalf("category %s has %d cases, want 10", k, n)
		}
	}
}

func TestEvaluate(t *testing.T) {
	cases, _ := GoldenSet()
	pl := NewPipeline(&evalModel{}, fakeRetriever{}, fakeTools{}, nil)
	p := reqctx.NewPrincipal(uuid.New(), "eval@example.com", PermProcess)
	rep, err := Evaluate(context.Background(), p, pl, cases, nil)
	if err != nil {
		t.Fatal(err)
	}
	if rep.Total != 100 || rep.Escalated != 0 {
		t.Fatalf("total=%d escalated=%d", rep.Total, rep.Escalated)
	}
	if rep.Accuracy < 0.7 {
		t.Fatalf("keyword classifier accuracy too low: %.2f", rep.Accuracy)
	}
	if len(rep.Confusion) != len(Categories) {
		t.Fatalf("confusion matrix categories: %d", len(rep.Confusion))
	}
	if rep.Correct == 0 || rep.Accuracy > 1 {
		t.Fatalf("bad report: %+v", rep)
	}
}

// capturingModel records every prompt the pipeline sends, to assert the PII
// invariant: raw personal data never reaches the model.
type capturingModel struct {
	fakeModel
	inputs []string
}

func (m *capturingModel) Generate(ctx context.Context, req ai.Request) (*ai.Response, error) {
	m.capture(req)
	return m.fakeModel.Generate(ctx, req)
}
func (m *capturingModel) Step(ctx context.Context, req ai.Request, d func(string)) (*ai.Response, error) {
	m.capture(req)
	return m.fakeModel.Step(ctx, req, d)
}
func (m *capturingModel) capture(req ai.Request) {
	m.inputs = append(m.inputs, req.System)
	for _, msg := range req.Messages {
		m.inputs = append(m.inputs, msg.Content)
	}
}

func TestPipelineNeverSendsRawPII(t *testing.T) {
	raw := "Заявитель Иванов Иван Иванович, тел +7 916 123-45-67, просит ответ по ЖКХ"
	masked, _ := Mask(raw)
	cm := &capturingModel{}
	pl := NewPipeline(cm, fakeRetriever{}, fakeTools{}, nil)
	a := &Appeal{RawText: raw, MaskedText: masked, Entities: map[string]any{}, LawRefs: []LawRef{}}
	p := reqctx.NewPrincipal(uuid.New(), "op@example.com", PermProcess)
	if err := pl.Run(context.Background(), p, a, func(int, string) {}); err != nil {
		t.Fatal(err)
	}
	if len(cm.inputs) == 0 {
		t.Fatal("model was never called")
	}
	for _, in := range cm.inputs {
		if strings.Contains(in, "Иванов Иван Иванович") || strings.Contains(in, "+7 916 123-45-67") {
			t.Fatalf("raw PII reached the model: %q", in)
		}
	}
}
