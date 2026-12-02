package drivee

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"boilerplate/internal/platform/httpx"
	"boilerplate/internal/platform/middleware"
	"boilerplate/internal/shared/apperr"
)

const (
	guestPath        = "/drivee/replay/shifts"
	guestCookie      = "drivee_replay"
	guestLifetime    = 2 * time.Hour
	guestMaxSessions = 24
	guestDatasetSize = 48 << 20 // total encoded datasets
	guestStateSize   = 1 << 20  // per session
)

type guestReplay struct {
	mu      sync.Mutex
	token   string
	expires time.Time
	dataset Dataset
	size    int
	state   []byte
}

type guestReplays struct {
	mu       sync.Mutex
	sessions map[uuid.UUID]*guestReplay
	used     int
	imports  chan struct{}
}

// GuestRoutes runs the case demo with temporary, browser-scoped sessions.
// It uses the same replay logic as the persistent API.
func GuestRoutes(r chi.Router) {
	h := &Handler{guest: &guestReplays{
		sessions: make(map[uuid.UUID]*guestReplay),
		imports:  make(chan struct{}, 2),
	}}
	r.Route(guestPath, func(r chi.Router) {
		r.Use(middleware.BodyLimit(16<<10, 11<<20))
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Cache-Control", "no-store")
				next.ServeHTTP(w, r)
			})
		})
		r.Post("/", httpx.H(h.guestCreate))
		r.Route("/{id}", func(r chi.Router) {
			h.replayRoutes(r)
		})
	})
}

func (h *Handler) guestCreate(w http.ResponseWriter, r *http.Request) error {
	store := h.guest
	select {
	case store.imports <- struct{}{}:
		defer func() { <-store.imports }()
	default:
		return apperr.TooMany("shift imports are busy", 2)
	}
	dataset, err := importUpload(r, false)
	if err != nil {
		return err
	}
	data, err := json.Marshal(dataset)
	if err != nil {
		return err
	}
	state, err := json.Marshal(newState(time.Time{}))
	if err != nil {
		return err
	}
	now := time.Now()
	id := uuid.New()
	session := &guestReplay{
		token: uuid.NewString(), expires: now.Add(guestLifetime),
		dataset: dataset, size: len(data), state: state,
	}
	if err := store.add(id, session, now); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name: guestCookie, Value: session.token, Path: "/api/v1" + guestPath + "/" + id.String(),
		Expires: session.expires, MaxAge: int(guestLifetime / time.Second),
		HttpOnly: true, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https",
		SameSite: http.SameSiteStrictMode,
	})
	httpx.JSON(w, http.StatusCreated, map[string]any{"id": id, "shift_id": dataset.Shift})
	return nil
}

func (s *guestReplays) add(id uuid.UUID, session *guestReplay, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, previous := range s.sessions {
		if !now.Before(previous.expires) {
			s.used -= previous.size
			delete(s.sessions, id)
		}
	}
	size := session.size
	if size > guestDatasetSize {
		return apperr.New(http.StatusRequestEntityTooLarge, "replay_too_large", "parsed shift exceeds size limit")
	}
	if len(s.sessions) >= guestMaxSessions || s.used+size > guestDatasetSize {
		return apperr.Unavailable("replay_capacity", "all replay slots are busy")
	}
	s.sessions[id] = session
	s.used += size
	return nil
}

func (s *guestReplays) access(r *http.Request, write bool, op operation) (any, error) {
	id, err := httpx.UUIDParam(r, "id")
	if err != nil {
		return nil, err
	}
	cookie, err := r.Cookie(guestCookie)
	if err != nil {
		return nil, apperr.NotFound("shift")
	}
	s.mu.Lock()
	session := s.sessions[id]
	s.mu.Unlock()
	if session == nil || cookie.Value != session.token {
		return nil, apperr.NotFound("shift")
	}
	session.mu.Lock()
	defer session.mu.Unlock()
	now := time.Now().UTC()
	if !now.Before(session.expires) {
		return nil, apperr.NotFound("shift")
	}
	var state State
	if err := json.Unmarshal(session.state, &state); err != nil {
		return nil, err
	}
	result, err := op(&session.dataset, &state, now)
	if err != nil {
		return nil, err
	}
	if write {
		data, err := json.Marshal(state)
		if err != nil {
			return nil, err
		}
		if len(data) > guestStateSize {
			return nil, apperr.Conflict("replay_log_full", "shift log is full")
		}
		session.state = data
	}
	return result, nil
}
