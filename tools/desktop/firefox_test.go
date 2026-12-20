package main

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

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
