package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"go/version"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// Release builds set buildTag in export.sh. Unversioned development builds
// never install a public binary over the local development copy.
var buildTag = "dev"

const updateKey = "yEDY2yXwwSjhRLJjHWbxsSQfaJkJMhcchen/T+UbQy4="
const publicDownloads = "https://github.com/" + repo + "/releases/download/"

func (r release) digestFor(name string) (string, error) {
	for _, a := range r.Assets {
		if a.Name == name && len(a.Digest) == 71 && strings.HasPrefix(a.Digest, "sha256:") {
			return a.Digest, nil
		}
	}
	return "", fmt.Errorf("missing release digest for %s", name)
}

func verifyChecksums(data []byte, publicKey, tag, name, digest string) error {
	key, err := base64.StdEncoding.DecodeString(publicKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return errors.New("invalid update key")
	}
	body, encoded, found := bytes.Cut(data, []byte("# Ed25519 "))
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(encoded)))
	if !found || err != nil || !ed25519.Verify(key, body, sig) {
		return errors.New("invalid update signature")
	}
	if !bytes.HasPrefix(body, []byte("# Save My SSD "+tag+"\n")) {
		return errors.New("signed release tag mismatch")
	}
	for _, line := range strings.Split(string(body), "\n") {
		if line == strings.TrimPrefix(digest, "sha256:")+"  "+name {
			return nil
		}
	}
	return errors.New("installer digest not in signed checksums")
}

func probe(path, tag string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "-version")
	hide(cmd)
	out, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("starting %s: %w", filepath.Base(path), err)
	}
	if strings.TrimSpace(string(out)) != tag {
		return fmt.Errorf("expected installer %s", tag)
	}
	return nil
}

func selfUpdate(exe string, r release) (bool, error) {
	// A restarted updater must not chain another restart or install assets
	// from a release published while the old process was handing off.
	if expected := os.Getenv(restartTag); expected != "" {
		os.Unsetenv(restartTag)
		if expected != buildTag || expected != r.Tag {
			return false, fmt.Errorf("installer handoff expected %s, running %s, latest %s", expected, buildTag, r.Tag)
		}
	}
	if buildTag == "dev" {
		return false, nil
	}
	if !stable.MatchString(buildTag) || !stable.MatchString(r.Tag) || r.Draft || r.Prerelease {
		return false, errors.New("invalid update version")
	}
	if version.Compare("go"+r.Tag[1:], "go"+buildTag[1:]) <= 0 {
		return false, nil
	}
	err := downloadInstaller(exe, r)
	return err == nil, err
}

func downloadInstaller(exe string, r release) error {
	name := "save-my-ssd-linux-amd64"
	if runtime.GOOS == "windows" {
		name = "SaveMySSD-Setup.exe"
	}
	digest, err := r.digestFor(name)
	if err != nil {
		return err
	}
	checksum, err := r.digestFor("SHA256SUMS")
	if err != nil {
		return err
	}
	url := publicDownloads + r.Tag + "/"
	var buf bytes.Buffer
	if err = get(url+"SHA256SUMS", &buf, 64<<10); err != nil {
		return err
	}
	if fmt.Sprintf("sha256:%x", sha256.Sum256(buf.Bytes())) != checksum {
		return errors.New("SHA256SUMS digest mismatch")
	}
	if err = verifyChecksums(buf.Bytes(), updateKey, r.Tag, name, digest); err != nil {
		return err
	}
	dir, err := os.MkdirTemp(filepath.Dir(exe), "upgrade-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	next := filepath.Join(dir, name)
	if err = download(url+name, next, digest, 64<<20); err != nil {
		return err
	}
	if err = os.Chmod(next, 0700); err != nil {
		return err
	}
	return activateInstaller(exe, next, r.Tag)
}

func activateInstaller(exe, next, tag string) error {
	if err := probe(next, tag); err != nil {
		return err
	}
	previous := exe + ".previous"
	if err := installReplacement(exe, next, previous); err != nil {
		return fmt.Errorf("replace installer: %w", err)
	}
	if err := probe(exe, tag); err != nil {
		if restoreErr := restoreInstaller(exe, previous); restoreErr != nil {
			return fmt.Errorf("installer probe failed: %v; rollback failed: %w", err, restoreErr)
		}
		return fmt.Errorf("installer rolled back: %w", err)
	}
	fmt.Println("Installed desktop update", buildTag, "->", tag)
	return nil
}

const restartTag = "SMS_RESTARTED_INSTALLER"

// Use the normal entry point so the new installer reads the current settings,
// checks the release itself and takes the same locks as a scheduled update.
func restartUpdate(exe, tag string, isolated bool) error {
	args := []string{"-update"}
	if isolated {
		args = append(args, "-isolated")
	}
	cmd := exec.Command(exe, args...)
	hide(cmd)
	cmd.Env = append(os.Environ(), restartTag+"="+tag)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start updated installer %s: %w", tag, err)
	}
	fmt.Printf("Installer handoff %s: pid %d -> %d\n", tag, os.Getpid(), cmd.Process.Pid)
	if err := cmd.Wait(); err != nil {
		return fmt.Errorf("updated installer %s: %w", tag, err)
	}
	fmt.Println("Updated installer finished", tag)
	return nil
}
