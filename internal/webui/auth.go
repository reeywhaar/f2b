package webui

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"f2b/internal/app"
	"f2b/internal/reply"
)

// CookieName is the one cookie this sets: a session's, which admins.json knows by its digest.
const CookieName = "f2b_session"

// LinkPath is the page a link opens, one for every kind, so a link says nothing about which it is.
// The token is the fragment: everything after # stays in the browser, out of every access log a
// URL lands in, and the page posts it in a body.
func LinkPath(token string) string { return "/password#" + token }

// caller is who a signed-in request is: the admin, and the session's cookie and ID.
type caller struct {
	admin   Admin
	cookie  string
	session string
}

type ctxKey int

const ctxCaller ctxKey = iota

func callerOf(r *http.Request) caller {
	c, _ := r.Context().Value(ctxCaller).(caller)
	return c
}

// signedIn is the request with who sent it, when it carries a live session, and moves the
// session's end on when due. A cookie that names none is cleared.
func (s *Server) signedIn(w http.ResponseWriter, r *http.Request) (*http.Request, bool, error) {
	c, err := r.Cookie(CookieName)
	if err != nil || c.Value == "" {
		return r, false, nil
	}
	a, sess, err := s.admins.Session(c.Value, s.client(r))
	if errors.Is(err, errNoSession) {
		s.clearCookie(w)
		return r, false, nil
	}
	if err != nil {
		return r, false, err
	}
	if sess.Refresh != 0 {
		s.setCookie(w, c.Value, sess.Refresh)
	}
	if sv, ok := w.(*served); ok {
		sv.admin = a.Name
	}
	return r.WithContext(context.WithValue(r.Context(), ctxCaller, caller{admin: a, cookie: c.Value, session: sess.ID})), true, nil
}

// requireSession admits a request that carries a live session, and nothing else.
//
// Never a redirect: a 302 to an HTML page is the least useful thing a fetch can receive. The
// island reads the 401 and navigates itself.
func (s *Server) requireSession(next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r, ok, err := s.signedIn(w, r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		if !ok {
			refuse(w, r, http.StatusUnauthorized, reply.CodeUnauthenticated, "Sign in first.")
			return
		}
		next(w, r)
	})
}

func (s *Server) client(r *http.Request) Client {
	return Client{IP: s.clientIP(r), UserAgent: r.UserAgent()}
}

// fail answers a refusal the store made with what it says, and anything else as the web's own
// failure, logged.
func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	var ae *authError
	if errors.As(err, &ae) {
		refuse(w, r, ae.status, ae.code, ae.msg)
		return
	}
	s.log.Error("the admins could not be read or written", "path", r.URL.Path, "error", err.Error())
	refuse(w, r, http.StatusInternalServerError, reply.CodeInternal, "The admins file could not be read or written, so nothing changed.")
}

func (s *Server) setCookie(w http.ResponseWriter, value string, expires int64) {
	http.SetCookie(w, &http.Cookie{
		Name:     CookieName,
		Value:    value,
		Path:     "/",
		Expires:  time.Unix(expires, 0),
		HttpOnly: true,
		Secure:   s.cfg.Secure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) clearCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     CookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.cfg.Secure,
		SameSite: http.SameSiteLaxMode,
	})
}

// issue signs an admin in, in place of any session the request came with.
func (s *Server) issue(w http.ResponseWriter, r *http.Request, a Admin) error {
	if c, err := r.Cookie(CookieName); err == nil && c.Value != "" {
		if err := s.admins.End(c.Value); err != nil {
			return err
		}
	}
	token, expires, err := s.admins.Start(a.ID, s.client(r))
	if err != nil {
		return err
	}
	s.setCookie(w, token, expires)
	return nil
}

// passwordRefused is the line fail2ban bans on, for a wrong password: the address, and where it
// was tried. Never the name, which is now and then a password typed in the wrong field.
func (s *Server) passwordRefused(ip, via string) {
	s.log.Warn("password refused", "ip", ip, "via", via)
}

