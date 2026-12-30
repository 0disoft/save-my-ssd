package main

import (
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestWindowsPeerGap(t *testing.T) {
	err := powershell(peerGapScript + `
 $at=[DateTimeOffset]'2026-12-31T00:00:00+09:00'
 if((Get-PeerGap $at) -ne 900){throw 'missing peer'}
 $peerClock=@{StartBoundary='2026-12-30T15:00:00Z'}
 foreach($delta in -3601,-1800,-179,-1,0,1,179,180,900,1620,1621,1799,1800,3601){
   $candidate=$at.AddSeconds($delta)
   $gap=Get-PeerGap $candidate
   if($gap -lt -900 -or $gap -ge 900 -or (($delta-$gap) % 1800) -ne 0){throw "bad phase $delta"}
   if([Math]::Abs($gap) -lt 180){$candidate=$candidate.AddSeconds(180-$gap)}
   if([Math]::Abs((Get-PeerGap $candidate)) -lt 180){throw "overlap $delta"}
 }`)
	if err != nil {
		t.Fatal(err)
	}
}

func TestPublicPeerLock(t *testing.T) {
	parent := t.TempDir()
	a, b := filepath.Join(parent, "Public"), filepath.Join(parent, "Public-isolated")
	first, err := waitForPeer(a, "update", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	if f, err := waitForPeer(b, "update", 0); !errors.Is(err, errInstallBusy) {
		if f != nil {
			f.Close()
		}
		t.Fatalf("expected contention: %v", err)
	}
	check, err := waitForPeer(b, "schedule", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer check.Close()
	time.AfterFunc(100*time.Millisecond, func() { first.Close() })
	next, err := waitForPeer(b, "update", 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	next.Close()
}
