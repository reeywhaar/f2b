package webui

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/crypto/bcrypt"

	"f2b/internal/reply"
)

// Admins are who may sign in: each a name and a password, the links somebody sets one from, and
// the sessions signed in with them. All in admins.json in the data directory, where a password is
// kept as its bcrypt and a link's token and a session's cookie as their digests, so the file read
// by somebody else lets nobody in.
//
// The web writes it, and so do `f2b admin reset`, from a shell in the web's container, and the
// demo. So every change takes a lock on admins.json.lock first, and reads the file again if
// somebody else wrote it since: two writers lose nothing to each other.
type Admins struct {
	path string
	lock *os.File
	now  func() time.Time

	mu   sync.Mutex
	data adminsFile
	// seen is the file as last read or written: one that differs was written by somebody else.
	seen os.FileInfo
}

type adminsFile struct {
	Admins   []admin   `json:"admins"`
	Links    []link    `json:"links"`
	Sessions []session `json:"sessions"`
}

func (d adminsFile) clone() adminsFile {
	return adminsFile{Admins: slices.Clone(d.Admins), Links: slices.Clone(d.Links), Sessions: slices.Clone(d.Sessions)}
}

type admin struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Hash is the password's bcrypt, or "" while they have none: reset, with a link to set one
	// from, or locked out once it lapsed.
	Hash    string `json:"hash"`
	Created int64  `json:"created"`
}

// Admin is somebody who may sign in, as a request knows them.
type Admin struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// What a link does, which decides what its page asks for.
const (
	// LinkAdmin is the server's own: logged at startup when nobody can sign in, and printed by
	// `f2b admin reset`. A name and a password: a new name becomes an admin, one that exists gets
	// the password. There is one at a time.
	LinkAdmin = "admin"
	// LinkInvitation lets somebody else in, made by an admin or by `f2b admin invite`: a password,
	// and a name nobody has, which whoever made it may have chosen.
	LinkInvitation = "invitation"
	// LinkReset is for an admin whose password another took away, or `f2b admin reset` did: a
	// password.
	LinkReset = "reset"
)

type link struct {
	ID string `json:"id"`
	// Hash is a digest of its token, which is in the link alone.
	Hash string `json:"hash"`
	Kind string `json:"kind"`
	// Admin is whose password a reset sets.
	Admin string `json:"admin,omitempty"`
	// Name is the name an invitation is for, when whoever made it chose one.
	Name string `json:"name,omitempty"`
	// By is the admin who made it; one made from the command line has none.
	By      string `json:"by,omitempty"`
	Created int64  `json:"created"`
	Expires int64  `json:"expires"`
}

type session struct {
	ID string `json:"id"`
	// Hash is a digest of its cookie, which is in the browser alone.
	Hash  string `json:"hash"`
	Admin string `json:"admin"`
	// IP and UserAgent are where it was last used from.
	IP        string `json:"ip"`
	UserAgent string `json:"userAgent"`
	Created   int64  `json:"created"`
	LastSeen  int64  `json:"lastSeen"`
	Expires   int64  `json:"expires"`
}

const (
	// LinkLife is how long a link works, once.
	LinkLife = 24 * time.Hour
	// sessionLife is how long a sign-in lasts without a visit.
	sessionLife = 30 * 24 * time.Hour
	// sessionRefresh is how often a visit moves its end on and notes where it came from, so not
	// every request writes the file and sets a cookie. A visit from another address notes it at once.
	sessionRefresh = time.Hour

	userAgentMax = 400
	ipMax        = 64
	// passwordMin and passwordMax are the length of a password in bytes. bcrypt reads 72 and no
	// more, so a longer one is refused rather than signed in with by any password it starts with.
	passwordMin = 8
	passwordMax = 72
)

// bcryptCost is a var so tests can lower it: a suite that signs in dozens of times would otherwise
// spend its run in the hash it is not testing.
var bcryptCost = 12

var (
	decoyOnce sync.Once
	decoy     []byte
)

// decoyHash is what a name nobody has is checked against, so a refusal takes as long either way and
// how long it took says nothing of which names there are.
func decoyHash() []byte {
	decoyOnce.Do(func() { decoy, _ = bcrypt.GenerateFromPassword([]byte("decoy"), bcryptCost) })
	return decoy
}