// login checks a name and password, and issues a cookie.
//
// Three buckets, with three jobs: the global one bounds how fast anybody guesses at all, the
// per-address one stops one caller working through a list, and the per-name one stops many
// callers working through one admin's.
func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if !reply.Decode(w, r, &req) {
		return
	}
	ip := s.clientIP(r)
	if !s.loginAll.allow("") || !s.loginIP.allow(ip) {
		reply.Refuse(w, http.StatusTooManyRequests, reply.CodeRateLimited, "Too many sign-in attempts. Wait a minute.")
		return
	}
	if !s.loginName.allow(strings.ToLower(strings.TrimSpace(req.Name))) {
		reply.Refuse(w, http.StatusTooManyRequests, reply.CodeRateLimited, "Too many sign-in attempts for that name. Wait a minute.")
		return
	}
	a, err := s.admins.Authenticate(req.Name, req.Password)
	if errors.Is(err, errRefused) {
		s.passwordRefused(ip, "sign-in")
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := s.issue(w, r, a); err != nil {
		s.fail(w, r, err)
		return
	}
	s.log.Info("signed in", "admin", a.Name, "ip", ip)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	c := callerOf(r)
	if err := s.admins.End(c.cookie); err != nil {
		s.fail(w, r, err)
		return
	}
	s.clearCookie(w)
	s.log.Info("signed out", "admin", c.admin.Name, "ip", s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) me(w http.ResponseWriter, r *http.Request) {
	reply.JSON(w, http.StatusOK, map[string]any{
		"ok": true, "version": app.Version, "label": s.cfg.Label, "admin": callerOf(r).admin,
	})
}

// changePassword replaces the signed-in admin's own password, the current one first: being signed
// in is not knowing it, and that is what keeps a borrowed browser from becoming a taken admin.
// Every other session of theirs is signed out; this one stays.
func (s *Server) changePassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Current  string `json:"current"`
		Password string `json:"password"`
	}
	if !reply.Decode(w, r, &req) {
		return
	}
	c := callerOf(r)
	if !s.loginName.allow(c.admin.Name) {
		reply.Refuse(w, http.StatusTooManyRequests, reply.CodeRateLimited, "Too many tries. Wait a minute.")
		return
	}
	if _, err := s.admins.Authenticate(c.admin.Name, req.Current); errors.Is(err, errRefused) {
		s.passwordRefused(s.clientIP(r), "current password")
		reply.Refuse(w, http.StatusBadRequest, reply.CodeInvalid, "That is not your current password.")
		return
	} else if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := s.admins.SetPassword(c.admin.ID, req.Password, c.cookie); err != nil {
		s.fail(w, r, err)
		return
	}
	s.log.Info("password changed", "admin", c.admin.Name, "ip", s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) listSessions(w http.ResponseWriter, r *http.Request) {
	c := callerOf(r)
	list, err := s.admins.Sessions(c.admin.ID, c.session)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	reply.JSON(w, http.StatusOK, map[string]any{"sessions": list})
}

