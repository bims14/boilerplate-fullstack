package simulation

import (
	"boilerplate/internal/modules/drivee"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSandboxCommandEndpoint(t *testing.T) {
	r := httptest.NewRequest("POST", "/api/v1/simulation/commands", strings.NewReader(`{"text":"Только от трёхсот рублей и не дальше трёх км"}`))
	w := httptest.NewRecorder()
	Command(w, r)
	var intent drivee.CommandIntent
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &intent) != nil || intent.Kind != "filter" || intent.Price != 300 || intent.Pickup != 3000 {
		t.Fatalf("%d: %s", w.Code, w.Body.String())
	}
	for _, body := range []string{`{`, `{"text":""}`, `{"text":"` + strings.Repeat("x", 4001) + `"}`} {
		w := httptest.NewRecorder()
		Command(w, httptest.NewRequest("POST", "/", strings.NewReader(body)))
		if w.Code != 400 {
			t.Errorf("invalid command returned %d", w.Code)
		}
	}
}