// authError is a refusal the store makes, with what a request is answered with.
type authError struct {
	status int
	code   string
	msg    string
}

func (e *authError) Error() string { return e.msg }

func invalid(format string, args ...any) error {
	return &authError{http.StatusBadRequest, reply.CodeInvalid, fmt.Sprintf(format, args...)}
}

func conflict(format string, args ...any) error {
	return &authError{http.StatusConflict, reply.CodeConflict, fmt.Sprintf(format, args...)}
}

func notFound(msg string) error {
	return &authError{http.StatusNotFound, reply.CodeNotFound, msg}
}

var (
	// errRefused is a name and password that do not match, a name nobody has among them.
	errRefused = &authError{http.StatusUnauthorized, reply.CodeUnauthenticated, "That name and password do not match."}
	// errLinkDead is the one refusal for a link used, revoked, replaced, expired or never made:
	// telling them apart would tell a stranger which tokens were real.
	errLinkDead = notFound("That link has been used, revoked or has expired. Ask an admin for a new one, or, on the server, run f2b admin reset in the web's container.")
	// errNoSession is a cookie that names no live session.
	errNoSession = errors.New("no such session")
)

// namePattern keeps a name something to type at a sign-in form.
var namePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

// adminName lowercases and checks a name.
func adminName(raw string) (string, error) {
	name := strings.ToLower(strings.TrimSpace(raw))
	if !namePattern.MatchString(name) {
		return "", invalid("A name is up to 64 letters, digits, dots, dashes and underscores, starting with a letter or digit.")
	}
	return name, nil
}

func hashPassword(password string) (string, error) {
	switch {
	case len(password) < passwordMin:
		return "", invalid("A password is at least %d characters.", passwordMin)
	case len(password) > passwordMax:
		return "", invalid("A password is at most %d bytes.", passwordMax)
	}
	h, err := bcrypt.GenerateFromPassword([]byte(password), bcryptCost)
	return string(h), err
}

// OpenAdmins opens the file, which need not exist yet.
func OpenAdmins(path string) (*Admins, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("opening the admins: %w", err)
	}
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("opening the admins: %w", err)
	}
	a := &Admins{path: path, lock: lock, now: time.Now}
	if err := a.do(func(*adminsFile, int64) (bool, error) { return false, nil }); err != nil {
		lock.Close()
		return nil, err
	}
	return a, nil
}

// Close lets go of the lock file.
func (a *Admins) Close() error { return a.lock.Close() }

// do runs f on the file as it is now, under both locks, and writes what f leaves when it says it
// changed something; on an error, nothing f did is kept. Lapsed links and sessions go with any
// write.
func (a *Admins) do(f func(d *adminsFile, now int64) (bool, error)) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	fd := int(a.lock.Fd())
	if err := syscall.Flock(fd, syscall.LOCK_EX); err != nil {
		return fmt.Errorf("locking the admins: %w", err)
	}
	defer syscall.Flock(fd, syscall.LOCK_UN)
	if err := a.refresh(); err != nil {
		return err
	}
	now := a.now().Unix()
	next := a.data.clone()
	changed, err := f(&next, now)
	if err != nil || !changed {
		return err
	}
	prune(&next, now)
	if err := a.write(next); err != nil {
		return err
	}
	a.data = next
	return nil
}

// refresh reads the file again when it is not the one last read or written.
func (a *Admins) refresh() error {
	fi, err := os.Stat(a.path)
	if errors.Is(err, fs.ErrNotExist) {
		a.data, a.seen = adminsFile{}, nil
		return nil
	}
	if err != nil {
		return fmt.Errorf("reading the admins: %w", err)
	}
	if a.seen != nil && os.SameFile(fi, a.seen) && fi.ModTime().Equal(a.seen.ModTime()) && fi.Size() == a.seen.Size() {
		return nil
	}
	b, err := os.ReadFile(a.path)
	if err != nil {
		return fmt.Errorf("reading the admins: %w", err)
	}
	var d adminsFile
	if err := json.Unmarshal(b, &d); err != nil {
		return fmt.Errorf("reading the admins in %s: %w", a.path, err)
	}
	a.data, a.seen = d, fi
	return nil
}

