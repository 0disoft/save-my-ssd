package main

import (
	"bytes"
	"fmt"
	"io"
	"regexp"
	"sync/atomic"
)

// Firefox checks taskbar pins at startup, independently of Addon:Install.
// Match the entire Rust diagnostic, including its module and HRESULT, but
// allow Windows to localize the message.
var shortcutProbe = regexp.MustCompile(`^\[ERROR shell_windows::taskbar::shortcut\] Error matching shortcut: Error \{ code: HRESULT\(0x80004005\), message: "[^"\r\n]*" \}\r?\n$`)

const featureTokenFailure = "[ERROR shell_windows::limited_access_features] Error generating feature token: NS_ERROR_FAILURE"
const workerOpenFailure = "JavaScript error: resource://gre/modules/workers/require.js, line 139: Error: :"

type firefoxDiagnostics struct {
	out    io.Writer
	line   []byte
	long   bool
	probes int
	// The command and the stderr reader run on different goroutines.
	phase atomic.Value
}

func (d *firefoxDiagnostics) setPhase(phase string) {
	if d != nil {
		d.phase.Store(phase)
	}
}

// os/exec may split one line across writes or deliver several at once.
func (d *firefoxDiagnostics) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		end := bytes.IndexByte(p, '\n') + 1
		size := end
		if size == 0 {
			size = len(p)
		}
		if d.long || len(d.line)+size > 4096 {
			if err := d.flush(); err != nil {
				return n - len(p), err
			}
			if _, err := d.out.Write(p[:size]); err != nil {
				return n - len(p), err
			}
			d.long = end == 0
		} else {
			d.line = append(d.line, p[:size]...)
			if end != 0 {
				if shortcutProbe.Match(d.line) {
					d.probes++
					d.line = d.line[:0]
				} else if err := d.flush(); err != nil {
					return n - len(p), err
				}
			}
		}
		p = p[size:]
	}
	return n, nil
}

func (d *firefoxDiagnostics) flush() error {
	if len(d.line) == 0 {
		return nil
	}
	if !d.long && d.line[len(d.line)-1] == '\n' {
		phase, _ := d.phase.Load().(string)
		if phase == "" {
			phase = "startup"
		}
		switch string(bytes.TrimRight(d.line, " \r\n")) {
		case featureTokenFailure:
			d.line = d.line[:0]
			_, err := fmt.Fprintf(d.out, "Firefox %s: Windows limited-access feature token unavailable (NS_ERROR_FAILURE)\n", phase)
			return err
		case workerOpenFailure:
			// Keep the original error. The loader alone cannot identify the worker.
			if _, err := fmt.Fprintf(d.out, "Firefox %s [worker module open]: ", phase); err != nil {
				return err
			}
		}
	}
	_, err := d.out.Write(d.line)
	d.line = d.line[:0]
	return err
}

func (d *firefoxDiagnostics) finish() error {
	if d.probes > 0 {
		if _, err := fmt.Fprintf(d.out, "Firefox startup: taskbar pin check returned 0x80004005 (%d occurrences, unrelated to extension installation)\n", d.probes); err != nil {
			return err
		}
	}
	return d.flush()
}
