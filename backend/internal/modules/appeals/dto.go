// Package appeals implements the MFC citizen-appeal pipeline: upload →
// PII masking → a deterministic chain of four specialised sub-agents
// (Classifier → LegalResearcher → Writer → Reviewer) → human approval → PDF.
// The sub-agents are bounded tool loops over ai.Service, orchestrated by a
// background job; the hardened agent runtime is left untouched.
package appeals

import (
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"boilerplate/internal/shared/perm"
)

const (
	PermRead       = "appeals:read"
	PermWrite      = "appeals:write"
	PermProcess    = "appeals:process"
	PermApprove    = "appeals:approve"
	PermReadAny    = "appeals:read:any"
	PermWriteAny   = "appeals:write:any"
	PermProcessAny = "appeals:process:any"
	PermApproveAny = "appeals:approve:any"

	TaskProcess = "appeal.process"
	TaskEval    = "appeal.eval"
)

var Permissions = []perm.Def{
	{Name: PermRead, Description: "View own appeals", DefaultRoles: perm.ForUser},
	{Name: PermWrite, Description: "Create, edit and delete own appeals", DefaultRoles: perm.ForUser},
	{Name: PermProcess, Description: "Run the agent pipeline on own appeals", DefaultRoles: perm.ForUser},
	{Name: PermApprove, Description: "Approve or reject own appeal drafts", DefaultRoles: perm.ForUser},
	{Name: PermReadAny, Description: "View appeals of all users and statistics"},
	{Name: PermWriteAny, Description: "Edit and delete appeals of all users"},
	{Name: PermProcessAny, Description: "Run the pipeline on appeals of all users"},
	{Name: PermApproveAny, Description: "Approve or reject appeals of all users"},
}

const (
	StatusNew        = "new"
	StatusProcessing = "processing"
	StatusReview     = "review"
	StatusApproved   = "approved"
	StatusRejected   = "rejected"
	StatusNeedsHuman = "needs_human"
	StatusFailed     = "failed"
)

var statuses = map[string]bool{
	StatusNew: true, StatusProcessing: true, StatusReview: true, StatusApproved: true,
	StatusRejected: true, StatusNeedsHuman: true, StatusFailed: true,
}

// Category is a fixed classification target. Keys are stable latin identifiers
// used in the model's JSON schema enum; titles are shown to the user.
type Category struct {
	Key   string `json:"key"`
	Title string `json:"title"`
}

var Categories = []Category{
	{"zhkh", "ЖКХ и благоустройство"},
	{"soczashchita", "Социальная защита"},
	{"zdravoohranenie", "Здравоохранение"},
	{"obrazovanie", "Образование"},
	{"transport", "Транспорт и дороги"},
	{"zemlya", "Земля и имущество"},
	{"torgovlya", "Торговля и услуги"},
	{"ekologiya", "Экология"},
	{"bezopasnost", "Безопасность"},
	{"prochee", "Прочее"},
}

var categoryKeys = func() map[string]bool {
	m := make(map[string]bool, len(Categories))
	for _, c := range Categories {
		m[c.Key] = true
	}
	return m
}()

func CategoryTitle(key string) string {
	for _, c := range Categories {
		if c.Key == key {
			return c.Title
		}
	}
	return key
}

// LawRef is a retrieved legal fragment used as the basis of the answer.
type LawRef struct {
	DocumentID   uuid.UUID `json:"document_id"`
	DocumentName string    `json:"document_name"`
	ChunkID      uuid.UUID `json:"chunk_id"`
	Snippet      string    `json:"snippet"`
	Score        float64   `json:"score"`
	Content      string    `json:"content"`
}

// Stage is one sub-agent's outcome in the pipeline trace.
type Stage struct {
	Name         string  `json:"name"`
	Status       string  `json:"status"` // ok | skipped | failed
	Summary      string  `json:"summary"`
	DurationMS   int64   `json:"duration_ms"`
	InputTokens  int     `json:"input_tokens"`
	OutputTokens int     `json:"output_tokens"`
	CostUSD      float64 `json:"cost_usd"`
}

// Appeal is the domain entity. RawText and PIIMap never leave the server:
// clients see MaskedText and placeholder entities only (152-FZ).
type Appeal struct {
	ID           uuid.UUID         `json:"id"`
	OwnerID      uuid.UUID         `json:"owner_id"`
	Status       string            `json:"status"`
	SourceFileID *uuid.UUID        `json:"source_file_id,omitempty"`
	RawText      string            `json:"-"`
	MaskedText   string            `json:"masked_text"`
	PIIMap       map[string]string `json:"-"`
	Category     string            `json:"category"`
	Confidence   float64           `json:"confidence"`
	Entities     map[string]any    `json:"entities"`
	LawRefs      []LawRef          `json:"law_refs"`
	Draft        string            `json:"draft"`
	ApprovedText string            `json:"approved_text"`
	ExportFileID *uuid.UUID        `json:"export_file_id,omitempty"`
	Pipeline     []Stage           `json:"pipeline"`
	CostUSD      float64           `json:"cost_usd"`
	InputTokens  int64             `json:"input_tokens"`
	OutputTokens int64             `json:"output_tokens"`
	ProcessingMs int64             `json:"processing_ms"`
	JobID        *uuid.UUID        `json:"job_id,omitempty"`
	Error        string            `json:"error,omitempty"`
	CreatedAt    time.Time         `json:"created_at"`
	UpdatedAt    time.Time         `json:"updated_at"`
}

// CreateRequest accepts either inline text or an uploaded file id.
type CreateRequest struct {
	Text   string     `json:"text"`
	FileID *uuid.UUID `json:"file_id"`
}

func (r *CreateRequest) Validate() map[string]string {
	r.Text = strings.TrimSpace(r.Text)
	if r.FileID == nil && r.Text == "" {
		return map[string]string{"text": "provide text or file_id"}
	}
	if utf8.RuneCountInString(r.Text) > 32000 {
		return map[string]string{"text": "must be at most 32000 characters"}
	}
	return nil
}

// UpdateRequest edits the draft before approval.
type UpdateRequest struct {
	Draft *string `json:"draft"`
}

func (r *UpdateRequest) Validate() map[string]string {
	if r.Draft == nil {
		return map[string]string{"body": "provide draft"}
	}
	if utf8.RuneCountInString(*r.Draft) > 32000 {
		return map[string]string{"draft": "must be at most 32000 characters"}
	}
	return nil
}

type Filter struct {
	OwnerID *uuid.UUID
	Status  string
	Query   string
}

// Stats is the supervisor dashboard payload.
type Stats struct {
	Total           int64   `json:"total"`
	New             int64   `json:"new"`
	Processing      int64   `json:"processing"`
	Review          int64   `json:"review"`
	Approved        int64   `json:"approved"`
	Rejected        int64   `json:"rejected"`
	NeedsHuman      int64   `json:"needs_human"`
	Failed          int64   `json:"failed"`
	AvgProcessingMs float64 `json:"avg_processing_ms"`
	AvgCostUSD      float64 `json:"avg_cost_usd"`
	InputTokens     int64   `json:"input_tokens"`
	OutputTokens    int64   `json:"output_tokens"`
	CacheHitRate    float64 `json:"cache_hit_rate"`
}