// write puts the file on disk whole, beside it and then over it.
func (a *Admins) write(d adminsFile) error {
	b, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		return err
	}
	tmp := a.path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return fmt.Errorf("writing the admins: %w", err)
	}
	if err := os.Rename(tmp, a.path); err != nil {
		return fmt.Errorf("writing the admins: %w", err)
	}
	fi, err := os.Stat(a.path)
	if err != nil {
		return fmt.Errorf("writing the admins: %w", err)
	}
	a.seen = fi
	return nil
}

// prune drops lapsed links and sessions, and the sessions of admins no longer there.
func prune(d *adminsFile, now int64) {
	d.Links = slices.DeleteFunc(d.Links, func(l link) bool { return l.Expires <= now })
	d.Sessions = slices.DeleteFunc(d.Sessions, func(s session) bool {
		return s.Expires <= now || d.admin(s.Admin) == nil
	})
}

func (d *adminsFile) admin(id string) *admin {
	for i := range d.Admins {
		if d.Admins[i].ID == id {
			return &d.Admins[i]
		}
	}
	return nil
}

func (d *adminsFile) named(name string) *admin {
	for i := range d.Admins {
		if d.Admins[i].Name == name {
			return &d.Admins[i]
		}
	}
	return nil
}

// liveLink is the link a token is, while it works.
func (d *adminsFile) liveLink(token string, now int64) *link {
	want := digest(token)
	for i := range d.Links {
		l := &d.Links[i]
		if subtle.ConstantTimeCompare([]byte(l.Hash), []byte(want)) == 1 && l.Expires > now {
			return l
		}
	}
	return nil
}

// signsIn is how many admins have a password: the ones who can sign in.
func (d *adminsFile) signsIn() int {
	n := 0
	for _, x := range d.Admins {
		if x.Hash != "" {
			n++
		}
	}
	return n
}

// setPassword gives an admin a password, or takes it away with "", and ends their sessions but the
// one whose cookie's digest is keep, "" for none, and any reset link of theirs: a password set any
// way ends the asking for one.
func (d *adminsFile) setPassword(x *admin, hash, keep string) {
	x.Hash = hash
	d.Sessions = slices.DeleteFunc(d.Sessions, func(s session) bool { return s.Admin == x.ID && s.Hash != keep })
	d.Links = slices.DeleteFunc(d.Links, func(l link) bool { return l.Kind == LinkReset && l.Admin == x.ID })
}

// secret is 32 random bytes as base64url: a cookie, a link's token.
func secret() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// newID is what a list names a thing by, and nothing else: it opens nothing.
func newID() string {
	b := make([]byte, 8)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func digest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

// CanSignIn reports whether anybody can: an admin with a password. Nothing else decides whether
// the web logs a link at startup.
func (a *Admins) CanSignIn() (bool, error) {
	var n int
	err := a.do(func(d *adminsFile, _ int64) (bool, error) { n = d.signsIn(); return false, nil })
	return n > 0, err
}

// AdminLink makes the server's own link and returns its token, readable this once; an earlier one
// stops working.
func (a *Admins) AdminLink() (string, int64, error) {
	token := secret()
	var expires int64
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		d.Links = slices.DeleteFunc(d.Links, func(l link) bool { return l.Kind == LinkAdmin })
		expires = now + int64(LinkLife/time.Second)
		d.Links = append(d.Links, link{ID: newID(), Hash: digest(token), Kind: LinkAdmin, Created: now, Expires: expires})
		return true, nil
	})
	return token, expires, err
}

// Seed makes an admin with this password when nobody can sign in, and says whether it did: the
// demo's, so it opens with a sign-in somebody can be told.
func (a *Admins) Seed(name, password string) (bool, error) {
	name, err := adminName(name)
	if err != nil {
		return false, err
	}
	hash, err := hashPassword(password)
	if err != nil {
		return false, err
	}
	made := false
	err = a.do(func(d *adminsFile, now int64) (bool, error) {
		if d.signsIn() > 0 {
			return false, nil
		}
		if x := d.named(name); x != nil {
			d.setPassword(x, hash, "")
		} else {
			d.Admins = append(d.Admins, admin{ID: newID(), Name: name, Hash: hash, Created: now})
		}
		made = true
		return true, nil
	})
	return made, err
}

