package main

import (
	"archive/zip"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestArchiveBoundary(t *testing.T) {
	d := t.TempDir()
	name := filepath.Join(d, "bad.zip")
	file, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	w := zip.NewWriter(file)
	_, err = w.Create("../out")
	if err != nil {
		t.Fatal(err)
	}
	if err = w.Close(); err != nil {
		t.Fatal(err)
	}
	file.Close()
	if unpack(name, filepath.Join(d, "in")) == nil || exists(filepath.Join(d, "out")) {
		t.Fatal("escaped staging directory")
	}
}
func TestDigestBeforeReplacement(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("new")) }))
	defer s.Close()
	f := filepath.Join(t.TempDir(), "pkg")
	if err := os.WriteFile(f, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	if download(s.URL, f, "sha256:wrong", 64) == nil {
		t.Fatal("accepted wrong digest")
	}
	if b, _ := os.ReadFile(f); string(b) != "old" {
		t.Fatal("old version lost")
	}
	if err := download(s.URL, f, fmt.Sprintf("sha256:%x", sha256.Sum256([]byte("new"))), 64); err != nil {
		t.Fatal(err)
	}
}
func TestDisabledFirefox(t *testing.T) {
	d := t.TempDir()
	if err := os.WriteFile(filepath.Join(d, "extensions.json"), []byte(`{"addons":[{"id":"save-my-ssd@save-my-ssd.local","active":false,"signedState":2,"location":"app-profile"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := registeredFF(d); err == nil {
		t.Fatal("disabled addon treated as active")
	}
}
