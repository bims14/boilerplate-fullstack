package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"boilerplate/internal/modules/appeals"
	"boilerplate/internal/platform/httpx"
	"boilerplate/internal/platform/middleware"
	"boilerplate/internal/shared/reqctx"
	"boilerplate/internal/shared/tools"
)

// wireAppeals builds the MFC appeal module on top of the AI service, the shared
// tool registry, the RAG corpus and the permission service. The sub-agent
// pipeline runs as a background job; the hardened agent runtime is untouched.
func (a *App) wireAppeals() {
	var retriever appeals.Retriever
	if a.RAG != nil {
		retriever = a.RAG
	}
	cache := appeals.NewSemanticCache(a.Pool, a.AI)
	if a.RAG != nil {
		a.RAG.SetSharedInvalidator(func(ctx context.Context, collection string) {
			_ = cache.FlushNamespace(ctx, collection)
		})
	}
	pl := appeals.NewPipeline(a.AI, retriever, a.Tools, cache)
	a.Appeals = appeals.NewService(appeals.NewRepository(a.Pool), a.Files, a.Jobs, a.Permissions, pl, cache, a.Audit)
	a.Appeals.SetTraceCleaner(a.Tracer)
	a.Appeals.RegisterJobs(a.Jobs)
	a.registerAppealTools(pl, cache)
}

