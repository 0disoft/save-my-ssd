package main

import (
	"archive/zip"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestChromeFolderRollback(t *testing.T) {
	root := t.TempDir()
	tmp := filepath.Join(root, "missing-stage")
	folder := filepath.Join(root, "Chrome")
	old := filepath.Join(root, "Chrome.previous")
	for _, dir := range []string{folder, old} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(old, "manifest.json"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	// A competing directory blocks restoration after the staging path vanishes.
	blocker := filepath.Join(folder, "occupied")
	if err := os.WriteFile(blocker, []byte("busy"), 0600); err != nil {
		t.Fatal(err)
	}
	err := publishChromeFolder(tmp, folder, old)
	if err == nil || !strings.Contains(err.Error(), tmp) || !strings.Contains(err.Error(), old) ||
		!strings.Contains(err.Error(), "rollback") {
		t.Fatalf("expected both rename errors, got %v", err)
	}
	if err := os.Remove(blocker); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(folder); err != nil {
		t.Fatal(err)
	}
	err = publishChromeFolder(tmp, folder, old)
	if !os.IsNotExist(err) || exists(old) {
		t.Fatalf("expected only the original staging error after restoration, got %v", err)
	}
	if data, err := os.ReadFile(filepath.Join(folder, "manifest.json")); err != nil || string(data) != "original" {
		t.Fatalf("lost original installation: %q %v", data, err)
	}
}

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
