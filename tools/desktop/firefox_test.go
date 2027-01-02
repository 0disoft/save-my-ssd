package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestFirefoxShortcutDiagnostics(t *testing.T) {
	const probe = "[ERROR shell_windows::taskbar::shortcut] Error matching shortcut: Error { code: HRESULT(0x80004005), message: \"지정되지 않은 오류입니다.\" }\r\n"
	other := strings.Replace(probe, "80004005", "80070005", 1) +
		strings.Replace(probe, "shortcut]", "other]", 1) +
		"Firefox Addon:Install: failed\n" + strings.Repeat("x", 5000) + probe
	for _, chunk := range []int{1, 127, 8192} {
		var out strings.Builder
		d := firefoxDiagnostics{out: &out}
		data := []byte(probe + other + strings.Replace(probe, "\r\n", "\n", 1) + "partial")
		for len(data) > 0 {
			size := min(chunk, len(data))
			if n, err := d.Write(data[:size]); err != nil || n != size {
				t.Fatalf("write %d: %v", n, err)
			}
			data = data[size:]
		}
		if err := d.finish(); err != nil {
			t.Fatal(err)
		}
		want := other + "Firefox startup: taskbar pin check returned 0x80004005 (2 occurrences, unrelated to extension installation)\npartial"
		if out.String() != want {
			t.Fatalf("unexpected Firefox diagnostics at chunk size %d", chunk)
		}
	}
}

func TestFirefoxWindowsDiagnosticPhases(t *testing.T) {
	const featureTokenFailure = "[ERROR shell_windows::limited_access_features] Error generating feature token: NS_ERROR_FAILURE"
	var out strings.Builder
	d := firefoxDiagnostics{out: &out}
	write := func(data string) {
		t.Helper()
		for _, b := range []byte(data) {
			if _, err := d.Write([]byte{b}); err != nil {
				t.Fatal(err)
			}
		}
	}
	write(featureTokenFailure + "\r\n")
	other := strings.Replace(featureTokenFailure, "NS_ERROR_FAILURE", "NS_ERROR_UNEXPECTED", 1) + "\n" +
		workerOpenFailure + " unexpected detail\nFirefox rejected Addon:Install\n"
	write(other)
	want := featureTokenFailure + "\r\n" + other
	for _, phase := range []string{"Addon:Install", "after Addon:Install", "shutdown"} {
		d.setPhase(phase)
		write(workerOpenFailure + " \r\n")
		want += "Firefox " + phase + " [worker module open]: " + workerOpenFailure + " \r\n"
	}
	write(featureTokenFailure)
	if err := d.finish(); err != nil {
		t.Fatal(err)
	}
	if out.String() != want+featureTokenFailure {
		t.Fatalf("unexpected diagnostics: %q", out.String())
	}
}

func TestFirefoxInstallDefaults(t *testing.T) {
	const inherited = `pref("example.keep", true);`
	t.Setenv("MOZ_DEFAULT_PREFS", inherited)
	for _, windows := range []bool{false, true} {
		cmd := firefoxInstallCommand(context.Background(), "firefox", t.TempDir(), windows)
		want := "MOZ_DEFAULT_PREFS=" + inherited
		if windows {
			want += "\n" + `pref("nimbus.telemetry.targetingContextEnabled", false);
pref("browser.newtabpage.activity-stream.asrouter.providers.onboarding", "{\"id\":\"onboarding\",\"type\":\"local\",\"enabled\":false}");`
		}
		var prefs []string
		for _, entry := range cmd.Environ() {
			if strings.HasPrefix(entry, "MOZ_DEFAULT_PREFS=") {
				prefs = append(prefs, entry)
			}
		}
		if !slices.Equal(prefs, []string{want}) || os.Getenv("MOZ_DEFAULT_PREFS") != inherited {
			t.Fatalf("Windows=%t: unexpected defaults %q", windows, prefs)
		}
	}
}

func TestFirefoxSettleDelay(t *testing.T) {
	if firefoxSettleDelay(true, nil) != 6*time.Second {
		t.Fatal("Windows install must cover the five-second cache debounce")
	}
	if firefoxSettleDelay(false, nil) != time.Second || firefoxSettleDelay(true, errors.New("rejected")) != time.Second {
		t.Fatal("unexpected extra wait for Linux or failed install")
	}
}

