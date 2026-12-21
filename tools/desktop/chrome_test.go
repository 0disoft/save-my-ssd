package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestChromeReloadAcrossNavigation(t *testing.T) {
	upgrader := websocket.Upgrader{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		for i, result := range []string{
			`"error":{"code":-32000,"message":"Inspected target navigated or closed"}`,
			`"result":{"result":{"value":"loading"}}`,
			`"result":{"result":{"value":"clicked"}}`,
		} {
			var request struct {
				ID     int
				Method string
			}
			if err := ws.ReadJSON(&request); err != nil {
				t.Error(err)
				return
			}
			if request.ID != i+1 || request.Method != "Runtime.evaluate" {
				t.Errorf("unexpected request: %+v", request)
				return
			}
			reply := fmt.Sprintf(`{"id":%d,%s}`, request.ID, result)
			if err := ws.WriteMessage(websocket.TextMessage, []byte(reply)); err != nil {
				t.Error(err)
				return
			}
		}
	}))
	defer server.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := reloadChromeExtension(conn, time.Now().Add(5*time.Second)); err != nil {
		t.Fatal(err)
	}
}

func TestChromeStartupWaitsForDevTools(t *testing.T) {
	upgrader := websocket.Upgrader{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/json/new":
			if r.Method != http.MethodPut || r.URL.RawQuery != "chrome://extensions/" {
				t.Errorf("unexpected request %s %s", r.Method, r.URL)
			}
			fmt.Fprintf(w, `{"webSocketDebuggerUrl":"ws://%s/page"}`, r.Host)
		case "/page":
			ws, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			ws.Close()
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	file := filepath.Join(t.TempDir(), "DevToolsActivePort")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ready := make(chan error, 1)
	go func() {
		ws, err := waitChromeSettings(ctx, file, nil)
		if ws != nil {
			ws.Close()
		}
		ready <- err
	}()
	// Simulate a partially written port file during startup.
	if err := os.WriteFile(file, nil, 0600); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-ready:
		t.Fatalf("returned before port was published: %v", err)
	case <-time.After(500 * time.Millisecond):
	}
	port := strings.TrimPrefix(server.URL, "http://127.0.0.1:")
	if err := os.WriteFile(file, []byte(port+"\n/devtools/browser/test"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := <-ready; err != nil {
		t.Fatal(err)
	}
}

func TestChromeStartupStopsOnExitOrDeadline(t *testing.T) {
	file := filepath.Join(t.TempDir(), "DevToolsActivePort")
	done := make(chan struct{})
	close(done)
	if _, err := waitChromeSettings(context.Background(), file, done); err == nil || !strings.Contains(err.Error(), "exited during startup") {
		t.Fatalf("unexpected exit error: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 0)
	defer cancel()
	if _, err := waitChromeSettings(ctx, file, nil); !errors.Is(err, context.DeadlineExceeded) || !strings.Contains(err.Error(), "DevToolsActivePort") {
		t.Fatalf("unexpected deadline error: %v", err)
	}
}

func TestChromeWorkerWaitsForMatchingExtension(t *testing.T) {
	upgrader := websocket.Upgrader{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		for id := 1; id <= 2; id++ {
			var req struct {
				ID     int
				Method string
			}
			if err := ws.ReadJSON(&req); err != nil {
				t.Error(err)
				return
			}
			if req.ID != id || req.Method != "Target.getTargets" {
				t.Errorf("unexpected request: %+v", req)
				return
			}
			if err := ws.WriteJSON(map[string]string{"method": "Target.targetCreated"}); err != nil {
				t.Error(err)
				return
			}
			targets := []map[string]string{
				{"type": "service_worker", "url": "chrome-extension://other/background.js"},
				{"type": "page", "url": "chrome-extension://expected/options.html"},
			}
			if id == 2 {
				targets = append(targets, map[string]string{"type": "service_worker", "url": "chrome-extension://expected/background.js"})
			}
			if err := ws.WriteJSON(map[string]any{"id": id, "result": map[string]any{"targetInfos": targets}}); err != nil {
				t.Error(err)
				return
			}
		}
	}))
	defer server.Close()
	ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	if err := waitChromeWorker(ws, "expected", time.Now().Add(5*time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := waitChromeWorker(ws, "expected", time.Now().Add(-time.Second)); err == nil {
		t.Fatal("expired deadline accepted")
	}
}
