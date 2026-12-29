package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestQueuedRepairHonorsOptOut(t *testing.T) {
	root := t.TempDir()
	exe := filepath.Join(root, "save-my-ssd"+suffix)
	marker := filepath.Join(root, "schedule-repair.enabled")
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := checkSchedule(root, exe, true, false); err == nil || !strings.Contains(err.Error(), "missing") {
		t.Fatalf("expected missing installation, got %v", err)
	}
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	if err := checkSchedule(root, exe, true, false); err != nil {
		t.Fatal(err)
	}
}

func TestExternalBinaryCannotEnableChecksForAnotherInstallation(t *testing.T) {
	root := t.TempDir()
	exe := filepath.Join(root, "save-my-ssd"+suffix)
	if err := os.WriteFile(exe, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := checkSchedule(root, exe, true, true); err == nil || !strings.Contains(err.Error(), "installed updater") {
		t.Fatalf("expected installation mismatch, got %v", err)
	}
	if exists(filepath.Join(root, "schedule-repair.enabled")) {
		t.Fatal("unexpected opt-in")
	}
}