// Authenticate is the admin a name and password are, or errRefused, in the same time for a wrong
// password, a name nobody has and an admin without one.
func (a *Admins) Authenticate(name, password string) (Admin, error) {
	var x admin
	if name, err := adminName(name); err == nil {
		if err := a.do(func(d *adminsFile, _ int64) (bool, error) {
			if found := d.named(name); found != nil {
				x = *found
			}
			return false, nil
		}); err != nil {
			return Admin{}, err
		}
	}
	if x.Hash == "" {
		bcrypt.CompareHashAndPassword(decoyHash(), []byte(password))
		return Admin{}, errRefused
	}
	if bcrypt.CompareHashAndPassword([]byte(x.Hash), []byte(password)) != nil {
		return Admin{}, errRefused
	}
	return Admin{ID: x.ID, Name: x.Name}, nil
}

// LinkView is what a link's page is told before anybody types a password into it.
type LinkView struct {
	Kind string `json:"kind"`
	// Name is who it is for: a reset's admin, or the name an invitation was made for. "" when the
	// page asks for one.
	Name    string `json:"name"`
	Expires int64  `json:"expires"`
}

// Link is what a live link is for, or errLinkDead.
func (a *Admins) Link(token string) (LinkView, error) {
	var v LinkView
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		l := d.liveLink(token, now)
		if l == nil {
			return false, errLinkDead
		}
		v = LinkView{Kind: l.Kind, Name: d.linkName(*l), Expires: l.Expires}
		return false, nil
	})
	return v, err
}

// UseLink spends a link on a name and a password, and returns the admin who now has it: a new one
// from an invitation, the one a reset is for, and from the server's own, either.
//
// The name and password are checked before the link is touched, so a typo leaves it unspent, and
// it is spent in the same change as the password, so two requests racing on one link set one.
func (a *Admins) UseLink(token, name, password string) (Admin, error) {
	v, err := a.Link(token)
	if err != nil {
		return Admin{}, err
	}
	if v.Name == "" {
		if name, err = adminName(name); err != nil {
			return Admin{}, err
		}
	}
	hash, err := hashPassword(password)
	if err != nil {
		return Admin{}, err
	}
	var out Admin
	err = a.do(func(d *adminsFile, now int64) (bool, error) {
		l := d.liveLink(token, now)
		if l == nil {
			return false, errLinkDead
		}
		var x *admin
		switch l.Kind {
		case LinkReset:
			if x = d.admin(l.Admin); x == nil {
				return false, errLinkDead
			}
		case LinkInvitation:
			if l.Name != "" {
				name = l.Name
			}
			if d.named(name) != nil {
				return false, conflict("There is an admin called %s already. Choose another name.", name)
			}
		case LinkAdmin:
			x = d.named(name)
		}
		if x == nil {
			d.Admins = append(d.Admins, admin{ID: newID(), Name: name, Created: now})
			x = &d.Admins[len(d.Admins)-1]
		}
		d.setPassword(x, hash, "")
		id := l.ID
		d.Links = slices.DeleteFunc(d.Links, func(l link) bool { return l.ID == id })
		out = Admin{ID: x.ID, Name: x.Name}
		return true, nil
	})
	return out, err
}

// Invitation is a link an admin made, as the list shows it: never its token.
type Invitation struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	// Name is who it is for: a reset's admin, or the name an invitation was made for. "" when the
	// invitee chooses.
	Name string `json:"name"`
	// By is who made it, or "" from the command line or once they are gone.
	By      string `json:"by"`
	Created int64  `json:"created"`
	Expires int64  `json:"expires"`
}

func (d *adminsFile) invitation(l link) Invitation {
	v := Invitation{ID: l.ID, Kind: l.Kind, Name: d.linkName(l), Created: l.Created, Expires: l.Expires}
	if x := d.admin(l.By); x != nil {
		v.By = x.Name
	}
	return v
}

