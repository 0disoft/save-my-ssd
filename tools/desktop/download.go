package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

const repo = "0disoft/save-my-ssd-releases"
const fid = "save-my-ssd@save-my-ssd.local"

var stable = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+$`)
var client = &http.Client{Timeout: 10 * time.Minute}

type asset struct{ Name, Digest string }
type release struct {
	Tag               string `json:"tag_name"`
	Assets            []asset
	Draft, Prerelease bool
}
type manifest struct {
	Version, Name string
	Browser       struct{ Gecko struct{ ID string } } `json:"browser_specific_settings"`
}

func get(url string, dst io.Writer, limit int64) error {
	r, err := client.Get(url)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return fmt.Errorf("%s: %s", url, r.Status)
	}
	n, err := io.Copy(dst, io.LimitReader(r.Body, limit+1))
	if n > limit {
		return fmt.Errorf("download too large")
	}
	return err
}
func fetchJSON(url string, dst any) error {
	var b strings.Builder
	if err := get(url, &b, 2<<20); err != nil {
		return err
	}
	return json.Unmarshal([]byte(b.String()), dst)
}
func download(url, dst, digest string, max int64) error {
	f, err := os.CreateTemp(filepath.Dir(dst), "download-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	h := sha256.New()
	err = get(url, io.MultiWriter(f, h), max)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if digest != "" && digest != fmt.Sprintf("sha256:%x", h.Sum(nil)) {
		return fmt.Errorf("SHA-256 mismatch for %s", filepath.Base(dst))
	}
	return os.Rename(f.Name(), dst)
}
func (r release) packageFile(dir, kind string) (string, error) {
	name := "save-my-ssd-" + r.Tag[1:] + "-" + kind
	dst := filepath.Join(dir, name)
	for _, a := range r.Assets {
		if a.Name != name || !strings.HasPrefix(a.Digest, "sha256:") {
			continue
		}
		if data, err := os.ReadFile(dst); err != nil || fmt.Sprintf("sha256:%x", sha256.Sum256(data)) != a.Digest {
			url := "https://github.com/" + repo + "/releases/download/" + r.Tag + "/" + name
			if err := download(url, dst, a.Digest, 32<<20); err != nil {
				return "", err
			}
		}
		z, err := zip.OpenReader(dst)
		if err != nil {
			return "", err
		}
		defer z.Close()
		f, err := z.Open("manifest.json")
		if err != nil {
			return "", err
		}
		defer f.Close()
		var m manifest
		if json.NewDecoder(f).Decode(&m) != nil || m.Version != r.Tag[1:] || m.Name != "Save My SSD" {
			return "", fmt.Errorf("invalid %s", name)
		}
		if kind == "firefox.xpi" {
			if m.Browser.Gecko.ID != fid {
				return "", fmt.Errorf("unexpected Firefox ID")
			}
			sig, err := z.Open("META-INF/mozilla.rsa")
			if err != nil {
				return "", err
			}
			sig.Close()
		}
		return dst, nil
	}
	return "", fmt.Errorf("missing %s", name)
}
func unpack(src, dir string) error {
	z, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer z.Close()
	var size uint64
	for _, entry := range z.File {
		if !filepath.IsLocal(entry.Name) || strings.Contains(entry.Name, "\\") {
			return fmt.Errorf("unsafe entry %q", entry.Name)
		}
		path := filepath.Join(dir, entry.Name)
		if entry.FileInfo().IsDir() {
			continue
		}
		if !entry.Mode().IsRegular() || entry.UncompressedSize64 > 1<<30-size {
			return fmt.Errorf("unexpected archive entry %s", entry.Name)
		}
		size += entry.UncompressedSize64
		if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return err
		}
		src, err := entry.Open()
		if err != nil {
			return err
		}
		mode := os.FileMode(0600)
		if entry.Mode()&0111 != 0 {
			mode = 0700
		}
		file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
		if err != nil {
			src.Close()
			return err
		}
		_, err = io.Copy(file, src)
		src.Close()
		ce := file.Close()
		if err != nil {
			return err
		}
		if ce != nil {
			return ce
		}
	}
	return nil
}
func testingChrome(root string) (string, error) {
	var catalog struct {
		Channels struct{ Stable struct{ Version string } }
	}
	err := fetchJSON("https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json", &catalog)
	v := catalog.Channels.Stable.Version
	if err != nil {
		return "", err
	}
	if !regexp.MustCompile(`^\d+\.\d+\.\d+\.\d+$`).MatchString(v) {
		return "", fmt.Errorf("invalid Chrome version")
	}
	platform := "linux64"
	if runtime.GOOS == "windows" {
		platform = "win64"
	}
	target := filepath.Join(root, "cft-"+v)
	rel := filepath.Join("chrome-"+platform, "chrome"+suffix)
	if !exists(filepath.Join(target, rel)) {
		fmt.Println("Downloading Chrome for Testing", v)
		tmp, err := os.MkdirTemp(root, "browser-")
		if err != nil {
			return "", err
		}
		defer os.RemoveAll(tmp)
		zipPath := filepath.Join(tmp, "chrome.zip")
		url := "https://storage.googleapis.com/chrome-for-testing-public/" + v + "/" + platform + "/chrome-" + platform + ".zip"
		if err = download(url, zipPath, "", 512<<20); err != nil {
			return "", err
		}
		if err = unpack(zipPath, filepath.Join(tmp, "out")); err != nil {
			return "", err
		}
		if err = os.Rename(filepath.Join(tmp, "out"), target); err != nil {
			return "", err
		}
	}
	return filepath.Join(target, rel), nil
}
