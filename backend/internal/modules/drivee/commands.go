package drivee

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"boilerplate/internal/modules/ai"
	"boilerplate/internal/shared/apperr"
)

type Command struct {
	ID      string    `json:"command_id"`
	Text    string    `json:"text"`
	Ended   time.Time `json:"ended_at"`
	OrderID int64     `json:"order_id,omitempty"`
}

type intent struct {
	Kind   string `json:"kind"`
	Price  int    `json:"price"`
	Pickup int    `json:"pickup_m"`
}

var (
	minimum  = regexp.MustCompile(`(от|минимум) ([0-9]+)`)
	distance = regexp.MustCompile(`(до|не дальше|максимум) ([0-9]+([.,][0-9]+)?) (км|километр[а-я]*|метр[а-я]*|м)($| )`)
	amount   = regexp.MustCompile(`^(ставь|поставь|ставка|предложи) ([0-9]+)( руб(ль|ля|лей)?)?$`)
)
var numbers = map[string]int{
	"ноль": 0, "один": 1, "одну": 1, "две": 2, "два": 2, "двух": 2,
	"три": 3, "трех": 3, "четыре": 4, "четырех": 4, "пять": 5, "пяти": 5,
	"шесть": 6, "семь": 7, "восемь": 8, "девять": 9, "десять": 10,
	"одиннадцать": 11, "двенадцать": 12, "тринадцать": 13, "четырнадцать": 14,
	"пятнадцать": 15, "шестнадцать": 16, "семнадцать": 17, "восемнадцать": 18,
	"девятнадцать": 19, "двадцать": 20, "тридцать": 30, "сорок": 40,
	"пятьдесят": 50, "шестьдесят": 60, "семьдесят": 70, "восемьдесят": 80,
	"девяносто": 90, "сто": 100, "ста": 100, "двести": 200, "двухсот": 200,
	"триста": 300, "трехсот": 300, "четыреста": 400, "четырехсот": 400,
	"пятьсот": 500, "пятисот": 500, "шестьсот": 600, "семьсот": 700,
	"восемьсот": 800, "девятьсот": 900,
}

func normalized(text string) string {
	fields := strings.Fields(strings.ReplaceAll(strings.ToLower(text), "ё", "е"))
	var words []string
	value := -1
	for _, f := range fields {
		f = strings.TrimFunc(f, unicode.IsPunct)
		if n, ok := numbers[f]; ok {
			value = max(0, value) + n
			continue
		}
		if value >= 0 {
			words = append(words, strconv.Itoa(value))
			value = -1
		}
		words = append(words, f)
	}
	if value >= 0 {
		words = append(words, strconv.Itoa(value))
	}
	return strings.Join(words, " ")
}

func parseCommand(text string) intent {
	t := normalized(text)
	switch t {
	case "бери", "возьми", "бери заказ", "возьми заказ", "беру", "прими", "принимай", "принять":
		return intent{Kind: "accept"}
	case "пропусти", "пропустить", "пропускай":
		return intent{Kind: "skip"}
	case "озвучь заказ", "расскажи о заказе":
		return intent{Kind: "announce"}
	case "сколько поставить", "подскажи ставку", "какую цену предложить":
		return intent{Kind: "suggest"}
	case "сбрось фильтры", "сбрось условия", "сбросить условия":
		return intent{Kind: "reset"}
	}
	if strings.Contains(t, "сколько") && strings.Contains(t, "заработ") {
		return intent{Kind: "earnings"}
	}
	if m := amount.FindStringSubmatch(t); m != nil {
		v, _ := strconv.Atoi(m[2])
		return intent{Kind: "bid", Price: v}
	}
	var filter intent
	if m := minimum.FindStringSubmatch(t); m != nil {
		filter.Kind = "filter"
		filter.Price, _ = strconv.Atoi(m[2])
	}
	if m := distance.FindStringSubmatch(t); m != nil {
		v, _ := strconv.ParseFloat(strings.ReplaceAll(m[2], ",", "."), 64)
		if strings.HasPrefix(m[4], "к") {
			v *= 1000
		}
		filter.Kind = "filter"
		filter.Pickup = int(v)
	}
	return filter
}

