package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestLegacyChromePath(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "Public")
	folder := filepath.Join(dir, "Chrome")
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	const id = "abndpppjiejaanhnhbookbinnmopkcpp"
	write := func(file, data string) {
		t.Helper()
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if _, got, _, err := legacyChrome(root, dir); err != nil || got != "" {
		t.Fatal("adopted unregistered folder")
	}
	path, _ := json.Marshal(folder)
	prefs := filepath.Join(dir, "Secure Preferences")
	register := func(disabled string) {
		write(prefs, `{"extensions":{"settings":{"`+id+`":{"path":`+string(path)+`,"disable_reasons":`+disabled+`,"service_worker_registration_info":{"version":"1.103.2"}}}}}`)
	}
	register("[]")
	manifestPath := filepath.Join(folder, "manifest.json")
	write(manifestPath, `{"name":"Other","version":"1.103.3"}`)
	if _, _, _, err := legacyChrome(root, dir); err == nil {
		t.Fatal("wrong extension accepted")
	}
	write(manifestPath, `{"name":"Save My SSD","version":"1.103.3"}`)
	if path, got, worker, err := legacyChrome(root, dir); err != nil || path != folder || got != id || worker != "1.103.2" {
		t.Fatalf("registration lost: %q %q %q %v", path, got, worker, err)
	}
	if _, got, _, err := legacyChrome(root+"-isolated", dir); err != nil || got != "" {
		t.Fatal("isolated install adopted regular path")
	}
	register("[1]")
	if _, got, _, err := legacyChrome(root, dir); err != nil || got != "" {
		t.Fatal("adopted disabled registration")
	}
}
