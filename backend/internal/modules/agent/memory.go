package agent

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"boilerplate/internal/modules/audit"
	"boilerplate/internal/shared/apperr"
	"boilerplate/internal/shared/pagination"
	"boilerplate/internal/shared/reqctx"
)

// MemoryManager owns long-term memory: durable facts and preferences of one
// user. Working memory (the current task, intermediate results, loop state)
// is the execution Checkpoint and dies with the execution.
//
// Nothing is saved automatically: the model saves a memory only by calling
// memory_save, and the user can review and delete every entry.
type MemoryManager struct {
	repo  Repository
	cfg   MemoryConfig
	audit audit.Recorder
}

func NewMemoryManager(repo Repository, cfg MemoryConfig, rec audit.Recorder) *MemoryManager {
	return &MemoryManager{repo: repo, cfg: cfg, audit: rec}
}

func (m *MemoryManager) Enabled() bool { return m.cfg.Enabled }

const (
	minMemoryChars = 3
	maxMemoryChars = 500
)

// secretRe catches content that looks like credentials. Memory is replayed
// into every future prompt, so secrets must never land there.
var secretRe = regexp.MustCompile(`(?i)(password|passwd|пароль|api[_ -]?key|secret|token|bearer)\s*[:=]|` +
	`\b(sk|pk|ghp|xox[bap])[-_][A-Za-z0-9]{16,}|\b[A-Fa-f0-9]{32,}\b|\b\d{13,19}\b`)

func validateMemory(kind, content string) error {
	n := utf8.RuneCountInString(content)
	if n < minMemoryChars || n > maxMemoryChars {
		return apperr.Validation(map[string]string{"content": fmt.Sprintf("must be %d-%d characters", minMemoryChars, maxMemoryChars)})
	}
	if !memoryKinds[kind] {
		return apperr.Validation(map[string]string{"kind": "must be fact, preference or context"})
	}
	if secretRe.MatchString(content) {
		return apperr.Validation(map[string]string{"content": "looks like a secret (password, key, token or card number); secrets are never stored in memory"})
	}
	return nil
}

func (m *MemoryManager) expiry(ttlDays int) *time.Time {
	if ttlDays <= 0 {
		ttlDays = m.cfg.DefaultTTLDays
	}
	if ttlDays <= 0 {
		return nil
	}
	t := time.Now().UTC().Add(time.Duration(ttlDays) * 24 * time.Hour)
	return &t
}

// Save stores a memory or refreshes an identical one. created=false means
// an existing entry was updated.
func (m *MemoryManager) Save(ctx context.Context, p *reqctx.Principal, source *uuid.UUID, kind, content string, ttlDays int) (Memory, bool, error) {
	if !m.cfg.Enabled {
		return Memory{}, false, apperr.Unavailable("agent_memory_disabled", "long-term memory is disabled in the agent configuration")
	}
	content = strings.TrimSpace(content)
	if kind == "" {
		kind = "fact"
	}
	if err := validateMemory(kind, content); err != nil {
		return Memory{}, false, err
	}
	if existing, ok, err := m.repo.FindMemoryByContent(ctx, p.UserID, content); err != nil {
		return Memory{}, false, err
	} else if ok {
		existing.Kind, existing.ExpiresAt = kind, m.expiry(ttlDays)
		out, err := m.repo.UpdateMemory(ctx, existing)
		return out, false, err
	}
	n, err := m.repo.CountMemories(ctx, p.UserID)
	if err != nil {
		return Memory{}, false, err
	}
	if n >= int64(m.cfg.MaxItems) {
		return Memory{}, false, apperr.Conflict("agent_memory_full", fmt.Sprintf(
			"memory is full (%d entries): update an existing entry with memory_update or remove one with memory_forget", m.cfg.MaxItems))
	}
	mem, err := m.repo.CreateMemory(ctx, Memory{UserID: p.UserID, Kind: kind, Content: content, SourceExecutionID: source, ExpiresAt: m.expiry(ttlDays)})
	if err != nil {
		return Memory{}, false, err
	}
	m.audit.Record(ctx, audit.Event{Action: "agent.memory.create", ResourceType: "agent_memory", ResourceID: mem.ID.String(),
		Metadata: map[string]any{"kind": kind, "chars": utf8.RuneCountInString(content)}})
	return mem, true, nil
}