// linkName is who a link is for, when it says.
func (d *adminsFile) linkName(l link) string {
	if l.Kind == LinkReset {
		if x := d.admin(l.Admin); x != nil {
			return x.Name
		}
		return ""
	}
	return l.Name
}

// Invite makes a link letting somebody in as an admin, under name, or "" for one they choose, and
// returns its token, readable this once. by is who made it, none from the command line.
func (a *Admins) Invite(by Admin, name string) (string, Invitation, error) {
	if strings.TrimSpace(name) != "" {
		var err error
		if name, err = adminName(name); err != nil {
			return "", Invitation{}, err
		}
	} else {
		name = ""
	}
	token := secret()
	var v Invitation
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		if name != "" && d.named(name) != nil {
			return false, conflict("There is an admin called %s already.", name)
		}
		l := link{ID: newID(), Hash: digest(token), Kind: LinkInvitation, Name: name, By: by.ID, Created: now, Expires: now + int64(LinkLife/time.Second)}
		d.Links = append(d.Links, l)
		v = d.invitation(l)
		return true, nil
	})
	return token, v, err
}

// Reset takes another admin's password away, ends their sessions, and returns the token of a link
// they set a new one from, replacing an earlier one. Until it is used they are locked out, and
// after it lapses too. One's own password is changed with the current one instead.
func (a *Admins) Reset(by Admin, id string) (string, Invitation, error) {
	if id == by.ID {
		return "", Invitation{}, invalid("Your own password is changed with the current one, under Signing in.")
	}
	token := secret()
	var v Invitation
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		x := d.admin(id)
		if x == nil {
			return false, notFound("There is no such admin.")
		}
		d.setPassword(x, "", "")
		l := link{ID: newID(), Hash: digest(token), Kind: LinkReset, Admin: id, By: by.ID, Created: now, Expires: now + int64(LinkLife/time.Second)}
		d.Links = append(d.Links, l)
		v = d.invitation(l)
		return true, nil
	})
	return token, v, err
}

// ResetNamed is Reset from the command line, for an admin named there.
func (a *Admins) ResetNamed(name string) (string, Invitation, error) {
	name, err := adminName(name)
	if err != nil {
		return "", Invitation{}, err
	}
	var id string
	if err := a.do(func(d *adminsFile, _ int64) (bool, error) {
		if x := d.named(name); x != nil {
			id = x.ID
		}
		return false, nil
	}); err != nil {
		return "", Invitation{}, err
	}
	if id == "" {
		return "", Invitation{}, notFound("There is no admin called " + name + ".")
	}
	return a.Reset(Admin{}, id)
}

// Revoke ends an invitation or a reset link. Whoever a reset was for stays without a password,
// locked out, until another is made.
func (a *Admins) Revoke(id string) (Invitation, error) {
	var v Invitation
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		i := slices.IndexFunc(d.Links, func(l link) bool { return l.ID == id && l.Kind != LinkAdmin && l.Expires > now })
		if i < 0 {
			return false, notFound("There is no such invitation; it may have been used, revoked or have expired.")
		}
		v = d.invitation(d.Links[i])
		d.Links = slices.Delete(d.Links, i, i+1)
		return true, nil
	})
	return v, err
}

// AdminView is an admin as the list shows them.
type AdminView struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Created int64  `json:"created"`
	// HasPassword is false for one reset, or locked out.
	HasPassword bool `json:"hasPassword"`
	// LastSeen is when one of their sessions was last used, or 0 with none.
	LastSeen int64 `json:"lastSeen"`
}

// List is every admin, by name, and the invitations and resets that still work, newest first.
func (a *Admins) List() ([]AdminView, []Invitation, error) {
	var (
		admins      []AdminView
		invitations []Invitation
	)
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		admins = make([]AdminView, 0, len(d.Admins))
		for _, x := range d.Admins {
			v := AdminView{ID: x.ID, Name: x.Name, Created: x.Created, HasPassword: x.Hash != ""}
			for _, s := range d.Sessions {
				if s.Admin == x.ID && s.Expires > now {
					v.LastSeen = max(v.LastSeen, s.LastSeen)
				}
			}
			admins = append(admins, v)
		}
		invitations = []Invitation{}
		for _, l := range d.Links {
			if l.Kind != LinkAdmin && l.Expires > now {
				invitations = append(invitations, d.invitation(l))
			}
		}
		return false, nil
	})
	sort.Slice(admins, func(i, j int) bool { return admins[i].Name < admins[j].Name })
	sort.Slice(invitations, func(i, j int) bool { return invitations[i].Created > invitations[j].Created })
	return admins, invitations, err
}

