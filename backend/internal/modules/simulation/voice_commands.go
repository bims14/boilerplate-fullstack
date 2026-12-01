package simulation

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"boilerplate/internal/modules/drivee"
)

type VoiceDecision struct {
	Action     string `json:"action"`
	Price      int    `json:"price,omitempty"`
	OrderID    string `json:"order_id"`
	Generation int    `json:"generation"`
	Revision   int    `json:"revision"`
	CommandID  string `json:"command_id"`
}
type voiceOffer struct {
	OrderID    string `json:"order_id"`
	Generation int    `json:"generation"`
	Revision   int    `json:"revision"`
	Price      int    `json:"price"`
	Narration  string `json:"narration"`
	expires    time.Time
	consumed   bool
	results    map[string]voiceResult
}
type voiceResult struct {
	text     string
	decision VoiceDecision
}

// VoiceAPI owns short-lived, single-decision leases for the browser simulation.
// The simulation reducer also rechecks the actual order on application. These
// leases are not a substitute for Drivee's persistent order/ownership service.
type VoiceAPI struct {
	mu     sync.Mutex
	offers map[string]*voiceOffer
}

func NewVoiceAPI() *VoiceAPI { return &VoiceAPI{offers: map[string]*voiceOffer{}} }
func voiceJSON(w http.ResponseWriter, code int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(value)
}
func voiceError(w http.ResponseWriter, code int, message string) {
	voiceJSON(w, code, map[string]string{"error": message})
}
func (v *VoiceAPI) Offers(w http.ResponseWriter, r *http.Request) {
	v.mu.Lock()
	defer v.mu.Unlock()
	for token, offer := range v.offers {
		if time.Now().After(offer.expires) {
			delete(v.offers, token)
		}
	}
	if r.Method == http.MethodDelete {
		var req struct {
			Token string `json:"token"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req) != nil {
			voiceError(w, 400, "Неверный токен")
			return
		}
		delete(v.offers, req.Token)
		voiceJSON(w, 200, map[string]bool{"revoked": true})
		return
	}
	var offer voiceOffer
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&offer) != nil || len(offer.OrderID) == 0 || len(offer.OrderID) > 100 || offer.Generation < 0 || offer.Revision < 0 || offer.Price <= 0 || offer.Price > 10000000 || len(offer.Narration) > 4000 {
		voiceError(w, 400, "Некорректная привязка заказа")
		return
	}
	if len(v.offers) >= 1024 {
		voiceError(w, 429, "Слишком много голосовых сессий")
		return
	}
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		voiceError(w, 503, "Не удалось создать сессию")
		return
	}
	token := hex.EncodeToString(secret[:])
	offer.expires, offer.results = time.Now().Add(45*time.Second), map[string]voiceResult{}
	v.offers[token] = &offer
	voiceJSON(w, 201, map[string]string{"token": token})
}

var voiceIncrease = regexp.MustCompile(`^(?:повысь|подними|увеличь)(?: цену)? на (.+?)(?: (рублей|рубля|рубль|процентов|процента|процент))?$`)

func voiceNormalize(text string) string {
	return strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		switch r {
		case '.', ',', '!', '?', ':', ';':
			return ' '
		case 'ё':
			return 'е'
		}
		return r
	}, strings.ToLower(text))), " ")
}
func parseVoiceDecision(text, narration string, price int) VoiceDecision {
	t := voiceNormalize(text)
	unknown := VoiceDecision{Action: "UNKNOWN"}
	if t == "" || strings.Contains(voiceNormalize(narration), t) {
		return unknown
	}
	addressed := strings.HasPrefix(t, "дима ")
	if addressed {
		t = strings.TrimPrefix(t, "дима ")
	}
	if t == "повыси" || strings.HasPrefix(t, "повыси ") {
		t = "повысь" + strings.TrimPrefix(t, "повыси")
	}
	if t == "стоп" || t == "остановись" {
		return VoiceDecision{Action: "STOP"}
	}
	if t == "повтори" || t == "повтори заказ" {
		return VoiceDecision{Action: "REPEAT"}
	}
	// Only a live offer capability permits context-aware commands without the
	// wake word. The idle feed still requires explicit activation in its FSM.
	switch t {
	case "бери", "возьми", "бери заказ", "возьми заказ", "прими", "прими заказ", "принимай", "принять":
		return VoiceDecision{Action: "ACCEPT"}
	case "пропусти", "пропусти заказ", "пропускай", "пропустить":
		return VoiceDecision{Action: "SKIP"}
	}
	if match := voiceIncrease.FindStringSubmatch(t); match != nil {
		in := drivee.ParseCommand("ставь " + match[1])
		if in.Kind != "bid" || in.Price <= 0 || in.Price > 100000 {
			return unknown
		}
		increase := in.Price
		if strings.HasPrefix(match[2], "процент") {
			if increase > 100 {
				return unknown
			}
			increase = (price*increase + 50) / 100
		}
		if increase > 0 && price+increase <= 10000000 {
			return VoiceDecision{Action: "INCREASE", Price: price + increase}
		}
	}
	return unknown
}
func (v *VoiceAPI) Commands(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	var req struct {
		Token     string `json:"token"`
		RequestID string `json:"request_id"`
		Text      string `json:"text"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&req) != nil || req.RequestID == "" || len(req.RequestID) > 100 || len(req.Text) > 4000 {
		voiceError(w, 400, "Некорректная команда")
		return
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	offer := v.offers[req.Token]
	if offer == nil || time.Now().After(offer.expires) {
		delete(v.offers, req.Token)
		voiceError(w, 409, "Голосовая сессия завершена")
		return
	}
	if cached, ok := offer.results[req.RequestID]; ok {
		if cached.text != req.Text {
			voiceError(w, 409, "Идентификатор команды уже использован")
			return
		}
		voiceJSON(w, 200, cached.decision)
		return
	}
	if offer.consumed || len(offer.results) >= 16 {
		voiceError(w, 409, "Предложение уже обработано")
		return
	}
	decision := parseVoiceDecision(req.Text, offer.Narration, offer.Price)
	decision.OrderID, decision.Generation, decision.Revision, decision.CommandID = offer.OrderID, offer.Generation, offer.Revision, req.RequestID
	if decision.Action == "ACCEPT" || decision.Action == "SKIP" || decision.Action == "INCREASE" {
		offer.consumed = true
	}
	offer.results[req.RequestID] = voiceResult{req.Text, decision}
	slog.Info("voice_command", "order_id", offer.OrderID, "action", decision.Action, "duration_ms", time.Since(start).Milliseconds())
	voiceJSON(w, 200, decision)
}
