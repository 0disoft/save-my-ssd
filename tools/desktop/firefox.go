package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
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
func firefoxReady(path string, previous os.FileInfo) (bool, error) {
	info, err := os.Stat(path)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if previous != nil && os.SameFile(previous, info) && previous.ModTime().Equal(info.ModTime()) {
		return false, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(string(data)) == firefoxPort, nil
}

const firefoxPort = "2828"

func waitFirefoxPort(addr string, deadline time.Time) error {
	for {
		probe, err := net.Listen("tcp", addr)
		if err == nil {
			return probe.Close()
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("Firefox automation port busy: %w", err)
		}
		time.Sleep(250 * time.Millisecond)
	}
}

func connectFirefox(addr, portFile string, previous os.FileInfo, done <-chan error) (*marionette, error) {
	deadline := time.Now().Add(42 * time.Second)
	err := fmt.Errorf("waiting for a new MarionetteActivePort on port %s", firefoxPort)
	for time.Now().Before(deadline) {
		select {
		case <-done:
			return nil, fmt.Errorf("Firefox exited before handshake: %w", err)
		case <-time.After(400 * time.Millisecond):
		}
		ready, readErr := firefoxReady(portFile, previous)
		if readErr != nil {
			err = readErr
			continue
		}
		if !ready {
			continue
		}
		conn, dialErr := net.DialTimeout("tcp", addr, 300*time.Millisecond)
		if dialErr != nil {
			err = dialErr
			continue
		}
		candidate := &marionette{conn, bufio.NewReader(conn), 0}
		conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		var hello struct{ MarionetteProtocol int }
		if readErr = candidate.read(&hello); readErr != nil {
			conn.Close()
			err = fmt.Errorf("reading Firefox greeting: %w", readErr)
			continue
		}
		if hello.MarionetteProtocol != 3 {
			conn.Close()
			return nil, fmt.Errorf("unexpected Firefox protocol %d", hello.MarionetteProtocol)
		}
		return candidate, nil
	}
	return nil, fmt.Errorf("Firefox did not start: %w", err)
}

func firefoxInstallArgs(profile string, windows bool) []string {
	args := []string{"-headless", "-no-remote", "-profile", profile, "-marionette"}
	// Only the install process needs the add-on manager. Avoid starting
	// unrelated extension listeners in an existing Windows profile.
	if windows && exists(filepath.Join(profile, "extensions.json")) {
		args = append(args, "-safe-mode")
	}
	return append(args, "about:blank")
}

// Both Nimbus targeting telemetry and onboarding evaluate doesAppNeedPin.
// Only change defaults in the headless installer, never the user's prefs.js.
func firefoxInstallCommand(ctx context.Context, bin, profile string, windows bool) *exec.Cmd {
	cmd := exec.CommandContext(ctx, bin, firefoxInstallArgs(profile, windows)...)
	if windows {
		const defaults = `pref("nimbus.telemetry.targetingContextEnabled", false);
pref("browser.newtabpage.activity-stream.asrouter.providers.onboarding", "{\"id\":\"onboarding\",\"type\":\"local\",\"enabled\":false}");`
		cmd.Env = append(cmd.Environ(), "MOZ_DEFAULT_PREFS="+os.Getenv("MOZ_DEFAULT_PREFS")+"\n"+defaults)
	}
	return cmd
}

func installFirefox(bin, profile, xpi string) error {
	addr := "127.0.0.1:" + firefoxPort
	if err := waitFirefoxPort(addr, time.Now().Add(15*time.Second)); err != nil {
		return err
	}
	// A WSL localhost forwarder can accept connections before this Firefox starts.
	portFile := filepath.Join(profile, "MarionetteActivePort")
	previous, err := os.Stat(portFile)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cmd := firefoxInstallCommand(ctx, bin, profile, runtime.GOOS == "windows")
	hide(cmd)
	cmd.Stderr = os.Stderr
	var diagnostics *firefoxDiagnostics
	if runtime.GOOS == "windows" {
		diagnostics = &firefoxDiagnostics{out: os.Stderr}
		cmd.Stderr = diagnostics
		cmd.WaitDelay = 3 * time.Second
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		if diagnostics != nil {
			err = errors.Join(err, diagnostics.finish())
		}
		done <- err
	}()
	m, err := connectFirefox(addr, portFile, previous, done)
	if err != nil {
		return err
	}
	defer m.Close()
	m.SetDeadline(time.Now().Add(50 * time.Second))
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
	diagnostics.setPhase("Addon:Install")
	err = m.call("Addon:Install", map[string]any{"path": xpi, "temporary": false}, &addon)
	diagnostics.setPhase("after Addon:Install")
	if err != nil {
		err = fmt.Errorf("Firefox Addon:Install: %w", err)
	} else if addon.Value != fid {
		err = fmt.Errorf("wrong Firefox extension ID")
	}
	// Firefox 162 debounces the home cache for five seconds. Quitting
	// earlier can start its module worker during teardown instead.
	time.Sleep(firefoxSettleDelay(runtime.GOOS == "windows", err))
	diagnostics.setPhase("shutdown")
	return finishFirefox(m, done, err, 25*time.Second)
}

func firefoxSettleDelay(windows bool, installErr error) time.Duration {
	if windows && installErr == nil {
		return 6 * time.Second
	}
	return time.Second
}

func finishFirefox(m *marionette, done <-chan error, installErr error, timeout time.Duration) error {
	// An expired install deadline must not prevent the quit request.
	deadline := time.Now().Add(timeout)
	quitErr := m.SetDeadline(deadline)
	if quitErr == nil {
		quitErr = m.call("Marionette:Quit", map[string]any{"flags": []string{"eAttemptQuit"}}, nil)
	}
	if quitErr != nil {
		quitErr = fmt.Errorf("Firefox Marionette:Quit: %w", quitErr)
	}
	select {
	case exitErr := <-done:
		if exitErr != nil {
			return errors.Join(installErr, quitErr, fmt.Errorf("Firefox exit: %w", exitErr))
		}
		// Firefox can close the connection before acknowledging a clean exit.
		return installErr
	case <-time.After(time.Until(deadline)):
		return errors.Join(installErr, quitErr, fmt.Errorf("Firefox shutdown pending"))
	}
}
