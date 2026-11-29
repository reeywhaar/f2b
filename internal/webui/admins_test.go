package webui

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

// tokenOf is the token at the end of a link.
func tokenOf(t *testing.T, link string) string {
	t.Helper()
	_, token, ok := strings.Cut(link, "/password#")
	if !ok || token == "" {
		t.Fatalf("not a link: %q", link)
	}
	return token
}

func decodeInto(t *testing.T, rec *httptest.ResponseRecorder, v any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), v); err != nil {
		t.Fatalf("%s: %v", rec.Body, err)
	}
}

// invite makes an invitation as the cookie's admin, for name or for one the invitee chooses.
func invite(t *testing.T, s *Server, cookie *http.Cookie, name string) (string, Invitation) {
	t.Helper()
	rec := send(s, "POST", "/api/auth/invitations", `{"name":"`+name+`"}`, cookie)
	if rec.Code != http.StatusCreated {
		t.Fatalf("inviting answered %d %s", rec.Code, rec.Body)
	}
	var out struct {
		Invitation Invitation `json:"invitation"`
		Link       string     `json:"link"`
	}
	decodeInto(t, rec, &out)
	if !strings.HasPrefix(out.Link, "https://example.com/password#") {
		t.Fatalf("the link is %q", out.Link)
	}
	return tokenOf(t, out.Link), out.Invitation
}

func adminID(t *testing.T, s *Server, name string) string {
	t.Helper()
	list, _, err := s.admins.List()
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range list {
		if a.Name == name {
			return a.ID
		}
	}
	t.Fatalf("no admin %s in %+v", name, list)
	return ""
}

