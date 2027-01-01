package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestSignedChecksums(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key := base64.StdEncoding.EncodeToString(pub)
	const tag = "v1.80.0"
	const name = "save-my-ssd-linux-amd64"
	hash := strings.Repeat("f", 64)
	digest := "sha256:" + hash
	body := "# Save My SSD " + tag + "\n" + hash + "  " + name + "\n"
	signed := body + "# Ed25519 " + base64.StdEncoding.EncodeToString(ed25519.Sign(priv, []byte(body))) + "\n"
	if err := verifyChecksums([]byte(signed), key, tag, name, digest); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ content, key, version, name, digest string }{
		{body, key, tag, name, digest},
		{signed, updateKey, tag, name, digest},
		{signed, key, "v1.81.0", name, digest},
		{signed, key, tag, "SaveMySSD-Setup.exe", digest},
		{signed, key, tag, name, "sha256:" + strings.Repeat("a", 64)},
		{strings.Replace(signed, "fff", "aaa", 1), key, tag, name, digest},
	} {
		if verifyChecksums([]byte(tc.content), tc.key, tc.version, tc.name, tc.digest) == nil {
			t.Fatal("unexpected signature acceptance")
		}
	}
}

func TestInstallerVersionGate(t *testing.T) {
	old := buildTag
	t.Cleanup(func() { buildTag = old })
	buildTag = "v1.80.2"
	for _, v := range []string{"v1.80.2", "v1.79.8"} {
		if updated, err := selfUpdate("unused", release{Tag: v}); err != nil || updated {
			t.Fatalf("unexpected update for %s: %v", v, err)
		}
	}
	for _, r := range []release{{Tag: "v1.80.3"}, {Tag: "v1.81.0", Prerelease: true}, {Tag: "../invalid"}} {
		if updated, err := selfUpdate("unused", r); err == nil || updated {
			t.Fatal("accepted invalid release")
		}
	}
}

func TestFailedProbePreservesInstalledBinary(t *testing.T) {
	root := t.TempDir()
	dst := filepath.Join(root, "save-my-ssd"+suffix)
	next := dst + ".broken" + suffix
	if err := os.WriteFile(dst, []byte("current"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(next, []byte("broken"), 0700); err != nil {
		t.Fatal(err)
	}
	if activateInstaller(dst, next, "v1.80.1") == nil {
		t.Fatal("accepted broken executable")
	}
	if b, err := os.ReadFile(dst); err != nil || string(b) != "current" {
		t.Fatal("lost installed binary")
	}
}

func TestActivateInstallerRollsBackAfterInstalledProbe(t *testing.T) {
	root := t.TempDir()
	dst := filepath.Join(root, "save-my-ssd"+suffix)
	next := filepath.Join(root, "upgrade", filepath.Base(dst))
	if err := os.Mkdir(filepath.Dir(next), 0700); err != nil {
		t.Fatal(err)
	}
	build := func(path, pkg string) {
		t.Helper()
		cmd := exec.Command("go", "build", "-buildvcs=false", "-ldflags=-X main.buildTag=v1.80.0", "-o", path, pkg)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("build %s: %v: %s", pkg, err, out)
		}
	}
	build(dst, ".")
	build(next, "./testdata/probe")
	original, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	err = activateInstaller(dst, next, "v1.80.1")
	if err == nil || !strings.Contains(err.Error(), "installer rolled back") ||
		!strings.Contains(err.Error(), "expected installer v1.80.1") {
		t.Fatalf("expected rollback after version mismatch, got %v", err)
	}
	if marker, err := os.ReadFile(dst + ".probed"); err != nil || string(marker) != "v1.80.2" {
		t.Fatalf("candidate never ran at installed path: %q %v", marker, err)
	}
	if restored, err := os.ReadFile(dst); err != nil || !bytes.Equal(restored, original) {
		t.Fatalf("original installer not restored: %v", err)
	}
	if err := probe(dst, "v1.80.0"); err != nil {
		t.Fatalf("restored installer cannot run: %v", err)
	}
}

func TestInstallerRestore(t *testing.T) {
	root := t.TempDir()
	dst := filepath.Join(root, "installed"+suffix)
	next := dst + ".next"
	if err := os.WriteFile(dst, []byte("current"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(next, []byte("replacement"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := installReplacement(dst, next, dst+".previous"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(dst); string(b) != "replacement" {
		t.Fatal("replacement failed")
	}
	if err := restoreInstaller(dst, dst+".previous"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(dst); string(b) != "current" {
		t.Fatal("rollback failed")
	}
}

func TestRestartedVersionGate(t *testing.T) {
	old := buildTag
	t.Cleanup(func() { buildTag = old })
	buildTag = "v1.80.2"
	for _, tc := range []struct {
		expected, latest string
		ok               bool
	}{
		{"v1.80.2", "v1.80.2", true},
		{"v1.80.1", "v1.80.2", false},
		{"v1.80.2", "v1.80.3", false},
		{"v1.80.2", "v1.80.1", false},
	} {
		t.Setenv(restartTag, tc.expected)
		updated, err := selfUpdate("unused", release{Tag: tc.latest})
		if updated || (err == nil) != tc.ok || os.Getenv(restartTag) != "" {
			t.Fatalf("handoff %+v: updated=%v err=%v", tc, updated, err)
		}
	}
}

func TestRestartUpdate(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "installed updater"+suffix)
	if err := restartUpdate(exe, "v1.80.2", false); err == nil {
		t.Fatal("missing executable reported success")
	}
	cmd := exec.Command("go", "build", "-buildvcs=false", "-o", exe, "./testdata/probe")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build probe: %v: %s", err, out)
	}
	t.Setenv("SMS_PROBE_FAIL", "0")
	for _, isolated := range []bool{false, true} {
		if err := restartUpdate(exe, "v1.80.2", isolated); err != nil {
			t.Fatal(err)
		}
		want := "v1.80.2 -update"
		if isolated {
			want += " -isolated"
		}
		if got, err := os.ReadFile(exe + ".args"); err != nil || string(got) != want {
			t.Fatalf("handoff %q, want %q: %v", got, want, err)
		}
	}
	t.Setenv("SMS_PROBE_FAIL", "1")
	var exit *exec.ExitError
	if err := restartUpdate(exe, "v1.80.2", true); !errors.As(err, &exit) || exit.ExitCode() != 7 {
		t.Fatalf("lost child error: %v", err)
	}
}