// Delete removes an admin, their sessions, and the links they made or that were for them. The last
// admin who can sign in stays: `f2b admin reset` would let somebody back in, but a click should not
// be what makes it needed.
func (a *Admins) Delete(id string) (Admin, error) {
	var out Admin
	err := a.do(func(d *adminsFile, _ int64) (bool, error) {
		x := d.admin(id)
		if x == nil {
			return false, notFound("There is no such admin.")
		}
		if x.Hash != "" && d.signsIn() == 1 {
			return false, conflict("%s is the only admin who can sign in. Invite another first, and wait for them to set a password.", x.Name)
		}
		out = Admin{ID: x.ID, Name: x.Name}
		d.Admins = slices.DeleteFunc(d.Admins, func(y admin) bool { return y.ID == id })
		d.Sessions = slices.DeleteFunc(d.Sessions, func(s session) bool { return s.Admin == id })
		d.Links = slices.DeleteFunc(d.Links, func(l link) bool { return l.Admin == id || l.By == id })
		return true, nil
	})
	return out, err
}

// SetPassword replaces an admin's password, and ends their sessions but keep, the cookie of the
// one asking: what somebody changing a password they think was seen wants.
func (a *Admins) SetPassword(id, password, keep string) error {
	hash, err := hashPassword(password)
	if err != nil {
		return err
	}
	return a.do(func(d *adminsFile, _ int64) (bool, error) {
		x := d.admin(id)
		if x == nil {
			return false, notFound("There is no such admin.")
		}
		d.setPassword(x, hash, digest(keep))
		return true, nil
	})
}

// Client is where a request came from: what a session notes of the browser holding it.
type Client struct {
	IP        string
	UserAgent string
}

// Start signs an admin in, and returns the cookie, readable this once, and when it ends.
func (a *Admins) Start(adminID string, from Client) (string, int64, error) {
	token := secret()
	var expires int64
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		if d.admin(adminID) == nil {
			return false, notFound("There is no such admin.")
		}
		expires = now + int64(sessionLife/time.Second)
		d.Sessions = append(d.Sessions, session{
			ID: newID(), Hash: digest(token), Admin: adminID,
			IP: truncate(from.IP, ipMax), UserAgent: truncate(from.UserAgent, userAgentMax),
			Created: now, LastSeen: now, Expires: expires,
		})
		return true, nil
	})
	return token, expires, err
}

// SessionView is a session as a request knows it: when its cookie should now end, 0 when it need
// not be set again.
type SessionView struct {
	ID      string
	Refresh int64
}

// Session is the admin a cookie signs in, or errNoSession. A visit moves its end on, and notes
// where it came from, an hour after the last that did, or at once from another address.
func (a *Admins) Session(token string, from Client) (Admin, SessionView, error) {
	var (
		out Admin
		v   SessionView
	)
	want := digest(token)
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		i := slices.IndexFunc(d.Sessions, func(s session) bool {
			return subtle.ConstantTimeCompare([]byte(s.Hash), []byte(want)) == 1
		})
		if i < 0 || d.Sessions[i].Expires <= now {
			return false, errNoSession
		}
		s := &d.Sessions[i]
		x := d.admin(s.Admin)
		if x == nil {
			return false, errNoSession
		}
		out, v.ID = Admin{ID: x.ID, Name: x.Name}, s.ID
		ip := truncate(from.IP, ipMax)
		if now-s.LastSeen < int64(sessionRefresh/time.Second) && ip == s.IP {
			return false, nil
		}
		s.LastSeen, s.Expires, s.IP = now, now+int64(sessionLife/time.Second), ip
		s.UserAgent = truncate(from.UserAgent, userAgentMax)
		v.Refresh = s.Expires
		return true, nil
	})
	if err != nil && !errors.Is(err, errNoSession) && out.ID != "" {
		// Signed in, and the visit not written down: a session that may end an hour early, where
		// one refused because the disk is full would be worse.
		return out, SessionView{ID: v.ID}, nil
	}
	return out, v, err
}