// endSession signs out one of the admin's sessions, this one included.
func (s *Server) endSession(w http.ResponseWriter, r *http.Request) {
	c := callerOf(r)
	id := r.PathValue("id")
	if err := s.admins.EndSession(c.admin.ID, id); err != nil {
		s.fail(w, r, err)
		return
	}
	if id == c.session {
		// The cookie names a session that is gone: the page after is signed out already.
		s.clearCookie(w)
	}
	s.log.Info("session signed out", "admin", c.admin.Name, "session", id, "ip", s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

// endOtherSessions signs out every session of the admin's but this one.
func (s *Server) endOtherSessions(w http.ResponseWriter, r *http.Request) {
	c := callerOf(r)
	n, err := s.admins.EndOthers(c.admin.ID, c.cookie)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.log.Info("other sessions signed out", "admin", c.admin.Name, "count", n, "ip", s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) listAdmins(w http.ResponseWriter, r *http.Request) {
	admins, invitations, err := s.admins.List()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	reply.JSON(w, http.StatusOK, map[string]any{"admins": admins, "invitations": invitations})
}

// invite makes a link letting somebody in, who sets a password from it, and a name too unless
// the inviter chose one. It is in this answer and nowhere else.
func (s *Server) invite(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if r.ContentLength != 0 && !reply.Decode(w, r, &req) {
		return
	}
	c := callerOf(r)
	token, inv, err := s.admins.Invite(c.admin, req.Name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.log.Info("admin invited", "invitation", inv.ID, "name", inv.Name, "by", c.admin.Name, "ip", s.clientIP(r))
	reply.JSON(w, http.StatusCreated, map[string]any{"invitation": inv, "link": s.base(r) + LinkPath(token)})
}

// resetAdmin takes another admin's password away and answers with the link they set a new one
// from. Their own goes with the current one, at PUT /api/auth/password.
func (s *Server) resetAdmin(w http.ResponseWriter, r *http.Request) {
	c := callerOf(r)
	token, inv, err := s.admins.Reset(c.admin, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.log.Info("admin password reset", "admin", inv.Name, "by", c.admin.Name, "ip", s.clientIP(r))
	reply.JSON(w, http.StatusCreated, map[string]any{"invitation": inv, "link": s.base(r) + LinkPath(token)})
}

func (s *Server) revokeInvitation(w http.ResponseWriter, r *http.Request) {
	c := callerOf(r)
	inv, err := s.admins.Revoke(r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.log.Info("invitation revoked", "invitation", inv.ID, "kind", inv.Kind, "name", inv.Name, "by", c.admin.Name, "ip", s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) deleteAdmin(w http.ResponseWriter, r *http.Request) {
	c := callerOf(r)
	gone, err := s.admins.Delete(r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if gone.ID == c.admin.ID {
		s.clearCookie(w)
	}
	s.log.Info("admin deleted", "admin", gone.Name, "by", c.admin.Name, "ip", s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

// linkRefused is a link that works no longer, or never did: a line for fail2ban, as a wrong
// password is, since a token is one, and the same budget spent. It says whether the caller is
// over it.
func (s *Server) linkRefused(w http.ResponseWriter, r *http.Request, err error) {
	if !errors.Is(err, errLinkDead) {
		s.fail(w, r, err)
		return
	}
	ip := s.clientIP(r)
	s.log.Warn("link refused", "ip", ip)
	if !s.loginIP.allow(ip) {
		reply.Refuse(w, http.StatusTooManyRequests, reply.CodeRateLimited, "Too many links refused from here. Wait a minute.")
		return
	}
	s.fail(w, r, err)
}

// checkLink tells the page what a link is for before somebody types a password into it. A POST,
// because the token belongs in a body.
func (s *Server) checkLink(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"token"`
	}
	if !reply.Decode(w, r, &req) {
		return
	}
	v, err := s.admins.Link(req.Token)
	if err != nil {
		s.linkRefused(w, r, err)
		return
	}
	reply.JSON(w, http.StatusOK, v)
}

// useLink spends a link and signs the admin in: a sign-in form straight after would ask somebody
// to prove what they just proved.
func (s *Server) useLink(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token    string `json:"token"`
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if !reply.Decode(w, r, &req) {
		return
	}
	ip := s.clientIP(r)
	if !s.loginAll.allow("") || !s.loginIP.allow(ip) {
		reply.Refuse(w, http.StatusTooManyRequests, reply.CodeRateLimited, "Too many attempts. Wait a minute.")
		return
	}
	v, _ := s.admins.Link(req.Token)
	a, err := s.admins.UseLink(req.Token, req.Name, req.Password)
	if err != nil {
		s.linkRefused(w, r, err)
		return
	}
	if err := s.issue(w, r, a); err != nil {
		s.fail(w, r, err)
		return
	}
	s.log.Info("link used", "kind", v.Kind, "admin", a.Name, "ip", ip)
	w.WriteHeader(http.StatusNoContent)
}