func interpret(ctx context.Context, svc *ai.Service, text string) intent {
	result := parseCommand(text)
	if result.Kind != "" || svc == nil || svc.ChatProvider().Name() == "mock" {
		return result
	}
	// The model only classifies ambiguous phrasing. Order binding and mutations
	// always go through the same validated command handler as the fast path.
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	reply, e := svc.Generate(ctx, ai.Request{
		System:   "Классифицируй русскую команду водителя. accept: брать по цене пассажира, bid: явная ставка, skip: пропустить, filter: минимальная цена/максимальная подача, reset: снять фильтры, earnings: заработок. При сомнении unknown. Цена в рублях, подача в метрах, отсутствующие числа 0. Только JSON.",
		Messages: []ai.Message{{Role: ai.RoleUser, Content: text}}, MaxTokens: 100,
		JSONSchema: json.RawMessage(`{"type":"object","properties":{"kind":{"type":"string","enum":["accept","skip","bid","filter","reset","earnings","unknown"]},"price":{"type":"integer"},"pickup_m":{"type":"integer"}},"required":["kind","price","pickup_m"],"additionalProperties":false}`),
	})
	if e == nil && reply != nil {
		if err := json.Unmarshal([]byte(reply.Content), &result); err != nil {
			return intent{}
		}
	}
	return result
}

func (s *State) apply(d *Dataset, c Command, in intent, now time.Time) (*Utterance, error) {
	if reply := s.Speech["reply-"+c.ID]; reply != nil {
		return reply, nil
	}
	if s.Started.IsZero() || !s.Settings.Voice || s.Finished != nil {
		return nil, apperr.Conflict("voice_inactive", "voice is inactive")
	}
	if c.Ended.Before(s.Started) || c.Ended.After(now.Add(time.Second)) {
		return nil, apperr.BadRequest("ended_at outside running shift")
	}
	v := s.view(d, now)
	id := c.OrderID
	bid := 0
	replyBid := 0
	action := "info"
	text := "Команда не распознана."
	switch in.Kind {
	case "filter":
		if in.Price >= 0 && in.Price <= 10000000 && in.Pickup >= 0 && in.Pickup <= 1000000 && (in.Price > 0 || in.Pickup > 0) {
			if in.Price > 0 {
				s.Settings.MinPrice = in.Price
			}
			if in.Pickup > 0 {
				s.Settings.MaxPickup = in.Pickup
			}
			text = "Условия обновлены."
		}
	case "reset":
		s.Settings.MinPrice, s.Settings.MaxPickup = 0, 0
		text = "Ограничения сняты."
	case "earnings":
		text = "Данных о завершённых поездках нет."
		if v.Earnings != nil {
			text = fmt.Sprintf("Заработок за смену — %d рублей.", *v.Earnings)
		}
	case "announce", "suggest":
		if id == 0 {
			id = s.focus(c.Ended)
		}
		card, ok := v.find(id)
		if !ok {
			text = "Сейчас нет выбранного заказа."
			break
		}
		if in.Kind == "announce" {
			action = "announce"
			text = fmt.Sprintf("Подача %d метров, поездка %d рублей.", card.Pickup, card.Price)
		} else {
			replyBid = card.Bid
			text = fmt.Sprintf("Предлагаю ставку %d рублей.", replyBid)
		}
	case "bid", "accept", "skip":
		if id == 0 {
			id = s.focus(c.Ended)
		}
		card, ok := v.find(id)
		_, handled := s.Decisions[id]
		switch {
		case id == 0:
			text = "Сейчас нет выбранного заказа."
		case !ok:
			text = "Этот заказ уже недоступен."
		case handled:
			text = "Этот заказ уже обработан."
		case in.Kind == "skip":
			s.Decisions[id] = Decision{Action: "skip", OrderID: id}
			text = "Пропускаю."
		default:
			bid = in.Price
			if in.Kind == "accept" {
				bid = card.Price
			}
			if bid <= 0 || bid > 10000000 {
				bid = 0
				text = "Некорректная сумма ставки."
				break
			}
			s.Decisions[id] = Decision{Action: "bid", OrderID: id, Bid: bid}
			text = fmt.Sprintf("Ставка %d рублей.", bid)
		}
	}
	s.record(d, "driver", Utterance{Text: c.Text, Action: "command", OrderID: id, Bid: bid}, c.Ended)
	if bid > 0 {
		replyBid = bid
	}
	u := &Utterance{ID: "reply-" + c.ID, Issued: now, Text: text, Action: action, OrderID: id, Bid: replyBid}
	s.Speech[u.ID] = u
	return u, nil
}