// End signs a cookie's session out. One already gone is not an error: a sign-out is about what
// comes next.
func (a *Admins) End(token string) error {
	want := digest(token)
	return a.do(func(d *adminsFile, _ int64) (bool, error) {
		n := len(d.Sessions)
		d.Sessions = slices.DeleteFunc(d.Sessions, func(s session) bool { return s.Hash == want })
		return len(d.Sessions) != n, nil
	})
}

// SessionInfo is one of an admin's sessions, as their list shows it.
type SessionInfo struct {
	ID        string `json:"id"`
	Current   bool   `json:"current"`
	IP        string `json:"ip"`
	Device    string `json:"device"`
	UserAgent string `json:"userAgent"`
	Created   int64  `json:"created"`
	LastSeen  int64  `json:"lastSeen"`
	Expires   int64  `json:"expires"`
}

// Sessions are an admin's live ones, the one used last first; current is the asking one's ID.
func (a *Admins) Sessions(adminID, current string) ([]SessionInfo, error) {
	out := []SessionInfo{}
	err := a.do(func(d *adminsFile, now int64) (bool, error) {
		for _, s := range d.Sessions {
			if s.Admin != adminID || s.Expires <= now {
				continue
			}
			out = append(out, SessionInfo{
				ID: s.ID, Current: s.ID == current, IP: s.IP, Device: describeAgent(s.UserAgent),
				UserAgent: s.UserAgent, Created: s.Created, LastSeen: s.LastSeen, Expires: s.Expires,
			})
		}
		return false, nil
	})
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].LastSeen != out[j].LastSeen {
			return out[i].LastSeen > out[j].LastSeen
		}
		return out[i].Created > out[j].Created
	})
	return out, err
}

// EndSession signs out one of an admin's sessions by its ID, the asking one too. Only their own are
// looked through, so another admin's is no such session.
func (a *Admins) EndSession(adminID, id string) error {
	return a.do(func(d *adminsFile, _ int64) (bool, error) {
		i := slices.IndexFunc(d.Sessions, func(s session) bool { return s.Admin == adminID && s.ID == id })
		if i < 0 {
			return false, notFound("There is no such session; it may have been signed out already.")
		}
		d.Sessions = slices.Delete(d.Sessions, i, i+1)
		return true, nil
	})
}

// EndOthers signs an admin out everywhere but keep, the asking cookie, and says how many went.
func (a *Admins) EndOthers(adminID, keep string) (int, error) {
	want := digest(keep)
	gone := 0
	err := a.do(func(d *adminsFile, _ int64) (bool, error) {
		n := len(d.Sessions)
		d.Sessions = slices.DeleteFunc(d.Sessions, func(s session) bool { return s.Admin == adminID && s.Hash != want })
		gone = n - len(d.Sessions)
		return gone > 0, nil
	})
	return gone, err
}

// describeAgent sums up a user agent as a browser and a platform. Every browser claims to be
// several others, so the most particular claim is tried first.
func describeAgent(ua string) string {
	if ua == "" {
		return ""
	}
	pick := func(of [][2]string) string {
		for _, c := range of {
			if strings.Contains(ua, c[0]) {
				return c[1]
			}
		}
		return ""
	}
	browser := pick([][2]string{
		{"Edg/", "Edge"}, {"OPR/", "Opera"}, {"Firefox/", "Firefox"}, {"Chrome/", "Chrome"},
		{"Safari/", "Safari"}, {"curl/", "curl"},
	})
	platform := pick([][2]string{
		{"iPhone", "iPhone"}, {"iPad", "iPad"}, {"Android", "Android"}, {"Mac OS X", "a Mac"},
		{"Windows", "Windows"}, {"Linux", "Linux"},
	})
	switch {
	case browser != "" && platform != "":
		return browser + " on " + platform
	case browser != "":
		return browser
	case platform != "":
		return platform
	}
	first, _, _ := strings.Cut(ua, " ")
	first, _, _ = strings.Cut(first, "/")
	return first
}
