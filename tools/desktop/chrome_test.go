package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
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