// registerAppealTools exposes the pipeline stages as tools the interactive
// agent can call. They run as the calling user; ownership rules apply.
func (a *App) registerAppealTools(pl *appeals.Pipeline, cache *appeals.SemanticCache) {
	a.Tools.MustRegister(tools.Tool{
		Name:        "classify_request",
		Description: "Классифицирует обращение гражданина по справочнику категорий МФЦ. Возвращает JSON {category, confidence}.",
		Permission:  appeals.PermProcess,
		Schema:      json.RawMessage(`{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":32000}},"required":["text"],"additionalProperties":false}`),
		Handler: func(ctx context.Context, args json.RawMessage) (string, error) {
			var in struct {
				Text string `json:"text"`
			}
			_ = json.Unmarshal(args, &in)
			cat, conf, err := pl.ClassifyText(ctx, reqctx.PrincipalFrom(ctx), in.Text)
			if err != nil {
				return "", err
			}
			b, _ := json.Marshal(map[string]any{"category": cat, "title": appeals.CategoryTitle(cat), "confidence": conf})
			return string(b), nil
		},
	})
	a.Tools.MustRegister(tools.Tool{
		Name:        "extract_entities",
		Description: "Извлекает сущности из обращения (услуга, даты, номер, адрес). Персональные данные маскируются. Возвращает JSON {entities}.",
		Permission:  appeals.PermProcess,
		Schema:      json.RawMessage(`{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":32000}},"required":["text"],"additionalProperties":false}`),
		Handler: func(ctx context.Context, args json.RawMessage) (string, error) {
			var in struct {
				Text string `json:"text"`
			}
			_ = json.Unmarshal(args, &in)
			ent, err := pl.ExtractEntities(ctx, reqctx.PrincipalFrom(ctx), in.Text)
			if err != nil {
				return "", err
			}
			b, _ := json.Marshal(map[string]any{"entities": ent})
			return string(b), nil
		},
	})
	a.Tools.MustRegister(tools.Tool{
		Name:        "search_laws",
		Description: "Ищет фрагменты региональных законов и постановлений в общем корпусе. Возвращает JSON-массив оснований с цитатами.",
		Permission:  appeals.PermProcess,
		Schema:      json.RawMessage(`{"type":"object","properties":{"query":{"type":"string","minLength":2,"maxLength":500},"top_k":{"type":"integer","minimum":1,"maximum":8}},"required":["query"],"additionalProperties":false}`),
		Handler: func(ctx context.Context, args json.RawMessage) (string, error) {
			var in struct {
				Query string `json:"query"`
				TopK  int    `json:"top_k"`
			}
			_ = json.Unmarshal(args, &in)
			refs, err := pl.SearchLaws(ctx, reqctx.PrincipalFrom(ctx), in.Query, in.TopK)
			if err != nil {
				return "", err
			}
			b, _ := json.Marshal(refs)
			return string(b), nil
		},
	})
	a.Tools.MustRegister(tools.Tool{
		Name:        "generate_response_template",
		Description: "Готовит черновик ответа гражданину по категории, сущностям и нормативным основаниям. Возвращает текст ответа со ссылками [n].",
		Permission:  appeals.PermProcess,
		Schema:      json.RawMessage(`{"type":"object","properties":{"category":{"type":"string"},"text":{"type":"string"},"entities":{"type":"object"},"law_refs":{"type":"array","items":{"type":"object"}}},"required":["category","text"],"additionalProperties":false}`),
		Handler: func(ctx context.Context, args json.RawMessage) (string, error) {
			var in struct {
				Category string           `json:"category"`
				Text     string           `json:"text"`
				Entities map[string]any   `json:"entities"`
				LawRefs  []appeals.LawRef `json:"law_refs"`
			}
			_ = json.Unmarshal(args, &in)
			draft, err := pl.GenerateDraft(ctx, reqctx.PrincipalFrom(ctx), in.Category, in.Entities, in.LawRefs, in.Text)
			if err != nil {
				return "", err
			}
			return draft, nil
		},
	})
	a.Tools.MustRegister(tools.Tool{
		Name:        "check_compliance",
		Description: "Guardrail-проверка черновика: утечка персональных данных и покрытие цитат. Возвращает JSON {pii_found, citations_ok}.",
		Permission:  appeals.PermProcess,
		Schema:      json.RawMessage(`{"type":"object","properties":{"draft":{"type":"string"},"ref_count":{"type":"integer","minimum":0}},"required":["draft","ref_count"],"additionalProperties":false}`),
		Handler: func(_ context.Context, args json.RawMessage) (string, error) {
			var in struct {
				Draft    string `json:"draft"`
				RefCount int    `json:"ref_count"`
			}
			_ = json.Unmarshal(args, &in)
			pii, ok := appeals.CheckCompliance(in.Draft, in.RefCount)
			if pii == nil {
				pii = []string{}
			}
			b, _ := json.Marshal(map[string]any{"pii_found": pii, "citations_ok": ok})
			return string(b), nil
		},
	})
	a.Tools.MustRegister(tools.Tool{
		Name:        "export_to_pdf",
		Description: "Экспортирует утверждённый ответ на обращение в PDF (с восстановлением персональных данных). Требует подтверждения пользователя.",
		Permission:  appeals.PermApprove,
		Schema:      json.RawMessage(`{"type":"object","properties":{"appeal_id":{"type":"string","pattern":"^[0-9a-fA-F-]{36}$"}},"required":["appeal_id"],"additionalProperties":false}`),
		Handler: func(ctx context.Context, args json.RawMessage) (string, error) {
			var in struct {
				AppealID string `json:"appeal_id"`
			}
			_ = json.Unmarshal(args, &in)
			id, err := uuid.Parse(in.AppealID)
			if err != nil {
				return "", fmt.Errorf("appeal_id must be a UUID")
			}
			f, err := a.Appeals.Export(ctx, reqctx.PrincipalFrom(ctx), id)
			if err != nil {
				return "", err
			}
			return fmt.Sprintf("PDF создан: file_id=%s, имя=%s. Скачивание: /api/v1/files/%s/content", f.ID, f.OriginalName, f.ID), nil
		},
	})
}

// appealTracesRoutes exposes the LLM observability drill-down for one appeal.
func (a *App) appealTracesRoutes(r chi.Router) {
	r.With(middleware.RequirePermission(appeals.PermRead)).Get("/appeals/{id}/traces", httpx.H(a.appealTraces))
}

func (a *App) appealTraces(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return err
	}
	if _, err := a.Appeals.Get(r.Context(), p, id); err != nil {
		return err
	}
	traces, err := a.Tracer.Traces(r.Context(), id.String())
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, traces)
	return nil
}
