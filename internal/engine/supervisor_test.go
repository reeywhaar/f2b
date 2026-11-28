package engine

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"f2b/internal/f2bsock"
)

func TestOutputIsReadToItsEndWhateverALineHolds(t *testing.T) {
	l, err := OpenLines("", nil)
	if err != nil {
		t.Fatal(err)
	}
	in := "first\n" + strings.Repeat("x", 2<<20) + "\n" + strings.Repeat("\x00", 3<<20) + "odd\n" + "after\n"
	r := strings.NewReader(in)
	l.Feed(r)
	if r.Len() != 0 {
		t.Fatalf("%d bytes left unread", r.Len())
	}
	lines, _, _ := l.Since(-1, 10)
	var got []string
	for _, line := range lines {
		got = append(got, line.Text)
	}
	if len(got) != 4 || got[0] != "first" || got[3] != "after" {
		t.Fatalf("%d lines: %.40q", len(got), got)
	}
	if long := got[1]; !strings.HasSuffix(long, "…") || len(long) > lineMax+len("…") {
		t.Fatalf("the long line is %d bytes", len(long))
	}
	if got[2] != "odd" {
		t.Fatalf("the NULs were kept: %.40q", got[2])
	}
}

// failing reads "one\n", then fails once, then has more to give.
type failing struct {
	reads int
	rest  *strings.Reader
}

func (f *failing) Read(p []byte) (int, error) {
	f.reads++
	switch f.reads {
	case 1:
		return copy(p, "one\n"), nil
	case 2:
		return 0, errors.New("the pipe hiccuped")
	}
	return f.rest.Read(p)
}

func TestAReadErrorIsSaidAndReadPast(t *testing.T) {
	l, err := OpenLines("", nil)
	if err != nil {
		t.Fatal(err)
	}
	f := &failing{rest: strings.NewReader(strings.Repeat("more\n", 1000))}
	l.Feed(f)
	if f.rest.Len() != 0 {
		t.Fatalf("%d bytes left unread after the error", f.rest.Len())
	}
	lines, _, _ := l.Since(-1, 10)
	if len(lines) != 2 || lines[0].Text != "one" || !strings.Contains(lines[1].Text, "the pipe hiccuped") {
		t.Fatalf("%v", lines)
	}
}

// pong is fail2ban's answer to ping, pickled as it sends it.
const pong = "8005950c000000000000004b008c04706f6e679486942e"

// fakeSocket stands in for fail2ban's socket: it answers every command "pong" while answering
// is set, and reads and says nothing while it is not.
func fakeSocket(t *testing.T, path string, answering *atomic.Bool) {
	t.Helper()
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	answer, _ := hex.DecodeString(pong)
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				buf := make([]byte, 4096)
				var got []byte
				for !bytes.Contains(got, []byte("<F2B_END_COMMAND>")) {
					n, err := conn.Read(buf)
					if err != nil {
						return
					}
					got = append(got, buf[:n]...)
				}
				if !answering.Load() {
					io.Copy(io.Discard, conn)
					return
				}
				conn.Write(append(answer, "<F2B_END_COMMAND>"...))
			}()
		}
	}()
}

func TestAFail2banThatStopsAnsweringIsSaidSoAndRestarted(t *testing.T) {
	dir, err := os.MkdirTemp("", "f2b")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	// The program stands in for fail2ban-client -f start: it is there until it is stopped.
	program := filepath.Join(dir, "fail2ban")
	if err := os.WriteFile(program, []byte("#!/bin/sh\necho started\nexec sleep 600\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	var answering atomic.Bool
	answering.Store(true)
	sock := filepath.Join(dir, "f.sock")
	fakeSocket(t, sock, &answering)
	client := f2bsock.New(sock)
	client.Timeout = 100 * time.Millisecond
	lines, _ := OpenLines("", nil)
	s := &Supervisor{
		Dir: dir, Prepare: func() error { return nil }, Client: client, Lines: lines,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Program: program,
		PingEvery: 50 * time.Millisecond, PingSilence: 400 * time.Millisecond,
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	until := func(what string, ok func(DaemonState) bool) DaemonState {
		t.Helper()
		for range 100 {
			if st := s.State(); ok(st) {
				return st
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatalf("waited for %s; state %+v", what, s.State())
		return DaemonState{}
	}
	first := until("running", func(st DaemonState) bool { return st.State == Running })

	answering.Store(false)
	until("not answering", func(st DaemonState) bool { return st.State == NotAnswering })
	answering.Store(true)
	until("answering again", func(st DaemonState) bool { return st.State == Running })

	answering.Store(false)
	until("not answering", func(st DaemonState) bool { return st.State == NotAnswering })
	stopped := until("restarted", func(st DaemonState) bool { return st.Restarts == 1 })
	if stopped.LastExit != errSilent.Error() {
		t.Fatalf("last exit %q", stopped.LastExit)
	}
	answering.Store(true)
	again := until("running again", func(st DaemonState) bool { return st.State == Running && st.Pid != first.Pid })
	if again.Restarts != 1 {
		t.Fatalf("%+v", again)
	}
	said, _, _ := lines.Since(-1, 100)
	var log strings.Builder
	for _, l := range said {
		log.WriteString(l.Text + "\n")
	}
	for _, want := range []string{"started", "is not answering on its socket", "answers on its socket again", "has answered nothing on its socket", "stopped (it stopped answering on its socket)"} {
		if !strings.Contains(log.String(), want) {
			t.Fatalf("the log does not say %q:\n%s", want, log.String())
		}
	}
}
