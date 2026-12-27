package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"time"
)

func findRegular() (string, error) {
	if runtime.GOOS != "windows" {
		return exec.LookPath("google-chrome")
	}
	for _, k := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
		p := filepath.Join(os.Getenv(k), "Google", "Chrome", "Application", "chrome.exe")
		if os.Getenv(k) != "" && exists(p) {
			return p, nil
		}
	}
	return "", fmt.Errorf("install Google Chrome or omit -regular")
}
func regularProfile() string {
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("LOCALAPPDATA"), "Google", "Chrome", "User Data", chromeDefaultProfile)
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "google-chrome", chromeDefaultProfile)
}
func activateRegular(bin, prefs, folder, id, expected string, auto bool) error {
	url := "chrome://extensions/"
	if id == "" {
		fmt.Println("Enable Developer mode > Load unpacked:", folder)
	} else {
		if !regexp.MustCompile("^[a-p]{32}$").MatchString(id) {
			return fmt.Errorf("invalid extension id")
		}
		if auto && !busy(bin, prefs) {
			return fmt.Errorf("waiting for Chrome to open")
		}
		js := filepath.Join(folder, "sms-update.js")
		page := filepath.Join(folder, "sms-update.html")
		if err := os.WriteFile(js, []byte("if(chrome.runtime.id==='"+id+"'&&!location.hash){location.hash='done';chrome.runtime.reload()}window.close()"), 0600); err != nil {
			return err
		}
		defer os.Remove(js)
		if err := os.WriteFile(page, []byte("<script src='sms-update.js'></script>"), 0600); err != nil {
			return err
		}
		defer os.Remove(page)
		url = "--app=chrome-extension://" + id + "/sms-update.html"
	}
	if err := launch(bin, "--profile-directory="+chromeDefaultProfile, url); err != nil {
		return err
	}
	for i := 0; i < 300; i++ {
		time.Sleep(time.Second)
		if _, v := registeredChrome(prefs, folder); v == expected {
			return nil
		}
	}
	return fmt.Errorf("Chrome activation not confirmed")
}
