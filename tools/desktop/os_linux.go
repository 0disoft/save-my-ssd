package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

const suffix = ""

func installReplacement(exe, next, previous string) error {
	if err := os.Remove(previous); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := os.Link(exe, previous); err != nil {
		return err
	}
	return os.Rename(next, exe)
}

func restoreInstaller(exe, previous string) error {
	return os.Rename(previous, exe)
}

func lockFile(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if err == syscall.EWOULDBLOCK {
			return nil, errInstallBusy
		}
		return nil, fmt.Errorf("lock %s: %w", path, err)
	}
	return f, nil
}

func hide(*exec.Cmd) {}
func extractFirefox(root, file string) error {
	c := exec.Command("tar", "-xJf", file, "-C", root, "--no-same-owner")
	c.Stderr = os.Stderr
	return c.Run()
}
func busy(bin, profile string) bool {
	// /proc reports the executable target, while LookPath may return a symlink.
	resolved, err := filepath.EvalSymlinks(bin)
	files, _ := filepath.Glob("/proc/[0-9]*/exe")
	for _, f := range files {
		if p, readErr := os.Readlink(f); readErr == nil && (p == bin || err == nil && p == resolved) {
			return true
		}
		if b, _ := os.ReadFile(filepath.Join(filepath.Dir(f), "cmdline")); strings.Contains(string(b), profile+"\x00") {
			return true
		}
	}
	return false
}
func integrate(root, exe string, iso, remove bool) error {
	action := installUpdates
	if remove {
		action = removeUpdates
	}
	return schedule(root, exe, iso, action)
}

func schedule(root, exe string, iso bool, action scheduleAction) error {
	name := "save-my-ssd"
	title := "Save My SSD"
	if iso {
		name += "-isolated"
		title += " (Isolated)"
	}
	checker := action == enableChecks || action == disableChecks
	remove := action == removeUpdates || action == disableChecks
	arg, first, description := "-update", "OnStartupSec=2min", "Save My SSD update"
	if checker {
		name += "-schedule-check"
		arg, first, description = "-repair-schedule", "OnActiveSec=1min", "Save My SSD schedule check"
	} else if action == checkUpdates {
		first = "OnActiveSec=2min"
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	unit := filepath.Join(home, ".config", "systemd", "user")
	apps := filepath.Join(home, ".local", "share", "applications")
	for _, d := range []string{unit, apps} {
		if err := os.MkdirAll(d, 0700); err != nil {
			return err
		}
	}
	system := func(args ...string) error {
		c := exec.Command("systemctl", append([]string{"--user"}, args...)...)
		c.Stderr = os.Stderr
		return c.Run()
	}
	timer := filepath.Join(unit, name+".timer")
	service := filepath.Join(unit, name+".service")
	if action == checkUpdates && exists(timer) && exists(service) &&
		system("is-enabled", "--quiet", name+".timer") == nil &&
		system("is-active", "--quiet", name+".timer") == nil {
		return nil
	}
	if remove && (exists(timer) || exists(filepath.Join(unit, "timers.target.wants", name+".timer"))) {
		if err := system("disable", "--now", name+".timer"); err != nil {
			return err
		}
	}
	put := func(p, body string) error {
		if remove {
			err := os.Remove(p)
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		if info, err := os.Lstat(p); err == nil && !info.Mode().IsRegular() {
			return fmt.Errorf("not replacing linked or masked unit: %s", p)
		}
		return replaceFile(p, []byte(body), 0644)
	}
	cmd := fmt.Sprintf("%q %s", strings.ReplaceAll(exe, "%", "%%"), flags(iso))
	if action == installUpdates || action == removeUpdates {
		for _, b := range []string{"chrome", "firefox"} {
			if err := put(filepath.Join(apps, name+"-"+b+".desktop"), "[Desktop Entry]\nType=Application\nName="+title+" - "+b+"\nExec="+cmd+" -open "+b+"\nTerminal=false\n"); err != nil {
				return err
			}
		}
	}
	if err := put(service, "[Unit]\nDescription="+description+"\n[Service]\nType=oneshot\nTimeoutStartSec=900\nExecStart="+cmd+" "+arg+"\n"); err != nil {
		return err
	}
	if err := put(timer, "[Unit]\nDescription="+description+" timer\n[Timer]\n"+first+"\nAccuracySec=1s\nOnUnitActiveSec=30min\n[Install]\nWantedBy=timers.target\n"); err != nil {
		return err
	}
	if err := system("daemon-reload"); err != nil {
		return err
	}
	if remove {
		return nil
	}
	return system("enable", "--now", name+".timer")
}

func prepareRuntime(root string) error {
	lib := filepath.Join(root, "libraries")
	dir := filepath.Join(lib, "usr/lib/x86_64-linux-gnu")
	var pkgs []string
	for name, pkg := range map[string]string{"libnspr4.so": "libnspr4", "libnss3.so": "libnss3", "libasound.so.2": "libasound2t64"} {
		if exists("/usr/lib/x86_64-linux-gnu/"+name) || exists("/usr/lib64/"+name) || exists(filepath.Join(dir, name)) {
			continue
		}
		if _, err := exec.LookPath("apt-get"); err != nil {
			continue
		}
		if name == "libasound.so.2" && exec.Command("apt-cache", "show", pkg).Run() != nil {
			pkg = "libasound2"
		}
		pkgs = append(pkgs, pkg)
	}
	if len(pkgs) > 0 {
		tmp, err := os.MkdirTemp(root, "deps-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmp)
		fmt.Println("Fetching missing browser libraries in user directory:", pkgs)
		cmd := exec.Command("apt-get", append([]string{"download"}, pkgs...)...)
		cmd.Dir = tmp
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("browser libraries: %s", out)
		}
		files, _ := filepath.Glob(filepath.Join(tmp, "*.deb"))
		for _, file := range files {
			if err := exec.Command("dpkg-deb", "-x", file, lib).Run(); err != nil {
				return err
			}
		}
	}
	if exists(dir) {
		if prev := os.Getenv("LD_LIBRARY_PATH"); prev != "" {
			dir += ":" + prev
		}
		return os.Setenv("LD_LIBRARY_PATH", dir)
	}
	return nil
}
