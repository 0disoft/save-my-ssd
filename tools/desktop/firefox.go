package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

func findFirefox(root string) (string, error) {
	if runtime.GOOS == "windows" {
		for _, base := range []string{os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)"), os.Getenv("LOCALAPPDATA")} {
			f := filepath.Join(base, "Mozilla Firefox", "firefox.exe")
			if base != "" && exists(f) {
				return f, nil
			}
		}
	} else if f, err := exec.LookPath("firefox"); err == nil && !strings.Contains(f, "/snap/") && !exists("/snap/firefox/current") {
		return f, nil
	}
	local := filepath.Join(root, "firefox", "firefox"+suffix)
	if exists(local) {
		return local, nil
	}
	platform := "linux64"
	if runtime.GOOS == "windows" {
		platform = "win64"
	}
	fmt.Println("Downloading Firefox from Mozilla")
	tmp, err := os.MkdirTemp(root, "mozilla-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	file := filepath.Join(tmp, "firefox-installer"+suffix)
	if err = download("https://download.mozilla.org/?product=firefox-latest&os="+platform+"&lang=ko", file, "", 512<<20); err != nil {
		return "", err
	}
	if err = extractFirefox(root, file); err != nil {
		return "", err
	}
	if !exists(local) {
		return "", fmt.Errorf("Firefox installation missing")
	}
	return local, nil
}
func firefoxProfile(home, root string, isolated bool) string {
	base := filepath.Join(home, ".mozilla", "firefox")
	if runtime.GOOS == "windows" {
		base = filepath.Join(os.Getenv("APPDATA"), "Mozilla", "Firefox")
	}
	if !isolated {
		b, _ := os.ReadFile(filepath.Join(base, "installs.ini"))
		paths := map[string]bool{}
		for _, line := range strings.Split(string(b), "\n") {
			if !strings.HasPrefix(line, "Default=") {
				continue
			}
			p := filepath.FromSlash(strings.TrimSpace(line[8:]))
			if p == "" {
				continue
			}
			if !filepath.IsAbs(p) {
				p = filepath.Join(base, p)
			}
			if exists(p) {
				paths[p] = true
			}
		}
		if len(paths) == 1 {
			for p := range paths {
				return p
			}
		}
	}
	return filepath.Join(root, "FirefoxProfile")
}
func registeredFF(dir string) (string, error) {
	var db struct {
		Addons []struct {
			ID, Version, Location string
			Active                bool
			SignedState           int
		}
	}
	b, err := os.ReadFile(filepath.Join(dir, "extensions.json"))
	if os.IsNotExist(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if err = json.Unmarshal(b, &db); err != nil {
		return "", err
	}
	for _, a := range db.Addons {
		if a.ID == fid {
			if !a.Active || a.Location != "app-profile" || a.SignedState != 2 {
				return "", fmt.Errorf("Firefox add-on disabled or unsigned")
			}
			return a.Version, nil
		}
	}
	return "", nil
}

type marionette struct {
	net.Conn
	reader *bufio.Reader
	id     int
}

func (m *marionette) read(dst any) error {
	head, err := m.reader.ReadString(':')
	if err != nil {
		return err
	}
	n, err := strconv.Atoi(strings.TrimSuffix(head, ":"))
	if err != nil || n < 0 || n > 8<<20 {
		return fmt.Errorf("invalid Firefox frame")
	}
	data := make([]byte, n)
	if _, err = io.ReadFull(m.reader, data); err != nil {
		return err
	}
	return json.Unmarshal(data, dst)
}
func (m *marionette) call(method string, params any, dst any) error {
	m.id++
	data, err := json.Marshal([]any{0, m.id, method, params})
	if err != nil {
		return err
	}
	if _, err = fmt.Fprintf(m.Conn, "%d:%s", len(data), data); err != nil {
		return err
	}
	var msg []json.RawMessage
	if err = m.read(&msg); err != nil {
		return err
	}
	if len(msg) != 4 || string(msg[0]) != "1" || string(msg[1]) != strconv.Itoa(m.id) || string(msg[2]) != "null" {
		return fmt.Errorf("Firefox rejected %s", method)
	}
	if dst != nil {
		return json.Unmarshal(msg[3], dst)
	}
	return nil
}
func installFirefox(bin, profile, xpi string) error {
	addr := "127.0.0.1:2828"
	probe, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("Firefox automation port busy")
	}
	probe.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "-headless", "-no-remote", "-profile", profile, "-marionette", "about:blank")
	hide(cmd)
	cmd.Stderr = os.Stderr
	if err = cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var conn net.Conn
	for i := 0; i < 60; i++ {
		select {
		case <-done:
			return fmt.Errorf("close Firefox and retry")
		case <-time.After(400 * time.Millisecond):
		}
		conn, err = net.DialTimeout("tcp", addr, 300*time.Millisecond)
		if err == nil {
			break
		}
	}
	if err != nil {
		return fmt.Errorf("Firefox did not start: %w", err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(50 * time.Second))
	m := marionette{conn, bufio.NewReader(conn), 0}
	var hello struct{ MarionetteProtocol int }
	if m.read(&hello) != nil || hello.MarionetteProtocol != 3 {
		return fmt.Errorf("unexpected Firefox protocol")
	}
	var s struct {
		Capabilities struct {
			Profile string `json:"moz:profile"`
			PID     int    `json:"moz:processID"`
		}
	}
	if err = m.call("WebDriver:NewSession", map[string]any{"capabilities": map[string]any{"alwaysMatch": map[string]any{}}}, &s); err != nil {
		return err
	}
	if filepath.Clean(s.Capabilities.Profile) != filepath.Clean(profile) || s.Capabilities.PID <= 0 {
		return fmt.Errorf("unexpected Firefox profile")
	}
	var addon struct{ Value string }
	err = m.call("Addon:Install", map[string]any{"path": xpi, "temporary": false}, &addon)
	time.Sleep(time.Second)
	m.call("Marionette:Quit", map[string]any{"flags": []string{"eAttemptQuit"}}, nil)
	select {
	case <-done:
	case <-time.After(25 * time.Second):
		return fmt.Errorf("Firefox shutdown pending")
	}
	if err != nil {
		return err
	}
	if addon.Value != fid {
		return fmt.Errorf("wrong Firefox extension ID")
	}
	return nil
}
