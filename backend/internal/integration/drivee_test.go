//go:build integration

package integration

import (
	"bytes"
	"embed"
	"encoding/csv"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

//go:embed testdata/drivee/*.csv
var driveeSample embed.FS

func TestDriveeFinalShift(t *testing.T) {
	srv := startApp(t)
	alice := newClient(t, srv.URL)
	alice.register(uniq("driver") + "@test.dev")
	bob := newClient(t, srv.URL)
	bob.register(uniq("other-driver") + "@test.dev")

	var upload bytes.Buffer
	form := multipart.NewWriter(&upload)
	for _, name := range []string{"orders", "feed_snapshots", "smart_notifications"} {
		data, err := driveeSample.ReadFile("testdata/drivee/" + name + ".csv")
		if err != nil {
			t.Fatal(err)
		}
		part, err := form.CreateFormFile(name, name + ".csv")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = part.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", srv.URL + "/api/v1/drivee/shifts", &upload)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	req.Header.Set("Authorization", "Bearer " + alice.token)
	res, err := alice.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var created struct {
		ID string
	}
	if res.StatusCode != 201 || json.NewDecoder(res.Body).Decode(&created) != nil || created.ID == "" {
		t.Fatalf("create shift: %s", res.Status)
	}

	path := "/drivee/shifts/" + created.ID
	bob.must("GET", path, nil, 404)
	alice.must("PATCH", path + "/settings", map[string]bool{"voice_enabled": true}, 200)
	alice.must("POST", path + "/start", nil, 200)
	recommendation := alice.must("POST", path + "/next", nil, 200)
	alice.must("POST", path + "/utterances/" + recommendation["id"].(string) + "/played", map[string]any{"started_at": time.Now()}, 200)
	cmd := map[string]any{"command_id": uuid.NewString(), "text": "ставь 400", "ended_at": time.Now()}
	reply := alice.must("POST", path + "/commands", cmd, 200)
	alice.must("POST", path + "/commands", cmd, 200)
	if reply["bid"] != float64(400) {
		t.Fatal(reply)
	}
	ack := map[string]any{"started_at": time.Now()}
	alice.must("POST", path + "/utterances/" + reply["id"].(string) + "/played", ack, 200)
	alice.must("POST", path + "/utterances/" + reply["id"].(string) + "/played", ack, 200)
	alice.must("POST", path + "/finish", nil, 200)
	exported := alice.must("GET", path + "/log.csv", nil, 200)
	rows, err := csv.NewReader(strings.NewReader(exported["_raw"].(string))).ReadAll()
	if err != nil || len(rows) != 4 || rows[2][3] != "command" || rows[3][4] != "400" {
		t.Fatal(rows, err)
	}
}
