package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

type helperProcess struct {
	t         *testing.T
	cmd       *exec.Cmd
	input     io.WriteCloser
	snapshots *json.Decoder
}

func startHelper(t *testing.T, stateDir, authKey string) *helperProcess {
	t.Helper()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	args := []string{"-test.run=^TestEnrollmentHelperProcess$", "--", "--state-dir", stateDir, "--hostname", "hatch-fixture"}
	if authKey != "" {
		args = append(args, "--auth-key-stdin")
	}
	cmd := exec.CommandContext(t.Context(), executable, args...)
	cmd.Env = append(os.Environ(), "HATCH_ENROLLMENT_TEST_PROCESS=1")
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	timeout := time.AfterFunc(20*time.Second, func() { _ = cmd.Process.Kill() })
	t.Cleanup(func() { timeout.Stop() })
	if authKey != "" {
		if err := json.NewEncoder(input).Encode(map[string]string{"authKey": authKey}); err != nil {
			t.Fatal(err)
		}
	}
	return &helperProcess{t, cmd, input, json.NewDecoder(output)}
}

// waitFor returns the first matching snapshot and every state seen before it.
func (h *helperProcess) waitFor(what string, matches func(snapshot) bool) (snapshot, string) {
	h.t.Helper()
	var seen bytes.Buffer
	for {
		var got snapshot
		if err := h.snapshots.Decode(&got); err != nil {
			h.t.Fatalf("helper did not report %s: %v after %s", what, err, seen.String())
		}
		if matches(got) {
			return got, seen.String()
		}
		seen.WriteString(got.State + " ")
	}
}

func (h *helperProcess) stop() {
	h.t.Helper()
	_ = h.input.Close()
	if err := h.cmd.Wait(); err != nil {
		h.t.Fatalf("helper did not shut down on stdin EOF: %v", err)
	}
}

func hasLoginURL(s snapshot) bool   { return s.State == "needs-login" && s.LoginURL != "" }
func needsApproval(s snapshot) bool { return s.State == "needs-approval" }

// startControl serves a control plane that forgets the device, as deleting it
// in the admin console does, once deleted is set.
func startControl(t *testing.T, control *testcontrol.Server) (deleted *atomic.Bool) {
	t.Helper()
	deleted = new(atomic.Bool)
	control.DERPMap = &tailcfg.DERPMap{}
	control.Logf = logger.Discard
	// Approval marks a signed-in device without needing a relay to connect to.
	control.RequireMachineAuth = true
	control.MaybeRejectRequest = testcontrol.RejectRequestForPath("/machine/map", func() (int, string, string) {
		if deleted.Load() {
			return http.StatusNotFound, "", "node not found"
		}
		return 0, "", ""
	})
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Start()
	t.Cleanup(control.HTTPTestServer.Close)
	t.Setenv("TS_CONTROL_URL", control.HTTPTestServer.URL)
	t.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")
	t.Setenv("TS_AUTHKEY", "")
	t.Setenv("TS_AUTH_KEY", "")
	return deleted
}

func TestRestartKeepsDeviceAndDeletionOffersSignIn(t *testing.T) {
	control := &testcontrol.Server{RequireAuth: true}
	deleted := startControl(t, control)
	stateDir := t.TempDir()

	helper := startHelper(t, stateDir, "")
	signIn, _ := helper.waitFor("a sign-in link", hasLoginURL)
	if !control.CompleteAuth(signIn.LoginURL) {
		t.Fatal("sign-in link was not issued by the control plane")
	}
	helper.waitFor("a signed-in device", needsApproval)
	helper.stop()
	enrolled := control.AllNodes()

	helper = startHelper(t, stateDir, "")
	if _, seen := helper.waitFor("the enrolled device", needsApproval); strings.Contains(seen, "needs-login") {
		t.Fatalf("restart asked for a new sign-in: %s", seen)
	}
	helper.stop()
	if nodes := control.AllNodes(); len(nodes) != 1 || nodes[0].Key != enrolled[0].Key || nodes[0].Machine != enrolled[0].Machine {
		t.Fatal("restart changed the device identity")
	}

	deleted.Store(true)
	helper = startHelper(t, stateDir, "")
	signIn, _ = helper.waitFor("a sign-in link for the deleted device", hasLoginURL)
	deleted.Store(false)
	if !control.CompleteAuth(signIn.LoginURL) {
		t.Fatal("new sign-in link was not issued by the control plane")
	}
	helper.waitFor("the device signed in again", needsApproval)
	helper.stop()
}

func TestDeletedDeviceWithAuthKeyReportsHowToRecover(t *testing.T) {
	deleted := startControl(t, &testcontrol.Server{RequireAuthKey: "accepted-fixture-key"})
	stateDir := t.TempDir()

	helper := startHelper(t, stateDir, "accepted-fixture-key")
	helper.waitFor("a signed-in device", needsApproval)
	helper.stop()

	deleted.Store(true)
	helper = startHelper(t, stateDir, "accepted-fixture-key")
	got, _ := helper.waitFor("an error", func(s snapshot) bool { return s.State != "starting" })
	if got.State != "error" || got.Code != "tailscale.status.signedOut" || got.LoginURL != "" || !strings.Contains(got.Message, "Reconnect") {
		t.Fatalf("deleted device did not explain how to recover: %+v", got)
	}
	helper.stop()
}

// Tailscale confirms a sign-in before it sends the network map. Asking for
// another sign-in in between would replace the key the user just approved.
func TestCompletedSignInIsNotRequestedAgain(t *testing.T) {
	startControl(t, &testcontrol.Server{RequireAuthKey: "accepted-fixture-key"})
	stateDir := t.TempDir()
	helper := startHelper(t, stateDir, "accepted-fixture-key")
	helper.waitFor("a signed-in device", needsApproval)
	helper.stop()

	// A control plane that no longer knows the device sends the link itself.
	control := &testcontrol.Server{RequireAuth: true, HoldMapRequest: func(*tailcfg.MapRequest) func() {
		time.Sleep(5 * time.Second)
		return nil
	}}
	startControl(t, control)
	helper = startHelper(t, stateDir, "")
	signIn, _ := helper.waitFor("a sign-in link", hasLoginURL)
	if !control.CompleteAuth(signIn.LoginURL) {
		t.Fatal("sign-in link was not issued by the control plane")
	}
	got, _ := helper.waitFor("the device signed in again", func(s snapshot) bool {
		return needsApproval(s) || hasLoginURL(s) && s.LoginURL != signIn.LoginURL
	})
	if !needsApproval(got) {
		t.Fatal("a completed sign-in was followed by another sign-in link")
	}
	helper.stop()
}
