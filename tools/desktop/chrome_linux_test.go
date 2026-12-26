package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestBusyRecognizesBrowserSymlink(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(exe, filepath.Join(dir, "google-chrome")); err != nil {
		t.Fatal(err)
	}
	bin, err := findRegular()
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(dir, "Default")
	if !busy(bin, profile) {
		t.Fatal("missed running executable behind the browser symlink")
	}
	if busy(filepath.Join(dir, "missing"), profile) {
		t.Fatal("unrelated executable reported as running")
	}
}

// Use the two published packages that exposed the first-restart race.
// Only the temporary user data directory is opened by the browser.
func TestChromeImmediateExitAfterUpgrade(t *testing.T) {
	bin, dir := os.Getenv("SMS_TEST_CHROME"), os.Getenv("SMS_TEST_CHROME_ZIPS")
	if bin == "" || dir == "" {
		t.Skip("set SMS_TEST_CHROME and SMS_TEST_CHROME_ZIPS for the Linux Chrome for Testing upgrade test")
	}
	root := t.TempDir()
	for _, v := range []string{"1.78.6", "1.78.7"} {
		name := "save-my-ssd-" + v + "-chrome.zip"
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, name), data, 0600); err != nil {
			t.Fatal(err)
		}
		r := release{Tag: "v" + v, Assets: []asset{{name, fmt.Sprintf("sha256:%x", sha256.Sum256(data))}}}
		if err := setupChrome(root, config{Chrome: bin}, r, true); err != nil {
			t.Fatal(err)
		}
	}
	folder, profile := filepath.Join(root, "Chrome"), filepath.Join(root, "ChromeProfile")
	prefs := filepath.Join(profile, "Default")
	id, version := registeredChrome(prefs, folder)
	if id == "" || version != "1.78.7" {
		t.Fatalf("before restart: %q %q", id, version)
	}
	ctx, cancel := context.WithTimeout(context.Background(), chromeStartupTimeout)
	defer cancel()
	shot := filepath.Join(root, "blank.png")
	args := append(chromeArgs(profile, folder), "--headless=new", "--screenshot="+shot, "about:blank")
	if err := exec.CommandContext(ctx, bin, args...).Run(); err != nil {
		t.Fatal(err)
	}
	if !exists(shot) {
		t.Fatal("Chrome did not finish the immediate-exit command")
	}
	if got, v := registeredChrome(prefs, folder); got != id || v != version {
		t.Fatalf("after immediate exit: %q %q", got, v)
	}
}