func TestTheServersLinkMakesTheFirstAdminAndSignsThemIn(t *testing.T) {
	s, logs, dir := server(t)
	// A data directory nobody has signed in to yet.
	os.Remove(dir + "/admins.json")
	if can, _ := s.admins.CanSignIn(); can {
		t.Fatal("somebody can sign in to a new data directory")
	}
	token, _, err := s.admins.AdminLink()
	if err != nil {
		t.Fatal(err)
	}
	rec := send(s, "POST", "/api/auth/link/check", `{"token":"`+token+`"}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"kind":"admin","name":""`) {
		t.Fatalf("checking answered %d %s", rec.Code, rec.Body)
	}
	// A password too short leaves the link as it was.
	if rec := send(s, "POST", "/api/auth/link", `{"token":"`+token+`","name":"Ada","password":"short"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("a short password answered %d %s", rec.Code, rec.Body)
	}
	rec = send(s, "POST", "/api/auth/link", `{"token":"`+token+`","name":"Ada","password":"a long one"}`)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("using it answered %d %s", rec.Code, rec.Body)
	}
	me := send(s, "GET", "/api/auth/me", "", cookieOf(t, rec))
	if !strings.Contains(me.Body.String(), `"name":"ada"`) {
		t.Fatalf("signed in as %s", me.Body)
	}
	signInAs(t, s, "ada", "a long one")

	// Spent: refused, and a line for fail2ban.
	logs.Reset()
	if rec := send(s, "POST", "/api/auth/link/check", `{"token":"`+token+`"}`); rec.Code != http.StatusNotFound {
		t.Fatalf("a spent link answered %d", rec.Code)
	}
	if !strings.Contains(logs.String(), `"msg":"link refused","ip":"203.0.113.50"`) {
		t.Fatalf("logged %s", logs)
	}
}

func TestTheServersLinkGivesAnAdminWhoExistsTheNewPassword(t *testing.T) {
	s, _, _ := server(t)
	old := signIn(t, s)
	token, _, _ := s.admins.AdminLink()
	// A new one replaces it.
	token2, _, _ := s.admins.AdminLink()
	if _, err := s.admins.Link(token); err == nil {
		t.Fatal("the earlier link still works")
	}
	rec := send(s, "POST", "/api/auth/link", `{"token":"`+token2+`","name":"keeper","password":"forgotten no more"}`)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("answered %d %s", rec.Code, rec.Body)
	}
	if rec := send(s, "GET", "/api/auth/me", "", old); rec.Code != http.StatusUnauthorized {
		t.Fatalf("a session from before the password answered %d", rec.Code)
	}
	signInAs(t, s, keeper, "forgotten no more")
}

func TestAnInvitationLetsSomebodyInUnderANameNobodyHas(t *testing.T) {
	s, logs, _ := server(t)
	cookie := signIn(t, s)
	token, inv := invite(t, s, cookie, "")
	if inv.Kind != LinkInvitation || inv.Name != "" || inv.By != keeper || inv.Expires-inv.Created != int64(LinkLife/time.Second) {
		t.Fatalf("the invitation is %+v", inv)
	}
	if !strings.Contains(logs.String(), `"msg":"admin invited"`) || strings.Contains(logs.String(), token) {
		t.Fatalf("logged %s", logs)
	}
	rec := send(s, "GET", "/api/auth/admins", "", cookie)
	if !strings.Contains(rec.Body.String(), `"invitations":[{"id":"`+inv.ID+`"`) {
		t.Fatalf("listed %s", rec.Body)
	}
	if rec := send(s, "POST", "/api/auth/link", `{"token":"`+token+`","name":"keeper","password":"mine now"}`); rec.Code != http.StatusConflict {
		t.Fatalf("an invitation taking an admin's name answered %d %s", rec.Code, rec.Body)
	}
	if rec := send(s, "POST", "/api/auth/link", `{"token":"`+token+`","name":"bea","password":"bea's own"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("answered %d %s", rec.Code, rec.Body)
	}
	signInAs(t, s, "bea", "bea's own")
	rec = send(s, "GET", "/api/auth/admins", "", cookie)
	if !strings.Contains(rec.Body.String(), `"invitations":[]`) || !strings.Contains(rec.Body.String(), `"name":"bea"`) {
		t.Fatalf("listed %s", rec.Body)
	}
}

func TestAnInvitationMadeForANameSetsOnlyThePassword(t *testing.T) {
	s, _, _ := server(t)
	cookie := signIn(t, s)
	if rec := send(s, "POST", "/api/auth/invitations", `{"name":"Keeper"}`, cookie); rec.Code != http.StatusConflict {
		t.Fatalf("an invitation for an admin's name answered %d", rec.Code)
	}
	token, inv := invite(t, s, cookie, "Cy")
	if inv.Name != "cy" {
		t.Fatalf("the invitation is %+v", inv)
	}
	rec := send(s, "POST", "/api/auth/link/check", `{"token":"`+token+`"}`)
	if !strings.Contains(rec.Body.String(), `"kind":"invitation","name":"cy"`) {
		t.Fatalf("checking answered %s", rec.Body)
	}
	// Whatever name is sent, it is the one it was made for.
	if rec := send(s, "POST", "/api/auth/link", `{"token":"`+token+`","name":"","password":"cy's own"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("answered %d %s", rec.Code, rec.Body)
	}
	signInAs(t, s, "cy", "cy's own")
}

func TestARevokedInvitationIsADeadLink(t *testing.T) {
	s, _, _ := server(t)
	cookie := signIn(t, s)
	token, inv := invite(t, s, cookie, "")
	if rec := send(s, "DELETE", "/api/auth/invitations/"+inv.ID, "", cookie); rec.Code != http.StatusNoContent {
		t.Fatalf("revoking answered %d %s", rec.Code, rec.Body)
	}
	if rec := send(s, "POST", "/api/auth/link", `{"token":"`+token+`","name":"dee","password":"too late"}`); rec.Code != http.StatusNotFound {
		t.Fatalf("a revoked invitation answered %d", rec.Code)
	}
}

func TestAnInvitationLapsesAfterADay(t *testing.T) {
	s, _, _ := server(t)
	token, _ := invite(t, s, signIn(t, s), "")
	s.admins.now = func() time.Time { return time.Now().Add(LinkLife + time.Second) }
	if rec := send(s, "POST", "/api/auth/link/check", `{"token":"`+token+`"}`); rec.Code != http.StatusNotFound {
		t.Fatalf("a day-old invitation answered %d", rec.Code)
	}
}

func TestAResetTakesThePasswordAndSessionsAwayAndItsLinkSetsANewOne(t *testing.T) {
	s, _, _ := server(t)
	// More sign-ins from one address than the five a minute it is let have.
	s.loginIP = newLimiter(100, time.Second)
	cookie := signIn(t, s)
	token, _ := invite(t, s, cookie, "eve")
	send(s, "POST", "/api/auth/link", `{"token":"`+token+`","password":"eve's first"}`)
	eve := signInAs(t, s, "eve", "eve's first")
	id := adminID(t, s, "eve")

	if rec := send(s, "POST", "/api/auth/admins/"+adminID(t, s, keeper)+"/reset", "", cookie); rec.Code != http.StatusBadRequest {
		t.Fatalf("resetting oneself answered %d", rec.Code)
	}
	rec := send(s, "POST", "/api/auth/admins/"+id+"/reset", "", cookie)
	if rec.Code != http.StatusCreated {
		t.Fatalf("resetting answered %d %s", rec.Code, rec.Body)
	}
	var out struct {
		Invitation Invitation `json:"invitation"`
		Link       string     `json:"link"`
	}
	decodeInto(t, rec, &out)
	if out.Invitation.Kind != LinkReset || out.Invitation.Name != "eve" {
		t.Fatalf("the reset is %+v", out.Invitation)
	}
	if rec := send(s, "GET", "/api/auth/me", "", eve); rec.Code != http.StatusUnauthorized {
		t.Fatalf("eve's session answered %d", rec.Code)
	}
	if rec := send(s, "POST", "/api/auth/login", `{"name":"eve","password":"eve's first"}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("the old password answered %d", rec.Code)
	}
	reset := tokenOf(t, out.Link)
	if rec := send(s, "POST", "/api/auth/link/check", `{"token":"`+reset+`"}`); !strings.Contains(rec.Body.String(), `"kind":"reset","name":"eve"`) {
		t.Fatalf("checking answered %s", rec.Body)
	}
	if rec := send(s, "POST", "/api/auth/link", `{"token":"`+reset+`","name":"keeper","password":"eve's second"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("answered %d %s", rec.Code, rec.Body)
	}
	// The name sent was not whose password it set.
	signInAs(t, s, "eve", "eve's second")
	signIn(t, s)
}

func TestTheLastAdminWhoCanSignInStays(t *testing.T) {
	s, _, _ := server(t)
	cookie := signIn(t, s)
	self := adminID(t, s, keeper)
	rec := send(s, "DELETE", "/api/auth/admins/"+self, "", cookie)
	if rec.Code != http.StatusConflict {
		t.Fatalf("deleting the last admin answered %d", rec.Code)
	}
	// One invited, without a password yet, is no way in.
	token, _ := invite(t, s, cookie, "fay")
	if rec := send(s, "DELETE", "/api/auth/admins/"+self, "", cookie); rec.Code != http.StatusConflict {
		t.Fatalf("deleting the last admin with an invitation out answered %d", rec.Code)
	}
	send(s, "POST", "/api/auth/link", `{"token":"`+token+`","password":"fay's own"}`)
	fay := signInAs(t, s, "fay", "fay's own")
	rec = send(s, "DELETE", "/api/auth/admins/"+self, "", fay)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("deleting another answered %d %s", rec.Code, rec.Body)
	}
	if rec := send(s, "GET", "/api/auth/me", "", cookie); rec.Code != http.StatusUnauthorized {
		t.Fatalf("a deleted admin's session answered %d", rec.Code)
	}
}

func TestDeletingAnAdminRevokesTheInvitationsTheyMade(t *testing.T) {
	s, _, _ := server(t)
	cookie := signIn(t, s)
	token, _ := invite(t, s, cookie, "gus")
	send(s, "POST", "/api/auth/link", `{"token":"`+token+`","password":"gus's own"}`)
	gus := signInAs(t, s, "gus", "gus's own")
	left, _ := invite(t, s, gus, "")
	if rec := send(s, "DELETE", "/api/auth/admins/"+adminID(t, s, "gus"), "", cookie); rec.Code != http.StatusNoContent {
		t.Fatalf("answered %d %s", rec.Code, rec.Body)
	}
	if _, err := s.admins.Link(left); err == nil {
		t.Fatal("a deleted admin's invitation still works")
	}
}

func TestChangingOnesPasswordTakesTheCurrentOneAndEndsTheOtherSessions(t *testing.T) {
	s, logs, _ := server(t)
	here, there := signIn(t, s), signIn(t, s)
	rec := send(s, "PUT", "/api/auth/password", `{"current":"wrong guess","password":"brand new one"}`, here)
	if rec.Code != http.StatusBadRequest || !strings.Contains(logs.String(), `"via":"current password"`) {
		t.Fatalf("a wrong current password answered %d, logged %s", rec.Code, logs)
	}
	rec = send(s, "PUT", "/api/auth/password", `{"current":"`+password+`","password":"brand new one"}`, here)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("answered %d %s", rec.Code, rec.Body)
	}
	if rec := send(s, "GET", "/api/auth/me", "", here); rec.Code != http.StatusOK {
		t.Fatalf("the session changing it answered %d", rec.Code)
	}
	if rec := send(s, "GET", "/api/auth/me", "", there); rec.Code != http.StatusUnauthorized {
		t.Fatalf("another session answered %d", rec.Code)
	}
	signInAs(t, s, keeper, "brand new one")
}

type sessionList struct {
	Sessions []SessionInfo `json:"sessions"`
}

func TestSessionsSayWhereEachWasLastUsedFromAndEachCanBeSignedOut(t *testing.T) {
	s, _, _ := server(t)
	req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"name":"keeper","password":"`+password+`"}`))
	req.RemoteAddr = "172.18.0.5:4000"
	req.Header.Set("X-Forwarded-For", "198.51.100.7")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1")
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	phone := cookieOf(t, rec)
	here := signIn(t, s)

	var list sessionList
	decodeInto(t, send(s, "GET", "/api/auth/sessions", "", here), &list)
	if len(list.Sessions) != 2 {
		t.Fatalf("listed %+v", list)
	}
	var other SessionInfo
	for _, x := range list.Sessions {
		if !x.Current {
			other = x
		}
	}
	if other.IP != "198.51.100.7" || other.Device != "Safari on iPhone" {
		t.Fatalf("the phone's session is %+v", other)
	}

	// Another admin's session is no such session.
	token, _ := invite(t, s, here, "hal")
	send(s, "POST", "/api/auth/link", `{"token":"`+token+`","password":"hal's own"}`)
	hal := signInAs(t, s, "hal", "hal's own")
	if rec := send(s, "DELETE", "/api/auth/sessions/"+other.ID, "", hal); rec.Code != http.StatusNotFound {
		t.Fatalf("another admin's session answered %d", rec.Code)
	}
	if rec := send(s, "DELETE", "/api/auth/sessions/"+other.ID, "", here); rec.Code != http.StatusNoContent {
		t.Fatalf("signing out the phone answered %d %s", rec.Code, rec.Body)
	}
	if rec := send(s, "GET", "/api/auth/me", "", phone); rec.Code != http.StatusUnauthorized {
		t.Fatalf("the phone's session answered %d", rec.Code)
	}
}

func TestSigningOutEverywhereElseKeepsThisSession(t *testing.T) {
	s, _, _ := server(t)
	here, there := signIn(t, s), signIn(t, s)
	if rec := send(s, "DELETE", "/api/auth/sessions", "", here); rec.Code != http.StatusNoContent {
		t.Fatalf("answered %d", rec.Code)
	}
	if rec := send(s, "GET", "/api/auth/me", "", here); rec.Code != http.StatusOK {
		t.Fatalf("this session answered %d", rec.Code)
	}
	if rec := send(s, "GET", "/api/auth/me", "", there); rec.Code != http.StatusUnauthorized {
		t.Fatalf("another session answered %d", rec.Code)
	}
}

func TestASessionNotesAnotherAddressAtOnceAndAVisitAnHourOn(t *testing.T) {
	s, _, _ := server(t)
	cookie := signIn(t, s)
	visit := func(from string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/api/auth/me", nil)
		req.RemoteAddr = "172.18.0.5:4000"
		req.Header.Set("X-Forwarded-For", from)
		req.AddCookie(cookie)
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		return rec
	}
	if rec := visit("203.0.113.50"); len(rec.Result().Cookies()) != 0 {
		t.Fatal("a visit straight after signing in set the cookie again")
	}
	visit("192.0.2.33")
	list, err := s.admins.Sessions(adminID(t, s, keeper), "")
	if err != nil || len(list) != 1 || list[0].IP != "192.0.2.33" {
		t.Fatalf("listed %+v %v", list, err)
	}
	s.admins.now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	if rec := visit("203.0.113.50"); len(rec.Result().Cookies()) != 1 {
		t.Fatal("a visit two hours on did not move the cookie's end on")
	}
}

func TestAnotherWriterOfTheFileIsReadAgain(t *testing.T) {
	s, _, dir := server(t)
	cookie := signIn(t, s)
	// `f2b admin invite` in a shell beside the running web.
	shell, err := OpenAdmins(dir + "/admins.json")
	if err != nil {
		t.Fatal(err)
	}
	defer shell.Close()
	token, _, err := shell.Invite(Admin{}, "ivy")
	if err != nil {
		t.Fatal(err)
	}
	if rec := send(s, "POST", "/api/auth/link", `{"token":"`+token+`","password":"ivy's own"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("the web did not see the shell's invitation: %d %s", rec.Code, rec.Body)
	}
	// And the shell, the web's sessions: nothing either wrote was lost.
	if rec := send(s, "GET", "/api/auth/me", "", cookie); rec.Code != http.StatusOK {
		t.Fatalf("a session from before answered %d", rec.Code)
	}
	if _, _, err := shell.ResetNamed("ivy"); err != nil {
		t.Fatal(err)
	}
	if rec := send(s, "POST", "/api/auth/login", `{"name":"ivy","password":"ivy's own"}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("the web did not see the shell's reset: %d", rec.Code)
	}
}

func TestANameIsSomethingToTypeAndAPasswordFitsBcrypt(t *testing.T) {
	for _, name := range []string{"", " ", "-x", "a b", "ä", strings.Repeat("a", 65), "x@example.com"} {
		if _, err := adminName(name); err == nil {
			t.Errorf("%q was taken as a name", name)
		}
	}
	if n, err := adminName("  Ops.Team_2 "); err != nil || n != "ops.team_2" {
		t.Errorf("got %q %v", n, err)
	}
	if _, err := hashPassword(strings.Repeat("x", 73)); err == nil {
		t.Error("a password bcrypt would cut was taken")
	}
	if _, err := hashPassword("seven77"); err == nil {
		t.Error("a password of seven was taken")
	}
}

func TestSignInsAreLimitedByName(t *testing.T) {
	s, _, _ := server(t)
	for i := range 5 {
		req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"name":"keeper","password":"guess guess"}`))
		req.RemoteAddr = "172.18.0.5:4000"
		req.Header.Set("X-Forwarded-For", "198.51.100."+string(rune('1'+i)))
		req.Header.Set("Content-Type", "application/json")
		s.ServeHTTP(httptest.NewRecorder(), req)
	}
	req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"name":"keeper","password":"`+password+`"}`))
	req.RemoteAddr = "172.18.0.5:4000"
	req.Header.Set("X-Forwarded-For", "198.51.100.200")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("a sixth try at one name from a sixth address answered %d", rec.Code)
	}
}

func TestTheDemoAdminIsMadeOnlyWhenNobodyCanSignIn(t *testing.T) {
	s, _, _ := server(t)
	if made, err := s.admins.Seed("demo", "demodemo"); err != nil || made {
		t.Fatalf("seeded beside an admin: %v %v", made, err)
	}
}

func TestALinksPageIsServedSignedInOrOut(t *testing.T) {
	s, _, _ := server(t)
	for _, cookie := range []*http.Cookie{nil, signIn(t, s)} {
		var rec *httptest.ResponseRecorder
		if cookie == nil {
			rec = send(s, "GET", "/password", "")
		} else {
			rec = send(s, "GET", "/password", "", cookie)
		}
		if rec.Code != http.StatusOK || rec.Body.String() != "login" {
			t.Fatalf("signed in %v: answered %d %s", cookie != nil, rec.Code, rec.Body)
		}
	}
}
