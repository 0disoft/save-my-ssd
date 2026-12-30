package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

type scheduleAction string

const (
	installUpdates scheduleAction = "install"
	removeUpdates  scheduleAction = "remove"
	enableChecks   scheduleAction = "enable"
	disableChecks  scheduleAction = "disable"
	checkUpdates   scheduleAction = "check"
)

// All actions run under the installation lock. A queued check must not undo -stop.
func disableRepair(root, exe string, isolated bool) error {
	marker := filepath.Join(root, "schedule-repair.enabled")
	if err := os.Remove(marker); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return schedule(root, exe, isolated, disableChecks)
}

func checkSchedule(root, exe string, isolated, enable bool) error {
	marker := filepath.Join(root, "schedule-repair.enabled")
	if !enable && !exists(marker) {
		return nil
	}
	if !exists(exe) {
		return fmt.Errorf("installed updater missing: %s", exe)
	}
	if enable {
		self, err := os.Executable()
		if err != nil {
			return err
		}
		running, err := os.Stat(self)
		if err != nil {
			return err
		}
		if installed, err := os.Stat(exe); err != nil || !os.SameFile(running, installed) {
			return fmt.Errorf("enable schedule repair using the installed updater: %s", exe)
		}
		if err := schedule(root, exe, isolated, enableChecks); err != nil {
			return err
		}
		if err := replaceFile(marker, []byte("enabled\n"), 0600); err != nil {
			return errors.Join(err, disableRepair(root, exe, isolated))
		}
		fmt.Println("Automatic schedule repair enabled. Use -disable-repair to opt out.")
	}
	return schedule(root, exe, isolated, checkUpdates)
}

// A Windows resume can start missed tasks together regardless of trigger times.
// Use separate locks for scheduling and updating, released by the OS on exit.
func waitForPeer(root, action string, timeout time.Duration) (*os.File, error) {
	path := filepath.Join(filepath.Dir(root), "public-"+action+".lock")
	deadline := time.Now().Add(timeout)
	for {
		f, err := lockFile(path)
		if !errors.Is(err, errInstallBusy) {
			return f, err
		}
		if !time.Now().Before(deadline) {
			return nil, fmt.Errorf("waiting for peer %s: %w", action, err)
		}
		time.Sleep(250 * time.Millisecond)
	}
}