func (m *MemoryManager) load(ctx context.Context, p *reqctx.Principal, id uuid.UUID) (Memory, error) {
	mem, err := m.repo.GetMemory(ctx, id)
	if err != nil {
		return Memory{}, err
	}
	if mem.UserID != p.UserID {
		return Memory{}, apperr.NotFound("memory")
	}
	return mem, nil
}

// Update rewrites a memory (the model merges or corrects facts this way).
func (m *MemoryManager) Update(ctx context.Context, p *reqctx.Principal, id uuid.UUID, kind, content string) (Memory, error) {
	mem, err := m.load(ctx, p, id)
	if err != nil {
		return Memory{}, err
	}
	if kind != "" {
		mem.Kind = kind
	}
	mem.Content = strings.TrimSpace(content)
	if err := validateMemory(mem.Kind, mem.Content); err != nil {
		return Memory{}, err
	}
	out, err := m.repo.UpdateMemory(ctx, mem)
	if err != nil {
		return Memory{}, err
	}
	m.audit.Record(ctx, audit.Event{Action: "agent.memory.update", ResourceType: "agent_memory", ResourceID: id.String(),
		Metadata: map[string]any{"kind": out.Kind, "chars": utf8.RuneCountInString(out.Content)}})
	return out, nil
}

// Delete removes a memory of the caller; foreign ids look like 404.
func (m *MemoryManager) Delete(ctx context.Context, p *reqctx.Principal, id uuid.UUID) (Memory, error) {
	mem, err := m.load(ctx, p, id)
	if err != nil {
		return Memory{}, err
	}
	if err := m.repo.DeleteMemory(ctx, id); err != nil {
		return Memory{}, err
	}
	m.audit.Record(ctx, audit.Event{Action: "agent.memory.delete", ResourceType: "agent_memory", ResourceID: id.String(),
		Metadata: map[string]any{"kind": mem.Kind}})
	return mem, nil
}

func (m *MemoryManager) List(ctx context.Context, p *reqctx.Principal, q string, pg pagination.Params) ([]Memory, int64, error) {
	return m.repo.ListMemories(ctx, p.UserID, strings.TrimSpace(q), pg)
}

// Relevant returns up to k memories that share words with the query, best
// first; with no matching words, the most recent ones.
func (m *MemoryManager) Relevant(ctx context.Context, userID uuid.UUID, query string, k int) ([]Memory, error) {
	if !m.cfg.Enabled || k <= 0 {
		return nil, nil
	}
	out, err := m.repo.SearchMemories(ctx, userID, tsQuery(query), k)
	if err != nil {
		return nil, err
	}
	if len(out) == 0 {
		// Nothing matched by words: preferences still apply to any task.
		return m.repo.SearchMemories(ctx, userID, "", k)
	}
	return out, nil
}

// Cleanup removes expired memories (periodic).
func (m *MemoryManager) Cleanup(ctx context.Context) (int64, error) {
	return m.repo.DeleteExpiredMemories(ctx)
}

// tsQuery builds an OR prefix query from the words of text. Only letters and
// digits survive, so the result is always valid to_tsquery syntax.
func tsQuery(text string) string {
	seen := map[string]bool{}
	var words []string
	for _, w := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if utf8.RuneCountInString(w) < 3 || seen[w] {
			continue
		}
		seen[w] = true
		if r := []rune(w); len(r) > 8 {
			w = string(r[:8]) // crude stemming via prefix match
		}
		words = append(words, w+":*")
		if len(words) == 12 {
			break
		}
	}
	return strings.Join(words, " | ")
}
