package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"go/version"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

type config struct {
	Chrome, Firefox, Profile string
	Regular                  bool
}

func exists(p string) bool { _, e := os.Stat(p); return e == nil }

var errInstallBusy = errors.New("another installation or update is running")

func acquireInstallLock(root string) (*os.File, error) {
	// Reuse the empty directory left by legacy builds. Ownership belongs
	// to the open file, never to the age or existence of either path.
	dir := filepath.Join(root, "install.lock")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	return lockFile(filepath.Join(dir, "owner"))
}

func flags(iso bool) string {
	if iso {
		return "-isolated"
	}
	return ""
}
func launch(bin string, args ...string) error {
	c := exec.Command(bin, args...)
	if err := c.Start(); err != nil {
		return err
	}
	return c.Process.Release()
}
func replaceFile(dst string, b []byte, perm os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(dst), "tmp-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	ce := f.Close()
	if err != nil {
		return err
	}
	if ce != nil {
		return ce
	}
	if err = os.Chmod(f.Name(), perm); err != nil {
		return err
	}
	return os.Rename(f.Name(), dst)
}
func (c config) open(root, browser string) error {
	switch browser {
	case "chrome":
		if c.Regular {
			return launch(c.Chrome)
		}
		paths := chromePathsFor(root)
		return launch(c.Chrome, chromeArgs(paths.userData, paths.folder)...)
	case "firefox":
		if c.Profile == filepath.Join(root, "FirefoxProfile") {
			return launch(c.Firefox, "-no-remote", "-profile", c.Profile)
		}
		return launch(c.Firefox)
	}
	return fmt.Errorf("unknown browser")
}
func latest() (release, error) {
	var r release
	err := fetchJSON("https://api.github.com/repos/"+repo+"/releases/latest", &r)
	if err == nil && (!stable.MatchString(r.Tag) || r.Draft || r.Prerelease) {
		err = fmt.Errorf("invalid public release")
	}
	return r, err
}
func setupFF(root string, c config, r release, auto bool) error {
	installed, err := registeredFF(c.Profile)
	if err != nil {
		return err
	}
	if installed != "" && version.Compare("go"+installed, "go"+r.Tag[1:]) >= 0 {
		fmt.Println("Firefox active", installed)
		return nil
	}
	if auto && installed == "" {
		return fmt.Errorf("Firefox extension removed; rerun setup to restore")
	}
	file, err := r.packageFile(root, "firefox.xpi")
	if err != nil {
		return err
	}
	if busy(c.Firefox, c.Profile) {
		return fmt.Errorf("close Firefox and retry; scheduled updates wait until closed")
	}
	if err = os.MkdirAll(c.Profile, 0700); err != nil {
		return err
	}
	if err = installFirefox(c.Firefox, c.Profile, file); err != nil {
		return err
	}
	active, err := registeredFF(c.Profile)
	if err != nil {
		return err
	}
	if active != r.Tag[1:] {
		return fmt.Errorf("Firefox active version %q", active)
	}
	fmt.Println("Firefox signed and active", active)
	return nil
}
func publishChromeFolder(tmp, folder, old string) error {
	err := os.Rename(tmp, folder)
	if err == nil {
		return nil
	}
	if _, statErr := os.Stat(old); os.IsNotExist(statErr) {
		return err
	}
	if restoreErr := os.Rename(old, folder); restoreErr != nil {
		return errors.Join(err, fmt.Errorf("Chrome rollback from %s failed: %w", old, restoreErr))
	}
	return err
}

func setupChrome(root string, c config, r release, auto bool) error {
	paths := chromePathsFor(root)
	folder := paths.folder
	prefs := paths.preferences()
	if c.Regular {
		prefs = regularProfile()
	}
	id, active := registeredChrome(prefs, folder)
	if c.Regular && runtime.GOOS == "windows" && id == "" {
		legacy, legacyID, worker, err := legacyChrome(root, prefs)
		if err != nil {
			return err
		}
		if legacyID != "" {
			folder, id, active = legacy, legacyID, worker
		}
	}
	expected := r.Tag[1:]
	var disk manifest
	data, _ := os.ReadFile(filepath.Join(folder, "manifest.json"))
	json.Unmarshal(data, &disk)
	if active == expected && disk.Version == expected {
		fmt.Println("Chrome active", active)
		return nil
	}
	if version.Compare("go"+disk.Version, "go"+expected) > 0 {
		return fmt.Errorf("refusing Chrome downgrade")
	}
	if !c.Regular && busy(c.Chrome, paths.userData) {
		return fmt.Errorf("close Chrome for Testing and retry; updates wait until closed")
	}
	if c.Regular && auto && id == "" {
		return fmt.Errorf("check Chrome registration")
	}
	if disk.Version != expected {
		file, err := r.packageFile(root, "chrome.zip")
		if err != nil {
			return err
		}
		tmp, err := os.MkdirTemp(root, "chrome-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmp)
		if err = unpack(file, tmp); err != nil {
			return err
		}
		old := paths.folder + ".previous"
		if exists(folder) {
			if err = os.RemoveAll(old); err != nil {
				return err
			}
			if err = os.Rename(folder, old); err != nil {
				return err
			}
		}
		if err = publishChromeFolder(tmp, folder, old); err != nil {
			return err
		}
	}
	if c.Regular {
		if err := activateRegular(c.Chrome, prefs, folder, id, expected, auto); err != nil {
			return err
		}
	} else {
		if err := paths.refreshChrome(c.Chrome, expected); err != nil {
			return err
		}
	}
	fmt.Println("Chrome worker active", expected)
	return nil
}

func (c *config) prepareBrowsers(home, root string, isolated bool) error {
	if err := prepareRuntime(root); err != nil {
		return err
	}
	var err error
	if !exists(c.Firefox) {
		c.Firefox, err = findFirefox(root)
		if err != nil {
			return err
		}
	}
	if c.Profile == "" {
		c.Profile = firefoxProfile(home, root, isolated || filepath.Dir(c.Firefox) == filepath.Join(root, "firefox"))
	}
	if c.Regular {
		c.Chrome, err = findRegular()
	} else if !exists(c.Chrome) || !busy(c.Chrome, chromePathsFor(root).userData) {
		c.Chrome, err = testingChrome(root)
	}
	return err
}

func installUpdater(root, exe string, isolated bool) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if self != exe {
		data, err := os.ReadFile(self)
		if err != nil {
			return err
		}
		if err = replaceFile(exe, data, 0700); err != nil {
			return err
		}
	}
	return integrate(root, exe, isolated, false)
}

