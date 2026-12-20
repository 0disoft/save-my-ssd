package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestFreshDesktop(t *testing.T) {
	dir := os.Getenv("SMS_TEST_RELEASE")
	if dir == "" {
		t.Skip("set SMS_TEST_RELEASE to the checked release folder for an isolated browser run")
	}
	root := t.TempDir()
	if err := prepareRuntime(root); err != nil {
		t.Fatal(err)
	}
	r := release{Tag: "v1.78.1"}
	for _, kind := range []string{"firefox.xpi", "chrome.zip"} {
		name := "save-my-ssd-1.78.1-" + kind
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(root, name), data, 0600); err != nil {
			t.Fatal(err)
		}
		r.Assets = append(r.Assets, asset{name, fmt.Sprintf("sha256:%x", sha256.Sum256(data))})
	}
	c := config{Profile: filepath.Join(root, "FirefoxProfile")}
	var err error
	if c.Chrome, err = testingChrome(root); err != nil {
		t.Fatal(err)
	}
	if c.Firefox, err = findFirefox(root); err != nil {
		t.Fatal(err)
	}
	t.Log(c.Chrome, c.Firefox)
	if err = setupFF(root, c, r, false); err != nil {
		t.Error(err)
	}
	if err = setupChrome(root, c, r, false); err != nil {
		t.Error(err)
	}
}
