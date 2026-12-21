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
	"runtime"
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

// A new Windows profile can take longer to publish DevToolsActivePort
// than a warm start. Keep startup separate from reload and shutdown.
const chromeStartupTimeout = 90 * time.Second

func waitChromeSettings(ctx context.Context, portFile string, done <-chan struct{}) (*websocket.Conn, error) {
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	last := "waiting for DevToolsActivePort"
	for {
		select {
		case <-done:
			return nil, fmt.Errorf("Chrome for Testing exited during startup (%s)", last)
		case <-ctx.Done():
			return nil, fmt.Errorf("Chrome for Testing startup (%s): %w", last, ctx.Err())
		case <-tick.C:
		}
		data, err := os.ReadFile(portFile)
		if err != nil {
			last = err.Error()
			continue
		}
		var port int
		if _, err = fmt.Sscanf(string(data), "%d", &port); err != nil || port < 1 || port > 65535 {
			last = "incomplete DevToolsActivePort"
			continue
		}
		addr := fmt.Sprintf("127.0.0.1:%d", port)
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, "http://"+addr+"/json/new?chrome://extensions/", nil)
		if err != nil {
			return nil, err
		}
		resp, err := client.Do(req)
		if err != nil {
			last = "opening extension settings: " + err.Error()
			continue
		}
		var p struct{ WebSocketDebuggerURL string }
		err = json.NewDecoder(resp.Body).Decode(&p)
		resp.Body.Close()
		if err != nil || !strings.HasPrefix(p.WebSocketDebuggerURL, "ws://"+addr+"/") {
			return nil, fmt.Errorf("Chrome did not open extension settings (%s)", resp.Status)
		}
		ws, _, err := websocket.DefaultDialer.DialContext(ctx, p.WebSocketDebuggerURL, nil)
		if err != nil {
			return nil, fmt.Errorf("connecting to Chrome extension settings: %w", err)
		}
		return ws, nil
	}
}

// Use a loopback DevTools connection only in the dedicated test browser.
func refreshChrome(bin, profile, folder, version string) error {
	if err := chromeSession(bin, profile, folder, version, ""); err != nil {
		return err
	}
	if runtime.GOOS != "linux" {
		return nil
	}
	// A reload can persist the new version before the next cold startup
	// rebuilds the worker registration. Exercise that startup without reloading.
	id, v := registeredChrome(filepath.Join(profile, "Default"), folder)
	if id == "" || v != version {
		return fmt.Errorf("Chrome registration changed before restart")
	}
	if busy(bin, profile) {
		return fmt.Errorf("Chrome is in use before worker verification")
	}
	return chromeSession(bin, profile, folder, version, id)
}

func chromeSession(bin, profile, folder, version, verifyID string) error {
	ctx, cancel := context.WithTimeout(context.Background(), chromeStartupTimeout+time.Minute)
	defer cancel()
	portFile := filepath.Join(profile, "DevToolsActivePort")
	if err := os.Remove(portFile); err != nil && !os.IsNotExist(err) {
		return err
	}
	args := append(chromeArgs(profile, folder), "--headless=new", "--remote-debugging-port=0", "about:blank")
	cmd := exec.CommandContext(ctx, bin, args...)
	hide(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan struct{})
	go func() {
		cmd.Wait()
		close(done)
	}()
	startup, stop := context.WithTimeout(ctx, chromeStartupTimeout)
	ws, err := waitChromeSettings(startup, portFile, done)
	stop()
	if err != nil {
		cancel()
		<-done
		return err
	}
	defer ws.Close()
	var reloadErr, workerErr error
	if verifyID != "" {
		workerErr = waitChromeWorker(ws, verifyID, time.Now().Add(20*time.Second))
	} else {
		// Chrome can replace the initial document during Runtime.evaluate. A lost
		// response must not cause an immediate shutdown before worker registration.
		reloadErr = reloadChromeExtension(ws, time.Now().Add(15*time.Second))
		for i := 0; i < 20; i++ {
			time.Sleep(time.Second)
			if _, v := registeredChrome(filepath.Join(profile, "Default"), folder); v == version {
				break
			}
		}
	}
	ws.WriteJSON(map[string]any{"id": 0, "method": "Browser.close"})
	select {
	case <-done:
	case <-time.After(12 * time.Second):
		return fmt.Errorf("Chrome shutdown pending")
	}
	if workerErr != nil {
		return workerErr
	}
	if id, v := registeredChrome(filepath.Join(profile, "Default"), folder); v != version || (verifyID != "" && id != verifyID) {
		if reloadErr != nil {
			return fmt.Errorf("Chrome worker is %q, expected %s: %w", v, version, reloadErr)
		}
		return fmt.Errorf("Chrome worker is %q, expected %s", v, version)
	}
	return nil
}

