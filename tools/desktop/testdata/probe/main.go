// This candidate passes staging but reports the wrong version once installed.
package main

import (
	"fmt"
	"os"
	"path/filepath"
)

func main() {
	if len(os.Args) != 2 || os.Args[1] != "-version" {
		os.Exit(1)
	}
	exe, err := os.Executable()
	if err != nil {
		panic(err)
	}
	if filepath.Base(filepath.Dir(exe)) == "upgrade" {
		fmt.Println("v1.80.1")
		return
	}
	if err := os.WriteFile(exe+".probed", []byte("v1.80.2"), 0600); err != nil {
		panic(err)
	}
	fmt.Println("v1.80.2")
}
