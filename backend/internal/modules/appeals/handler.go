package appeals

import (
	"net/http"
	"strings"

	"boilerplate/internal/platform/httpx"
	"boilerplate/internal/shared/apperr"
	"boilerplate/internal/shared/pagination"
)

type Handler struct{ svc *Service }

func NewHandler(svc *Service) *Handler { return &Handler{svc: svc} }

func (h *Handler) list(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	q := r.URL.Query()
	f := Filter{Status: q.Get("status"), Query: strings.TrimSpace(q.Get("q"))}
	if f.Status != "" && !statuses[f.Status] {
		return apperr.Validation(map[string]string{"status": "invalid status"})
	}
	pg := pagination.Parse(r)
	items, total, err := h.svc.List(r.Context(), p, f, q.Get("scope") == "all", pg)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, pagination.NewResponse(items, pg, total))
	return nil
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	var req CreateRequest
	if err := httpx.Decode(r, &req); err != nil {
		return err
	}
	if errs := req.Validate(); len(errs) > 0 {
		return apperr.Validation(errs)
	}
	a, err := h.svc.Create(r.Context(), p, req)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusCreated, a)
	return nil
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return err
	}
	a, err := h.svc.Get(r.Context(), p, id)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, a)
	return nil
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return err
	}
	var req UpdateRequest
	if err := httpx.Decode(r, &req); err != nil {
		return err
	}
	if errs := req.Validate(); len(errs) > 0 {
		return apperr.Validation(errs)
	}
	a, err := h.svc.Update(r.Context(), p, id, req)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, a)
	return nil
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return err
	}
	if err := h.svc.Delete(r.Context(), p, id); err != nil {
		return err
	}
	httpx.NoContent(w)
	return nil
}

func (h *Handler) process(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return err
	}
	job, err := h.svc.Process(r.Context(), p, id)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusAccepted, job)
	return nil
}

func (h *Handler) approve(w http.ResponseWriter, r *http.Request) error {
	return h.decide(w, r, true)
}

func (h *Handler) reject(w http.ResponseWriter, r *http.Request) error {
	return h.decide(w, r, false)
}

func (h *Handler) decide(w http.ResponseWriter, r *http.Request, approve bool) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return err
	}
	var a Appeal
	if approve {
		a, err = h.svc.Approve(r.Context(), p, id)
	} else {
		a, err = h.svc.Reject(r.Context(), p, id)
	}
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, a)
	return nil
}

func (h *Handler) export(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return err
	}
	f, err := h.svc.Export(r.Context(), p, id)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, f)
	return nil
}

func (h *Handler) stats(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	st, err := h.svc.Stats(r.Context(), p, r.URL.Query().Get("scope") == "all")
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, st)
	return nil
}

func (h *Handler) eval(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	job, err := h.svc.StartEval(r.Context(), p)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusAccepted, job)
	return nil
}
