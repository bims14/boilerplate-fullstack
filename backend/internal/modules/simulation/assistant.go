package simulation

import (
	"encoding/json"
	"net/http"
	"strings"

	"boilerplate/internal/modules/drivee"
)

// Command parses text only: all driver binding and decisions stay in the
// sandbox reducer, with the same availability checks as manual actions.
func Command(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Text string `json:"text"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	if err := decoder.Decode(&req); err != nil || len(req.Text) > 4000 || strings.TrimSpace(req.Text) == "" {
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(map[string]string{"error": "Введите команду длиной до 4000 байт"})
		return
	}
	json.NewEncoder(w).Encode(drivee.ParseCommand(req.Text))
}
