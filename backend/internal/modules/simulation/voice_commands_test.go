package simulation

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStrictVoiceGrammar(t *testing.T) {
	for _, tc := range []struct {
		text, action string
		price        int
	}{
		{"Дима, бери заказ!", "ACCEPT", 0}, {"дима пропусти", "SKIP", 0},
		{"бери", "ACCEPT", 0}, {"возьми", "ACCEPT", 0},
		{"возьми заказ", "ACCEPT", 0}, {"Дима, возьми!", "ACCEPT", 0},
		{"Дима, не возьми заказ", "UNKNOWN", 0}, {"возьми или пропусти", "UNKNOWN", 0},
		{"Дима, повысь на пятьдесят рублей", "INCREASE", 300},
		{"Дима, повыси на 50 рублей", "INCREASE", 300},
		{"Дима повысит на 50 рублей", "UNKNOWN", 0},
		{"Дима увеличь цену на 10 процентов", "INCREASE", 275},
		{"стоп", "STOP", 0}, {"Дима повтори заказ", "REPEAT", 0},
		{"бери заказ", "ACCEPT", 0}, {"пропусти", "SKIP", 0},
		{"Дима, не бери заказ", "UNKNOWN", 0}, {"Дима бери или пропусти", "UNKNOWN", 0},
		{"может Дима бери", "UNKNOWN", 0}, {"Дима повысь на минус 50 рублей", "UNKNOWN", 0},
		{"Дима повысь на 0 рублей", "UNKNOWN", 0}, {"Дима повысь на 101 процент", "UNKNOWN", 0},
		{"Дима повысь на 50 рублей пожалуйста и бери", "UNKNOWN", 0},
		{"Спасибо за просмотр", "UNKNOWN", 0}, {"Заказ рядом. 250 рублей.", "UNKNOWN", 0},
	} {
		t.Run(tc.text, func(t *testing.T) {
			got := parseVoiceDecision(tc.text, "Заказ рядом. 250 рублей.", 250)
			if got.Action != tc.action || got.Price != tc.price {
				t.Fatalf("%+v", got)
			}
		})
	}
	if got := parseVoiceDecision("Дима бери", "Дима бери", 250); got.Action != "UNKNOWN" {
		t.Fatal("executed echoed narration")
	}
}

func TestVoiceLeaseBindingIdempotencyAndRevocation(t *testing.T) {
	v := NewVoiceAPI()
	call := func(method, body string, offer bool) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/", strings.NewReader(body))
		if offer {
			v.Offers(w, r)
		} else {
			v.Commands(w, r)
		}
		return w
	}
	w := call("POST", `{"order_id":"order-7","generation":2,"revision":3,"price":250}`, true)
	var lease struct {
		Token string `json:"token"`
	}
	decodeVoiceTest(t, w.Body.Bytes(), &lease)
	if w.Code != 201 || len(lease.Token) != 64 {
		t.Fatal(w.Code, w.Body.String())
	}
	command := func(id, text string) string {
		b, _ := json.Marshal(map[string]string{"token": lease.Token, "request_id": id, "text": text})
		return string(b)
	}
	w = call("POST", command("noise", "может бери"), false)
	if !strings.Contains(w.Body.String(), "UNKNOWN") {
		t.Fatal(w.Body.String())
	}
	w = call("POST", command("one", "Дима бери"), false)
	var decision VoiceDecision
	decodeVoiceTest(t, w.Body.Bytes(), &decision)
	if w.Code != 200 || decision.Action != "ACCEPT" || decision.OrderID != "order-7" || decision.Generation != 2 || decision.Revision != 3 {
		t.Fatal(w.Code, w.Body.String())
	}
	retry := call("POST", command("one", "Дима бери"), false)
	if retry.Body.String() != w.Body.String() {
		t.Fatal("retry changed decision")
	}
	if call("POST", command("one", "Дима пропусти"), false).Code != 409 {
		t.Fatal("request ID reused")
	}
	if call("POST", command("two", "Дима пропусти"), false).Code != 409 {
		t.Fatal("second mutation accepted")
	}
	call("DELETE", `{"token":"`+lease.Token+`"}`, true)
	if call("POST", command("one", "Дима бери"), false).Code != 409 {
		t.Fatal("revoked lease accepted")
	}
}

func TestExpiredVoiceLease(t *testing.T) {
	v := NewVoiceAPI()
	v.offers["expired"] = &voiceOffer{expires: time.Now().Add(-time.Second)}
	w := httptest.NewRecorder()
	v.Commands(w, httptest.NewRequest("POST", "/", strings.NewReader(`{"token":"expired","request_id":"one","text":"Дима бери"}`)))
	if w.Code != 409 {
		t.Fatal(w.Code)
	}
}

func decodeVoiceTest(t *testing.T, data []byte, value any) {
	t.Helper()
	if err := json.Unmarshal(data, value); err != nil {
		t.Fatal(err)
	}
}
