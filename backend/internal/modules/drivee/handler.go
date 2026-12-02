package drivee

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"boilerplate/internal/modules/ai"
	"boilerplate/internal/platform/httpx"
	"boilerplate/internal/platform/middleware"
	"boilerplate/internal/shared/apperr"
)

type Handler struct {
	pool   *pgxpool.Pool
	ai     *ai.Service
	speech speechAPI
	guest  *guestReplays
}

func NewHandler(pool *pgxpool.Pool, aiSvc *ai.Service) *Handler {
	return &Handler{pool: pool, ai: aiSvc, speech: speechFromEnv()}
}

func (h *Handler) Routes(r chi.Router, uploads, speechLimit func(http.Handler) http.Handler) {
	r.Route("/drivee/shifts", func(r chi.Router) {
		r.With(uploads).Post("/", httpx.H(h.create))
		r.Route("/{id}", func(r chi.Router) {
			h.replayRoutes(r)
			r.With(middleware.RequirePermission(ai.PermUse), speechLimit).Post("/voice", httpx.H(h.voice))
			r.With(middleware.RequirePermission(ai.PermUse), speechLimit).Get("/utterances/{utterance}/audio", httpx.H(h.audio))
		})
	})
}

func (h *Handler) replayRoutes(r chi.Router) {
	r.Get("/", httpx.H(h.view))
	r.Post("/start", httpx.H(h.start))
	r.Patch("/settings", httpx.H(h.settings))
	r.Post("/next", httpx.H(h.next))
	r.Post("/commands", httpx.H(h.command))
	r.Post("/utterances/{utterance}/played", httpx.H(h.played))
	r.Post("/decisions", httpx.H(h.manual))
	r.Post("/finish", httpx.H(h.finish))
	r.Get("/log.csv", httpx.H(h.export))
}

func importUpload(r *http.Request, historical bool) (Dataset, error) {
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		var maxSize *http.MaxBytesError
		if errors.As(err, &maxSize) {
			return Dataset{}, apperr.New(http.StatusRequestEntityTooLarge, "body_too_large", "upload exceeds size limit")
		}
		return Dataset{}, apperr.BadRequest("expected CSV files as multipart/form-data")
	}
	defer r.MultipartForm.RemoveAll()
	names := []string{"orders", "feed_snapshots", "smart_notifications"}
	var shift string
	if historical {
		names = append(names, "bids")
		shift = r.FormValue("shift_id")
	} else if len(r.MultipartForm.File) != len(names) || len(r.MultipartForm.Value) != 0 {
		return Dataset{}, apperr.BadRequest("select orders.csv, feed_snapshots.csv and smart_notifications.csv of one shift")
	}
	files := map[string]io.Reader{}
	for _, name := range names {
		headers := r.MultipartForm.File[name]
		if len(headers) == 0 {
			headers = r.MultipartForm.File[name+".csv"]
		}
		if len(headers) == 0 {
			continue
		}
		if len(headers) != 1 {
			return Dataset{}, apperr.BadRequest("expected one file for " + name)
		}
		f, e := headers[0].Open()
		if e != nil {
			return Dataset{}, e
		}
		defer f.Close()
		files[name] = f
	}
	dataset, err := Import(files, shift)
	if err != nil {
		return Dataset{}, apperr.BadRequest(err.Error())
	}
	return dataset, nil
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) error {
	p, err := httpx.Principal(r)
	if err != nil {
		return err
	}
	dataset, err := importUpload(r, true)
	if err != nil {
		return err
	}
	data, err := json.Marshal(dataset)
	if err != nil {
		return err
	}
	s := newState(time.Time{})
	state, err := json.Marshal(s)
	if err != nil {
		return err
	}
	var id uuid.UUID
	err = h.pool.QueryRow(r.Context(), "INSERT INTO drivee_shifts(owner_id,dataset,state) VALUES ($1,$2,$3) RETURNING id", p.UserID, data, state).Scan(&id)
	if err != nil {
		return err
	}
	httpx.JSON(w, 201, map[string]any{"id": id, "shift_id": dataset.Shift})
	return nil
}

// Mutations lock only this driver's replay. Commit before returning a reply or
// calling a speech provider so retries and competing API replicas agree.
type operation func(*Dataset, *State, time.Time) (any, error)

