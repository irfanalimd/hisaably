package ocr

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type Capabilities struct {
	Enabled bool `json:"enabled"`
	PDF     bool `json:"pdf"`
	Image   bool `json:"image"`
}

type ExtractResult struct {
	Text   string `json:"text"`
	Engine string `json:"engine"`
}

type Service struct {
	enabled      bool
	pdftotextBin string
	tesseractBin string
}

func NewService(enabled bool) *Service {
	s := &Service{enabled: enabled}
	if enabled {
		if path, err := exec.LookPath("pdftotext"); err == nil {
			s.pdftotextBin = path
		}
		if path, err := exec.LookPath("tesseract"); err == nil {
			s.tesseractBin = path
		}
	}
	return s
}

func (s *Service) Capabilities() Capabilities {
	return Capabilities{
		Enabled: s.enabled,
		PDF:     s.enabled && s.pdftotextBin != "",
		Image:   s.enabled && s.tesseractBin != "",
	}
}

// Extract runs ephemeral text extraction strictly in memory / immediately unlinked temp files.
// Zero plaintext is ever persisted or logged on the server.
func (s *Service) Extract(ctx context.Context, filename string, data []byte) (*ExtractResult, error) {
	if !s.enabled {
		return nil, errors.New("server-side fallback parsing is disabled")
	}

	ext := strings.ToLower(filepath.Ext(filename))
	switch ext {
	case ".pdf":
		if s.pdftotextBin == "" {
			return nil, errors.New("pdftotext is not installed on server")
		}
		return s.extractPDF(ctx, data)
	case ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff":
		if s.tesseractBin == "" {
			return nil, errors.New("tesseract is not installed on server")
		}
		return s.extractImage(ctx, ext, data)
	default:
		return nil, fmt.Errorf("unsupported file type %q for server fallback", ext)
	}
}

func (s *Service) extractPDF(ctx context.Context, data []byte) (*ExtractResult, error) {
	tmp, err := os.CreateTemp("", "hisaably-pdf-*.pdf")
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	defer func() { _ = os.Remove(tmpPath) }()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return nil, err
	}
	_ = tmp.Close()

	runCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	cmd := exec.CommandContext(runCtx, s.pdftotextBin, "-layout", tmpPath, "-")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("pdftotext failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}

	return &ExtractResult{
		Text:   stdout.String(),
		Engine: "server:pdftotext",
	}, nil
}

func (s *Service) extractImage(ctx context.Context, ext string, data []byte) (*ExtractResult, error) {
	tmp, err := os.CreateTemp("", "hisaably-img-*"+ext)
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	defer func() { _ = os.Remove(tmpPath) }()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return nil, err
	}
	_ = tmp.Close()

	runCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	cmd := exec.CommandContext(runCtx, s.tesseractBin, tmpPath, "stdout", "--psm", "6")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("tesseract failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}

	return &ExtractResult{
		Text:   stdout.String(),
		Engine: "server:tesseract",
	}, nil
}
