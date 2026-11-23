package appeals

import (
	"fmt"
	"regexp"
	"strings"
)

// piiRule masks one kind of personal data. Rules run in order on the evolving
// text so a fragment is never masked twice. RE2 has no lookahead, so patterns
// are kept conservative; precision matters more than recall here because a
// human still reviews the draft.
type piiRule struct {
	kind string
	re   *regexp.Regexp
}

var piiRules = []piiRule{
	{"EMAIL", regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)},
	{"ТЕЛЕФОН", regexp.MustCompile(`(\+7|8)\s?\(?\d{3}\)?\s?\d{3}[\s-]?\d{2}[\s-]?\d{2}`)},
	{"СНИЛС", regexp.MustCompile(`\d{3}-\d{3}-\d{3}\s?\d{2}`)},
	{"ПАСПОРТ", regexp.MustCompile(`\b\d{2}\s?\d{2}\s?\d{6}\b`)},
	// No \b: RE2 word boundaries are ASCII-only and never fire around Cyrillic.
	// Full name with a patronymic (incl. short -ич and Turkic оглы/кызы).
	{"ФИО", regexp.MustCompile(`[А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]*(ович|евич|овна|евна|ич)`)},
	{"ФИО", regexp.MustCompile(`[А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]+\s+(оглы|кызы)`)},
	// Name introduced by a context keyword, incl. two-word names without a
	// patronymic ("Заявитель Иванов Иван"). The keyword is masked too.
	{"ФИО", regexp.MustCompile(`(?i:заявитель|гражданин|гражданка|фио|от)\s+[А-ЯЁ][а-яё]+(\s+[А-ЯЁ][а-яё]+){0,2}`)},
	{"АДРЕС", regexp.MustCompile(`(?i)(ул\.|улица|проспект|пр-т|переулок|пер\.|бульвар|б-р|шоссе)\s+[^\n,]+`)},
	{"АДРЕС", regexp.MustCompile(`(?i:г\.|город)\s+[А-ЯЁ][а-яё]+`)},
	{"АДРЕС", regexp.MustCompile(`(?i)(д\.?|дом|кв\.?|квартира|строение|стр\.|корпус|к\.)\s*\d+[а-я0-9/]*`)},
}

// Mask replaces personal data with stable placeholders ([ФИО_1], …) and
// returns the placeholder→original map. The map stays on the server and is
// only used to re-identify the approved answer in the exported PDF.
func Mask(text string) (string, map[string]string) {
	out := text
	m := map[string]string{}
	counts := map[string]int{}
	for _, rule := range piiRules {
		out = rule.re.ReplaceAllStringFunc(out, func(match string) string {
			counts[rule.kind]++
			ph := fmt.Sprintf("[%s_%d]", rule.kind, counts[rule.kind])
			m[ph] = match
			return ph
		})
	}
	return out, m
}

// Reidentify restores placeholders in text using the map. Unknown placeholders
// are left as-is.
func Reidentify(text string, m map[string]string) string {
	for ph, original := range m {
		text = strings.ReplaceAll(text, ph, original)
	}
	return text
}

// DetectPII reports which kinds of personal data still appear in text. The
// Reviewer uses it to reject drafts that leaked raw data.
func DetectPII(text string) []string {
	var found []string
	for _, rule := range piiRules {
		if rule.re.MatchString(text) {
			found = append(found, rule.kind)
		}
	}
	return found
}