func TestFirefoxInstallArgs(t *testing.T) {
	profile := t.TempDir()
	normal := []string{"-headless", "-no-remote", "-profile", profile, "-marionette", "about:blank"}
	if got := firefoxInstallArgs(profile, true); !slices.Equal(got, normal) {
		t.Fatalf("fresh Windows profile: %q", got)
	}
	if err := os.WriteFile(filepath.Join(profile, "extensions.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := firefoxInstallArgs(profile, false); !slices.Equal(got, normal) {
		t.Fatalf("Linux profile: %q", got)
	}
	want := []string{"-headless", "-no-remote", "-profile", profile, "-marionette", "-safe-mode", "about:blank"}
	if got := firefoxInstallArgs(profile, true); !slices.Equal(got, want) {
		t.Fatalf("existing Windows profile: %q", got)
	}
}

func TestFirefoxQuitAfterInstallTimeout(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	m := &marionette{Conn: client, reader: bufio.NewReader(client)}
	if err := client.SetDeadline(time.Now().Add(-time.Second)); err != nil {
		t.Fatal(err)
	}
	installErr := m.call("Addon:Install", nil, nil)
	if !errors.Is(installErr, os.ErrDeadlineExceeded) {
		t.Fatalf("expected expired install, got %v", installErr)
	}
	done := make(chan error, 1)
	go func() {
		peer := &marionette{Conn: server, reader: bufio.NewReader(server)}
		var request []any
		if err := peer.read(&request); err != nil {
			done <- err
			return
		}
		if len(request) != 4 || request[2] != "Marionette:Quit" {
			done <- fmt.Errorf("unexpected request %v", request)
			return
		}
		server.Close()
		done <- nil
	}()
	if err := finishFirefox(m, done, installErr, 3*time.Second); err != installErr {
		t.Fatalf("expected clean exit with original install error, got %v", err)
	}
}

func TestFirefoxPreservesInstallAndShutdownErrors(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	server.Close()
	m := &marionette{Conn: client, reader: bufio.NewReader(client)}
	installErr := errors.New("install rejected")
	exitErr := errors.New("process crashed")
	done := make(chan error, 1)
	done <- exitErr
	err := finishFirefox(m, done, installErr, time.Second)
	if !errors.Is(err, installErr) || !errors.Is(err, exitErr) || !strings.Contains(err.Error(), "Marionette:Quit") {
		t.Fatalf("lost failure context: %v", err)
	}
	err = finishFirefox(m, done, installErr, 0)
	if !errors.Is(err, installErr) || !strings.Contains(err.Error(), "shutdown pending") {
		t.Fatalf("lost install failure on timeout: %v", err)
	}
}

func TestFirefoxNeedsFreshProfilePort(t *testing.T) {
	path := filepath.Join(t.TempDir(), "MarionetteActivePort")
	if err := os.WriteFile(path, []byte("2828"), 0600); err != nil {
		t.Fatal(err)
	}
	old, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	check := func(want bool) {
		t.Helper()
		if ready, err := firefoxReady(path, old); err != nil || ready != want {
			t.Fatalf("ready=%v want=%v err=%v", ready, want, err)
		}
	}
	check(false)
	if err := os.Rename(path, path+".stale"); err != nil {
		t.Fatal(err)
	}
	check(false)
	for _, port := range []string{"", "2829", "2828"} {
		if err := os.WriteFile(path, []byte(port), 0600); err != nil {
			t.Fatal(err)
		}
		check(port == "2828")
	}
}

func TestFirefoxGreeting(t *testing.T) {
	for _, version := range []int{3, 4} {
		t.Run(fmt.Sprint(version), func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "MarionetteActivePort")
			if err := os.WriteFile(path, []byte("2828"), 0600); err != nil {
				t.Fatal(err)
			}
			ln, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer ln.Close()
			done := make(chan error)
			timer := time.AfterFunc(8*time.Second, func() { close(done) })
			defer timer.Stop()
			go func() {
				// The first TCP connection closes before sending any greeting.
				first, e := ln.Accept()
				if e != nil {
					return
				}
				first.Close()
				second, e := ln.Accept()
				if e != nil {
					return
				}
				defer second.Close()
				body := fmt.Sprintf(`{"marionetteProtocol":%d}`, version)
				fmt.Fprintf(second, "%d:%s", len(body), body)
			}()
			m, err := connectFirefox(ln.Addr().String(), path, nil, done)
			if m != nil {
				defer m.Close()
			}
			if version == 3 {
				if err != nil || m == nil {
					t.Fatalf("failed to reconnect: %v", err)
				}
			} else if m != nil || err == nil || !strings.Contains(err.Error(), "unexpected Firefox protocol 4") {
				t.Fatalf("wrong protocol result: %v", err)
			}
		})
	}
}

func TestFirefoxWaitsForBusyPort(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	addr := ln.Addr().String()
	if waitFirefoxPort(addr, time.Now()) == nil {
		t.Fatal("accepted busy port")
	}
	timer := time.AfterFunc(100*time.Millisecond, func() { ln.Close() })
	defer timer.Stop()
	if err := waitFirefoxPort(addr, time.Now().Add(4*time.Second)); err != nil {
		t.Fatal(err)
	}
}