func (h *Handler) access(r *http.Request, write bool, op operation) (any, error) {
	if h.guest != nil {
		return h.guest.access(r, write, op)
	}
	p, err := httpx.Principal(r)
	if err != nil {
		return nil, err
	}
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(context.Background())
	query := "SELECT dataset,state FROM drivee_shifts WHERE id=$1 AND owner_id=$2"
	if write {
		query += " FOR UPDATE"
	}
	var data, state []byte
	err = tx.QueryRow(ctx, query, id, p.UserID).Scan(&data, &state)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.NotFound("shift")
	}
	if err != nil {
		return nil, err
	}
	var d Dataset
	var s State
	if err = json.Unmarshal(data, &d); err != nil {
		return nil, err
	}
	if err = json.Unmarshal(state, &s); err != nil {
		return nil, err
	}
	result, err := op(&d, &s, time.Now().UTC())
	if err != nil {
		return nil, err
	}
	if write {
		state, err = json.Marshal(s)
		if err != nil {
			return nil, err
		}
		if _, err = tx.Exec(ctx, "UPDATE drivee_shifts SET state=$2 WHERE id=$1", id, state); err != nil {
			return nil, err
		}
	}
	return result, tx.Commit(ctx)
}

func (h *Handler) send(w http.ResponseWriter, r *http.Request, write bool, op operation) error {
	result, err := h.access(r, write, op)
	if err != nil {
		return err
	}
	httpx.JSON(w, 200, result)
	return nil
}

func (h *Handler) view(w http.ResponseWriter, r *http.Request) error {
	return h.send(w, r, false, func(d *Dataset, s *State, now time.Time) (any, error) {
		return s.view(d, now), nil
	})
}