func run() error {
	printVersion := flag.Bool("version", false, "print the desktop release tag and exit")
	iso := flag.Bool("isolated", false, "use separate Firefox and testing profiles")
	auto := flag.Bool("update", false, "check installed extensions")
	regular := flag.Bool("regular", false, "use installed Google Chrome (one manual registration)")
	noOpen := flag.Bool("no-open", false, "do not open browser windows after setup")
	unschedule := flag.Bool("stop", false, "remove update schedule and shortcuts")
	repair := flag.Bool("repair-schedule", false, "check the opted-in update schedule")
	enable := flag.Bool("enable-repair", false, "enable periodic update schedule checks")
	disable := flag.Bool("disable-repair", false, "stop schedule checks without stopping updates")
	open := flag.String("open", "", "open chrome or firefox")
	flag.Parse()
	if (*enable || *disable || *repair) && (*open != "" || *auto || *unschedule || *enable && *disable || *repair && (*enable || *disable)) {
		return errors.New("use only one schedule action, optionally with -isolated")
	}
	if *printVersion {
		fmt.Println(buildTag)
		return nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	root := filepath.Join(home, ".local", "share", "save-my-ssd")
	if runtime.GOOS == "windows" {
		root = filepath.Join(os.Getenv("LOCALAPPDATA"), "SaveMySSD", "Public")
	}
	if *iso {
		root += "-isolated"
	}
	if err = os.MkdirAll(root, 0700); err != nil {
		return err
	}
	exe := filepath.Join(root, "save-my-ssd"+suffix)
	var guard, lock *os.File
	unlock := func() {
		if lock != nil {
			lock.Close()
			lock = nil
		}
		if guard != nil {
			guard.Close()
			guard = nil
		}
	}
	defer unlock()
	// Queue scheduled work before taking the per-install lock, including missed checks after resume.
	if (*auto || *repair) && runtime.GOOS == "windows" {
		guard, err = waitForPeer(root, "update", 10*time.Minute)
		if err != nil {
			return err
		}
	}
	if *unschedule || *open == "" {
		// systemd may dispatch both timers together, including on older installations.
		if runtime.GOOS == "linux" && (*auto || *repair) && !*unschedule {
			lock, err = waitForLock("installation", 10*time.Minute, func() (*os.File, error) {
				return acquireInstallLock(root)
			})
		} else {
			lock, err = acquireInstallLock(root)
		}
		if err != nil {
			return err
		}
	}
	if *unschedule || *disable {
		if err := disableRepair(root, exe, *iso); err != nil || *disable {
			return err
		}
		return integrate(root, exe, *iso, true)
	}
	settings := filepath.Join(root, "settings.json")
	var c config
	if b, err := os.ReadFile(settings); err == nil {
		if err = json.Unmarshal(b, &c); err != nil {
			return err
		}
	} else if *auto || *open != "" || *enable || *repair {
		return err
	}
	if *enable || *repair {
		return checkSchedule(root, exe, *iso, *enable)
	}
	if *open != "" {
		if err = prepareRuntime(root); err != nil {
			return err
		}
		return c.open(root, *open)
	}
	if *auto {
		log, err := os.OpenFile(filepath.Join(root, "updates.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		os.Stdout = log
		os.Stderr = log
		fmt.Println(time.Now())
	} else {
		if c.Chrome != "" && c.Regular != *regular {
			return fmt.Errorf("use the original Chrome mode or a separate -isolated install")
		}
		c.Regular = *regular
	}
	r, err := latest()
	if err != nil {
		return err
	}
	fmt.Println("Save My SSD", r.Tag, root)
	if *auto {
		updated, err := selfUpdate(exe, r)
		if err != nil {
			return err
		}
		if updated {
			// The child must reacquire both locks before touching either browser.
			unlock()
			return restartUpdate(exe, r.Tag, *iso)
		}
	}
	if err = c.prepareBrowsers(home, root, *iso); err != nil {
		return err
	}
	fmt.Println("Firefox profile:", c.Profile)
	ffErr := setupFF(root, c, r, *auto)
	chromeErr := setupChrome(root, c, r, *auto)
	if err = errors.Join(ffErr, chromeErr); err != nil {
		return err
	}
	b, _ := json.Marshal(c)
	if err = replaceFile(settings, b, 0600); err != nil {
		return err
	}
	if *auto {
		return nil
	}
	if err = installUpdater(root, exe, *iso); err != nil {
		return err
	}
	fmt.Println("Automatic updates enabled (30 min)")
	if !*noOpen {
		if err = c.open(root, "chrome"); err != nil {
			return err
		}
		return c.open(root, "firefox")
	}
	return nil
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
