package appeals

import (
	"bytes"
	_ "embed"

	"github.com/jung-kurt/gofpdf"
)

// DejaVuSans carries Cyrillic glyphs and a free (Bitstream Vera) licence, so it
// can be embedded and redistributed with the repository.
//
//go:embed assets/DejaVuSans.ttf
var dejaVuSans []byte

// RenderPDF builds an A4 PDF with Cyrillic support. The caller passes the
// re-identified approved answer; placeholders are already restored.
func RenderPDF(title, body string) ([]byte, error) {
	pdf := gofpdf.New("P", "mm", "A4", "")
	pdf.SetTitle(title, true)
	pdf.AddUTF8FontFromBytes("DejaVu", "", dejaVuSans)
	pdf.AddPage()
	pdf.SetFont("DejaVu", "", 14)
	pdf.MultiCell(0, 8, title, "", "L", false)
	pdf.Ln(3)
	pdf.SetFont("DejaVu", "", 11)
	pdf.MultiCell(0, 6, body, "", "L", false)
	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
