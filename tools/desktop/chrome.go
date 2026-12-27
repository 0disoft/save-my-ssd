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

const chromeDefaultProfile = "Default"

type chromePaths struct {
	userData string
	folder   string
}

func chromePathsFor(root string) chromePaths {
	return chromePaths{
		userData: filepath.Join(root, "ChromeProfile"),
		folder:   filepath.Join(root, "Chrome"),
	}
}

func (paths chromePaths) preferences() string {
	return filepath.Join(paths.userData, chromeDefaultProfile)
}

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
func (paths chromePaths) refreshChrome(bin, version string) error {
	if err := paths.chromeSession(bin, version, ""); err != nil {
		return err
	}
	if runtime.GOOS != "linux" {
		return nil
	}
	// A reload can persist the new version before the next cold startup
	// rebuilds the worker registration. Exercise that startup without reloading.
	id, v := registeredChrome(paths.preferences(), paths.folder)
	if id == "" || v != version {
		return fmt.Errorf("Chrome registration changed before restart")
	}
	return paths.chromeSession(bin, version, id)
}

func (paths chromePaths) chromeSession(bin, version, verifyID string) error {
	ctx, cancel := context.WithTimeout(context.Background(), chromeStartupTimeout+time.Minute)
	defer cancel()
	portFile := filepath.Join(paths.userData, "DevToolsActivePort")
	if err := os.Remove(portFile); err != nil && !os.IsNotExist(err) {
		return err
	}
	args := append(chromeArgs(paths.userData, paths.folder), "--headless=new", "--remote-debugging-port=0", "about:blank")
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
			if _, v := registeredChrome(paths.preferences(), paths.folder); v == version {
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
	// The browser process can exit before its Linux helpers release the
	// profile. Do not hand it to the next startup while it is still busy.
	if runtime.GOOS == "linux" {
		deadline := time.Now().Add(2 * time.Second)
		for busy(bin, paths.userData) {
			if time.Now().After(deadline) {
				return fmt.Errorf("Chrome still in use after worker shutdown")
			}
			time.Sleep(50 * time.Millisecond)
		}
	}
	if id, v := registeredChrome(paths.preferences(), paths.folder); v != version || (verifyID != "" && id != verifyID) {
		if reloadErr != nil {
			return fmt.Errorf("Chrome worker is %q, expected %s: %w", v, version, reloadErr)
		}
		return fmt.Errorf("Chrome worker is %q, expected %s", v, version)
	}
	return nil
}

// A DevTools target already exists while Chrome is installing the worker.
// Closing then can leave the next launch without a persisted registration.
func waitChromeWorker(ws *websocket.Conn, extensionID string, deadline time.Time) error {
	if !time.Now().Before(deadline) {
		return context.DeadlineExceeded
	}
	prefix := "chrome-extension://" + extensionID + "/"
	ws.SetReadDeadline(deadline)
	if err := ws.WriteJSON(map[string]any{"id": 1, "method": "ServiceWorker.enable"}); err != nil {
		return err
	}
	last := "no matching worker"
	for time.Now().Before(deadline) {
		var event struct {
			ID     int
			Error  *struct{ Message string }
			Method string
			Params struct {
				Versions []struct{ ScriptURL, Status, RunningStatus string }
			}
		}
		if err := ws.ReadJSON(&event); err != nil {
			return fmt.Errorf("Chrome worker startup (%s): %w", last, err)
		}
		if event.ID == 1 && event.Error != nil {
			return fmt.Errorf("Chrome worker subscription: %s", event.Error.Message)
		}
		if event.Method != "ServiceWorker.workerVersionUpdated" {
			continue
		}
		for _, v := range event.Params.Versions {
			if !strings.HasPrefix(v.ScriptURL, prefix) {
				continue
			}
			last = v.Status + "/" + v.RunningStatus
			if v.Status == "activated" && v.RunningStatus == "running" {
				return nil
			}
		}
	}
	return fmt.Errorf("Chrome worker startup (%s): %w", last, context.DeadlineExceeded)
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
