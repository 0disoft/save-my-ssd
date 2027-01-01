package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestInstallLockCrash(t *testing.T) {
	const helper = "SMS_TEST_LOCK_HOLDER"
	if root := os.Getenv(helper); root != "" {
		lock, err := acquireInstallLock(root)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Close()
		fmt.Println("locked")
		time.Sleep(time.Minute)
		return
	}
	root := t.TempDir()
	// A crash in the old updater left an empty, freshly created directory.
	dir := filepath.Join(root, "install.lock")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestInstallLockCrash$")
	cmd.Env = append(os.Environ(), helper+"="+root)
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			cmd.Process.Kill()
			cmd.Wait()
		}
	}()
	if line, err := bufio.NewReader(out).ReadString('\n'); err != nil || line != "locked\n" {
		t.Fatalf("holder did not acquire legacy lock: %q %v", line, err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(dir, old, old); err != nil {
		t.Fatal(err)
	}
	if lock, err := acquireInstallLock(root); !errors.Is(err, errInstallBusy) {
		if lock != nil {
			lock.Close()
		}
		t.Fatalf("live holder must exclude other processes even after an hour: %v", err)
	}
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err == nil || ctx.Err() != nil {
		t.Fatalf("expected forced exit: %v, context %v", err, ctx.Err())
	}
	start := time.Now()
	lock, err := acquireInstallLock(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("first attempt after forced exit: %s", time.Since(start))
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
	lock, err = acquireInstallLock(root)
	if err != nil {
		t.Fatal(err)
	}
	lock.Close()
}

func TestStopRespectsInstallLock(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("LOCALAPPDATA", home)
	// Even if the lock check regresses, never invoke the real scheduler.
	t.Setenv("PATH", home)
	root := filepath.Join(home, ".local", "share", "save-my-ssd")
	if runtime.GOOS == "windows" {
		root = filepath.Join(home, "SaveMySSD", "Public")
	}
	lock, err := acquireInstallLock(root)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	args, flags := os.Args, flag.CommandLine
	defer func() { os.Args, flag.CommandLine = args, flags }()
	for _, extra := range [][]string{nil, {"-open", "chrome"}} {
		os.Args = append([]string{args[0], "-stop"}, extra...)
		flag.CommandLine = flag.NewFlagSet(args[0], flag.ContinueOnError)
		if err := run(); !errors.Is(err, errInstallBusy) {
			t.Fatalf("%v: expected busy installer, got %v", os.Args, err)
		}
	}
}

func TestScheduledLockContention(t *testing.T) {
	root := t.TempDir()
	first, err := acquireInstallLock(root)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	acquire := func() (*os.File, error) { return acquireInstallLock(root) }
	if f, err := waitForLock("installation", 0, acquire); f != nil || !errors.Is(err, errInstallBusy) {
		t.Fatalf("expected busy timeout, got %v %v", f, err)
	}
	attempts := 0
	next, err := waitForLock("installation", 3*time.Second, func() (*os.File, error) {
		attempts++
		f, err := acquire()
		if attempts == 1 {
			if !errors.Is(err, errInstallBusy) {
				t.Fatalf("expected real contention, got %v", err)
			}
			if err := first.Close(); err != nil {
				t.Fatal(err)
			}
		}
		return f, err
	})
	if err != nil {
		t.Fatal(err)
	}
	defer next.Close()
	if attempts != 2 {
		t.Fatalf("expected exactly one retry, got %d attempts", attempts)
	}
	if f, err := acquire(); f != nil || !errors.Is(err, errInstallBusy) {
		t.Fatalf("second owner lost exclusivity: %v %v", f, err)
	}
}

func TestInstallLockPathError(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "install.lock"), []byte("unexpected"), 0600); err != nil {
		t.Fatal(err)
	}
	if lock, err := acquireInstallLock(root); err == nil || errors.Is(err, errInstallBusy) {
		if lock != nil {
			lock.Close()
		}
		t.Fatalf("expected a filesystem error, got %v", err)
	}
}
