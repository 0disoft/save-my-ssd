package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"os"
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
		if err := selfUpdate("unused", release{Tag: v}); err != nil {
			t.Fatal(err)
		}
	}
	for _, r := range []release{{Tag: "v1.80.3"}, {Tag: "v1.81.0", Prerelease: true}, {Tag: "../invalid"}} {
		if selfUpdate("unused", r) == nil {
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
