package main

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/gorilla/websocket"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

func registeredChrome(dir, folder string) (string, string) {
	for _, name := range []string{"Secure Preferences", "Preferences"} {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		var p struct {
			Extensions struct {
				Settings map[string]struct {
					Path     string
					Disabled []int                    `json:"disable_reasons"`
					Worker   struct{ Version string } `json:"service_worker_registration_info"`
				}
			}
		}
		if json.Unmarshal(b, &p) != nil {
			continue
		}
		for id, e := range p.Extensions.Settings {
			if filepath.Clean(e.Path) == folder && len(e.Disabled) == 0 {
				return id, e.Worker.Version
			}
		}
	}
	return "", ""
}
func chromeArgs(profile, folder string) []string {
	return []string{"--user-data-dir=" + profile, "--load-extension=" + folder, "--no-first-run", "--no-default-browser-check"}
}

// Use a loopback DevTools connection only in the dedicated test browser.
func refreshChrome(bin, profile, folder, version string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 75*time.Second)
	defer cancel()
	portFile := filepath.Join(profile, "DevToolsActivePort")
	os.Remove(portFile)
	args := append(chromeArgs(profile, folder), "--headless=new", "--remote-debugging-port=0", "about:blank")
	cmd := exec.CommandContext(ctx, bin, args...)
	hide(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var ws *websocket.Conn
	for i := 0; i < 90 && ws == nil; i++ {
		select {
		case <-done:
			return fmt.Errorf("close Chrome for Testing and retry")
		case <-time.After(300 * time.Millisecond):
		}
		data, err := os.ReadFile(portFile)
		if err != nil {
			continue
		}
		var port int
		if _, err = fmt.Sscanf(string(data), "%d", &port); err != nil {
			continue
		}
		req, _ := http.NewRequest("PUT", fmt.Sprintf("http://127.0.0.1:%d/json/new?chrome://extensions/", port), nil)
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		var p struct{ WebSocketDebuggerURL string }
		err = json.NewDecoder(resp.Body).Decode(&p)
		resp.Body.Close()
		if err != nil || !strings.HasPrefix(p.WebSocketDebuggerURL, fmt.Sprintf("ws://127.0.0.1:%d/", port)) {
			return fmt.Errorf("Chrome did not open extension settings (%s)", resp.Status)
		}
		ws, _, err = websocket.DefaultDialer.DialContext(ctx, p.WebSocketDebuggerURL, nil)
		if err != nil {
			return err
		}
	}
	if ws == nil {
		return fmt.Errorf("Chrome for Testing failed to initialize")
	}
	defer ws.Close()
	ws.SetReadDeadline(time.Now().Add(30 * time.Second))
	const reload = `(async()=>{
 const get=(node,selector)=>node?.shadowRoot?.querySelector(selector);
 const manager=document.querySelector('extensions-manager');
 for(let i=0;i<100;i++){
   const dev=get(get(manager,'extensions-toolbar'),'#devMode');
   const items=get(manager,'extensions-item-list')?.shadowRoot?.querySelectorAll('extensions-item')||[];
   const item=[...items].find(el=>el.data?.name==='Save My SSD');
   if(dev && item){
     if(!dev.checked){dev.click();await new Promise(r=>setTimeout(r,400))}
     const reload=get(item,'#dev-reload-button');
     if(reload){reload.click();return true}
   }
   await new Promise(r=>setTimeout(r,150))
 }
 return false
})()`
	err := ws.WriteJSON(map[string]any{"id": 1, "method": "Runtime.evaluate", "params": map[string]any{"expression": reload, "awaitPromise": true, "returnByValue": true}})
	if err != nil {
		return err
	}
	var reply struct {
		ID     int
		Result struct{ Result struct{ Value bool } }
	}
	for reply.ID != 1 {
		if err := ws.ReadJSON(&reply); err != nil {
			return err
		}
	}
	if reply.Result.Result.Value {
		for i := 0; i < 20; i++ {
			time.Sleep(time.Second)
			if _, v := registeredChrome(filepath.Join(profile, "Default"), folder); v == version {
				break
			}
		}
	}
	ws.WriteJSON(map[string]any{"id": 2, "method": "Browser.close"})
	select {
	case <-done:
	case <-time.After(12 * time.Second):
		return fmt.Errorf("Chrome shutdown pending")
	}
	if _, v := registeredChrome(filepath.Join(profile, "Default"), folder); v != version {
		return fmt.Errorf("Chrome worker is %q, expected %s", v, version)
	}
	return nil
}