func waitChromeWorker(ws *websocket.Conn, extensionID string, deadline time.Time) error {
	prefix := "chrome-extension://" + extensionID + "/"
	ws.SetReadDeadline(deadline)
	for id := 1; time.Now().Before(deadline); id++ {
		if err := ws.WriteJSON(map[string]any{"id": id, "method": "Target.getTargets"}); err != nil {
			return err
		}
		for {
			var reply struct {
				ID     int
				Error  *struct{ Message string }
				Result struct{ TargetInfos []struct{ Type, URL string } }
			}
			if err := ws.ReadJSON(&reply); err != nil {
				return fmt.Errorf("Chrome worker startup: %w", err)
			}
			if reply.ID != id {
				continue
			}
			if reply.Error != nil {
				return fmt.Errorf("Chrome worker lookup: %s", reply.Error.Message)
			}
			for _, target := range reply.Result.TargetInfos {
				if target.Type == "service_worker" && strings.HasPrefix(target.URL, prefix) {
					return nil
				}
			}
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	return fmt.Errorf("Chrome extension worker did not start after restart")
}

func reloadChromeExtension(ws *websocket.Conn, deadline time.Time) error {
	const reload = `(()=>{
 if(document.readyState!=='complete')return 'loading';
 const get=(node,selector)=>node?.shadowRoot?.querySelector(selector);
 const manager=document.querySelector('extensions-manager');
 const dev=get(get(manager,'extensions-toolbar'),'#devMode');
 const items=get(manager,'extensions-item-list')?.shadowRoot?.querySelectorAll('extensions-item')||[];
 const item=[...items].find(el=>el.data?.name==='Save My SSD');
 if(!dev||!item)return 'waiting for extension';
 if(!dev.checked){dev.click();return 'enabling developer mode'}
 const reload=get(item,'#dev-reload-button');
 if(!reload||reload.disabled)return 'waiting for reload button';
 reload.click();
 return 'clicked'
})()`
	ws.SetReadDeadline(deadline)
	last := "waiting for extension settings"
	for id := 1; time.Now().Before(deadline); id++ {
		if err := ws.WriteJSON(map[string]any{"id": id, "method": "Runtime.evaluate", "params": map[string]any{"expression": reload, "returnByValue": true}}); err != nil {
			return err
		}
		var reply struct {
			ID    int
			Error *struct {
				Code    int
				Message string
			}
			Result struct {
				ExceptionDetails json.RawMessage
				Result           struct{ Value string }
			}
		}
		for reply.ID != id {
			if err := ws.ReadJSON(&reply); err != nil {
				return fmt.Errorf("Chrome reload (%s): %w", last, err)
			}
		}
		switch {
		case reply.Error != nil:
			if reply.Error.Code != -32000 {
				return fmt.Errorf("Chrome reload: %s", reply.Error.Message)
			}
			last = reply.Error.Message
		case len(reply.Result.ExceptionDetails) > 0:
			return fmt.Errorf("Chrome reload script failed")
		case reply.Result.Result.Value == "clicked":
			return nil
		default:
			last = reply.Result.Result.Value
		}
		time.Sleep(250 * time.Millisecond)
	}
	return fmt.Errorf("Chrome reload timed out: %s", last)
}