func (h *Handler) settings(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		Smart  *bool `json:"smart_feed_enabled"`
		Voice  *bool `json:"voice_enabled"`
		Price  *int  `json:"min_price"`
		Pickup *int  `json:"max_pickup_m"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		return err
	}
	return h.send(w, r, true, func(d *Dataset, s *State, now time.Time) (any, error) {
		if s.Finished != nil {
			return nil, apperr.Conflict("shift_finished", "shift finished")
		}
		if req.Price != nil {
			if *req.Price < 0 {
				return nil, apperr.BadRequest("negative minimum price")
			}
			s.Settings.MinPrice = *req.Price
		}
		if req.Pickup != nil {
			if *req.Pickup < 0 {
				return nil, apperr.BadRequest("negative pickup distance")
			}
			s.Settings.MaxPickup = *req.Pickup
		}
		if req.Voice != nil {
			s.Settings.Voice = *req.Voice
		}
		if req.Smart != nil {
			s.Settings.Smart = *req.Smart
		}
		return s.Settings, nil
	})
}

func (h *Handler) next(w http.ResponseWriter, r *http.Request) error {
	return h.send(w, r, true, func(d *Dataset, s *State, now time.Time) (any, error) {
		return s.recommendation(d, s.view(d, now), now), nil
	})
}

func (h *Handler) start(w http.ResponseWriter, r *http.Request) error {
	return h.send(w, r, true, func(d *Dataset, s *State, now time.Time) (any, error) {
		if s.Finished != nil {
			return nil, apperr.Conflict("shift_finished", "shift finished")
		}
		if s.Started.IsZero() {
			s.Started = now
		}
		return s.view(d, now), nil
	})
}

func (h *Handler) finish(w http.ResponseWriter, r *http.Request) error {
	return h.send(w, r, true, func(d *Dataset, s *State, now time.Time) (any, error) {
		if s.Finished == nil {
			s.Finished = &now
		}
		return s.view(d, now), nil
	})
}

func (h *Handler) manual(w http.ResponseWriter, r *http.Request) error {
	var in Decision
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	return h.send(w, r, true, func(d *Dataset, s *State, now time.Time) (any, error) {
		if s.Finished != nil {
			return nil, apperr.Conflict("shift_finished", "shift finished")
		}
		card, ok := s.view(d, now).find(in.OrderID)
		if !ok {
			return nil, apperr.Conflict("order_expired", "order is unavailable")
		}
		switch in.Action {
		case "accept":
			in.Action = "bid"
			in.Bid = card.Price
		case "bid":
			if in.Bid <= 0 || in.Bid > 10000000 {
				return nil, apperr.BadRequest("invalid bid")
			}
		case "skip":
			in.Bid = 0
		default:
			return nil, apperr.BadRequest("expected accept, bid or skip")
		}
		if previous, ok := s.Decisions[in.OrderID]; ok && previous != in {
			return nil, apperr.Conflict("already_handled", "order already handled")
		}
		s.Decisions[in.OrderID] = in
		return in, nil
	})
}

func (h *Handler) command(w http.ResponseWriter, r *http.Request) error {
	var cmd Command
	if err := httpx.Decode(r, &cmd); err != nil {
		return err
	}
	return h.runCommand(w, r, cmd, nil)
}

func (h *Handler) voice(w http.ResponseWriter, r *http.Request) error {
	file, header, err := r.FormFile("audio")
	if err != nil {
		return apperr.BadRequest("expected multipart audio field")
	}
	defer file.Close()
	defer r.MultipartForm.RemoveAll()
	ended, err := time.Parse(time.RFC3339Nano, r.FormValue("ended_at"))
	if err != nil {
		return apperr.BadRequest("invalid ended_at")
	}
	cmd := Command{ID: r.FormValue("command_id"), Ended: ended}
	return h.runCommand(w, r, cmd, func() (string, error) {
		return h.speech.transcribe(r.Context(), file, header.Filename)
	})
}

func (h *Handler) runCommand(w http.ResponseWriter, r *http.Request, cmd Command, transcribe func() (string, error)) error {
	if _, err := uuid.Parse(cmd.ID); err != nil || cmd.Ended.IsZero() {
		return apperr.BadRequest("expected UUID command_id and ended_at")
	}
	cached, err := h.access(r, false, func(d *Dataset, s *State, now time.Time) (any, error) {
		if reply := s.Speech["reply-"+cmd.ID]; reply != nil {
			return reply, nil
		}
		if s.Started.IsZero() || s.Finished != nil || !s.Settings.Voice {
			return nil, apperr.Conflict("voice_inactive", "voice is inactive")
		}
		if cmd.Ended.Before(s.Started) || cmd.Ended.After(now.Add(time.Second)) {
			return nil, apperr.BadRequest("invalid ended_at")
		}
		return nil, nil
	})
	if err != nil {
		return err
	}
	if cached != nil {
		httpx.JSON(w, 200, cached)
		return nil
	}
	if transcribe != nil {
		cmd.Text, err = transcribe()
		if err != nil {
			return err
		}
	}
	cmd.Text = strings.TrimSpace(cmd.Text)
	if cmd.Text == "" || len(cmd.Text) > 4000 {
		return apperr.BadRequest("expected nonempty transcript up to 4000 bytes")
	}
	var classifier *ai.Service
	if h.guest == nil {
		principal, err := httpx.Principal(r)
		if err != nil {
			return err
		}
		if principal.Can(ai.PermUse) {
			classifier = h.ai
		}
	}
	in := interpret(r.Context(), classifier, cmd.Text)
	return h.send(w, r, true, func(d *Dataset, s *State, now time.Time) (any, error) {
		return s.apply(d, cmd, in, now)
	})
}

func (h *Handler) audio(w http.ResponseWriter, r *http.Request) error {
	check := func(d *Dataset, s *State, now time.Time) (any, error) {
		u := s.Speech[chi.URLParam(r, "utterance")]
		if u == nil {
			return nil, apperr.NotFound("utterance")
		}
		if !s.Settings.Voice || s.Finished != nil {
			return nil, apperr.Conflict("voice_inactive", "voice is inactive")
		}
		if u.Action == "recommend" {
			c, ok := s.view(d, now).find(u.OrderID)
			_, handled := s.Decisions[u.OrderID]
			if !ok || !c.Fits || handled {
				return nil, apperr.Conflict("order_unavailable", "recommendation expired")
			}
		}
		return u, nil
	}
	result, err := h.access(r, false, check)
	if err != nil {
		return err
	}
	utterance := result.(*Utterance)
	body, err := h.speech.synthesize(r.Context(), utterance.Text)
	if err != nil {
		return err
	}
	defer body.Close()
	stream := bufio.NewReader(body)
	if _, err := stream.Peek(1); err != nil {
		return apperr.Unavailable("empty_audio", "speech provider returned no audio")
	}
	// A smart notification may expire while the provider generates its first bytes.
	if utterance.Action == "recommend" {
		if _, err := h.access(r, false, check); err != nil {
			return err
		}
	}
	w.Header().Set("Content-Type", "audio/mpeg")
	w.Header().Set("Cache-Control", "no-store")
	// After audio headers are sent, a stream failure must not append a JSON error.
	w.WriteHeader(http.StatusOK)
	if _, err = io.Copy(w, stream); err != nil {
		panic(http.ErrAbortHandler)
	}
	return nil
}

func (h *Handler) played(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Started time.Time `json:"started_at"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	return h.send(w, r, true, func(d *Dataset, s *State, now time.Time) (any, error) {
		u := s.Speech[chi.URLParam(r, "utterance")]
		if u == nil {
			return nil, apperr.NotFound("utterance")
		}
		if u.Played != nil {
			return u, nil
		}
		if in.Started.Before(u.Issued.Add(-time.Second)) || in.Started.Before(s.Started) || in.Started.After(now.Add(time.Second)) || (s.Finished != nil && in.Started.After(*s.Finished)) {
			return nil, apperr.BadRequest("invalid started_at")
		}
		u.Played = &in.Started
		s.record(d, "assistant", *u, in.Started)
		return u, nil
	})
}

func (h *Handler) export(w http.ResponseWriter, r *http.Request) error {
	result, err := h.access(r, false, func(d *Dataset, s *State, now time.Time) (any, error) {
		return s, nil
	})
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="log.csv"`)
	return result.(*State).export(w)
}
