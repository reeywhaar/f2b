package demo

import (
	"fmt"
	"math/rand/v2"
	"strings"
	"time"
)

// jail is one of the demo's jails: how often it bans, for how long, and what a failure in its
// log looks like.
type jail struct {
	name    string
	file    string
	filter  string
	log     string
	perDay  float64
	banTime int64
	line    func(t time.Time, ip string, r *rand.Rand) string
}

// Everything here is invented: the jails, their services, their logs and who they ban. A demo
// shaped like somebody's real configuration would show it to whoever looks at the demo.

var flavours = []string{"grape", "quince", "gooseberry", "rhubarb", "blackcurrant"}
var secrets = []string{"recipe", "recipe.bak", "grandma-notes.txt", "vault", "secret-sprinkles"}
var colours = []string{"striped", "argyle", "polka-dot", "woolly", "odd"}
var telescopes = []string{"big-eye", "squint", "old-brass"}

func jails(logs string) []jail {
	return []jail{
		{
			name: "cookie-snitches", file: "cookie-snitches.local", filter: "cookie-snitches", log: logs + "/cookie-jar.log",
			perDay: 14, banTime: 12 * 3600,
			line: func(t time.Time, ip string, r *rand.Rand) string {
				return fmt.Sprintf(`{"at":%d.%03d,"door":"back","visitor":"%s","asked":"/jar/%s","answer":"no cookies for you"}`,
					t.Unix(), r.IntN(1000), ip, secrets[r.IntN(len(secrets))])
			},
		},
		{
			name: "clock-dwarfs", file: "clock-dwarfs.local", filter: "clock-dwarfs", log: logs + "/clocktower.log",
			perDay: 9, banTime: 6 * 3600,
			line: func(t time.Time, ip string, r *rand.Rand) string {
				return fmt.Sprintf("%s tower clockwork[%d]: hands wound back %d hours by %s",
					t.Format(time.Stamp), 100+r.IntN(900), 1+r.IntN(11), ip)
			},
		},
		{
			name: "jelly-bombers", file: "jelly-bombers.local", filter: "jelly-bombers", log: logs + "/jelly-factory.log",
			perDay: 5, banTime: 2 * 86400,
			line: func(t time.Time, ip string, r *rand.Rand) string {
				return fmt.Sprintf(`{"when":"%s","level":"warn","event":"jelly bomb","thrower":"%s","flavour":"%s","splat":"window %d"}`,
					t.Format(time.RFC3339), ip, flavours[r.IntN(len(flavours))], 1+r.IntN(12))
			},
		},
		{
			name: "sock-goblins", file: "sock-goblins.local", filter: "sock-goblins", log: logs + "/laundry.log",
			perDay: 1.2, banTime: 4 * 3600,
			line: func(t time.Time, ip string, r *rand.Rand) string {
				return fmt.Sprintf("%s [drum %d] one %s sock of a pair taken by %s:%d",
					t.Format("2006-01-02 15:04:05"), 1+r.IntN(8), colours[r.IntN(len(colours))], ip, 30000+r.IntN(30000))
			},
		},
		{
			name: "moon-borrowers", file: "moon-borrowers.local", filter: "moon-borrowers", log: logs + "/observatory.log",
			perDay: 0.4, banTime: 3 * 86400,
			line: func(t time.Time, ip string, r *rand.Rand) string {
				return fmt.Sprintf(`{"t":%d,"telescope":"%s","note":"tried to borrow the moon","from":"%s"}`,
					t.Unix(), telescopes[r.IntN(len(telescopes))], ip)
			},
		},
		{
			name: "puddle-splashers", file: "puddle-splashers.local", filter: "puddle-splashers", log: logs + "/rainwatch.log",
			perDay: 0.15, banTime: 3600,
			line: func(t time.Time, ip string, r *rand.Rand) string {
				return fmt.Sprintf("%s gutter rainwatch: %s splashed puddle #%d in wellies",
					t.Format(time.Stamp), ip, 1+r.IntN(40))
			},
		},
	}
}

// configFiles are the edited configuration the demo starts with.
func configFiles(logs string) map[string]string {
	jail := func(name, comment, extra string) string {
		return comment + "[" + name + "]\nenabled  = true\nfilter   = " + name + "\n" + extra
	}
	return map[string]string{
		"settings/fail2ban.local": `# fail2ban's own settings. f2b keeps 90 days of bans unless dbpurgeage says otherwise.
[DEFAULT]
loglevel = INFO
dbpurgeage = 90d
`,
		"jails/defaults.local": `# What every jail does unless it says otherwise.
[DEFAULT]
# Never ban the lighthouse keeper.
ignoreip  = 127.0.0.1/8 ::1 198.51.100.10
bantime   = 3h
findtime  = 15m
maxretry  = 4
banaction = iptables-allports
`,
		"jails/cookie-snitches.local": jail("cookie-snitches", "# Anybody at the back door asking for the recipe.\n",
			"logpath  = "+logs+"/cookie-jar.log\nmaxretry = 3\nbantime  = 12h\n"),
		"jails/clock-dwarfs.local": jail("clock-dwarfs", "# Whoever winds the tower's hands back.\n",
			"logpath  = "+logs+"/clocktower.log\nbantime  = 6h\n"),
		"jails/jelly-bombers.local": jail("jelly-bombers", "",
			"logpath  = "+logs+"/jelly-factory.log\nbantime  = 2d\n"),
		"jails/sock-goblins.local": jail("sock-goblins", "# One sock of a pair, never both.\n",
			"logpath  = "+logs+"/laundry.log\nmaxretry = 3\nfindtime = 4h\nbantime  = 4h\n"),
		"jails/moon-borrowers.local": jail("moon-borrowers", "",
			"logpath  = "+logs+"/observatory.log\nmaxretry = 2\nbantime  = 3d\n"),
		"jails/puddle-splashers.local": jail("puddle-splashers", "",
			"logpath  = "+logs+"/rainwatch.log\nmaxretry = 6\nbantime  = 1h\n"),
		"filters/cookie-snitches.local": `# The cookie jar's door log: a visitor at the back door asking for what is not on the menu.
[Definition]

secret = (?:recipe|grandma-notes|vault|secret-sprinkles)

failregex = ^\{"at":[^,]*,"door":"back","visitor":"<HOST>","asked":"/jar/%(secret)s[^"]*"

ignoreregex =
`,
		"filters/clock-dwarfs.local": `# The clocktower's clockwork, saying who wound its hands back.
[Definition]
failregex = clockwork\[\d+\]: hands wound back \d+ hours? by <HOST>$
ignoreregex =
`,
		"filters/jelly-bombers.local": `[Definition]
failregex = ^\{"when":"[^"]*","level":"warn","event":"jelly bomb","thrower":"<ADDR>"
ignoreregex =
`,
		"filters/sock-goblins.local": `# The laundry's drums: a sock taken, and from where.
[Definition]
failregex = \[drum \d+\] one \S+ sock of a pair taken by <ADDR>:\d+$
ignoreregex =
`,
		"filters/moon-borrowers.local": `[Definition]
failregex = ^\{"t":[^,]*,"telescope":"[^"]*","note":"tried to borrow the moon","from":"<ADDR>"\}
ignoreregex =
`,
		"filters/puddle-splashers.local": `[Definition]
failregex = rainwatch: <HOST> splashed puddle #\d+
ignoreregex =
`,
	}
}

// stock stands in for fail2ban's own configuration, which the demo's image does not carry: a few
// files shaped like the real ones, written for the demo.
var stock = map[string]string{
	"jail.conf": `# The demo's stand-in for fail2ban's jail.conf, which in the engine image is the package's own.
[INCLUDES]
before = paths-debian.conf

[DEFAULT]
ignoreip =
bantime  = 10m
findtime = 10m
maxretry = 5
backend  = auto
banaction = iptables-multiport
banaction_allports = iptables-allports
filter   = %(__name__)s[mode=%(mode)s]
`,
	"paths-debian.conf": `# The demo's stand-in for fail2ban's paths-debian.conf.
[DEFAULT]
syslog_authpriv = /var/log/auth.log
sshd_log = %(syslog_authpriv)s
`,
	"fail2ban.conf": `# The demo's stand-in for fail2ban's fail2ban.conf.
[DEFAULT]
loglevel = INFO
logtarget = /var/log/fail2ban.log
dbpurgeage = 1d
`,
	"filter.d/sshd.conf": `# The demo's stand-in for fail2ban's sshd filter, which is much longer and knows every way
# sshd says no.
[INCLUDES]
before = common.conf

[Definition]
_daemon = sshd
failregex = ^.*Failed (?:password|publickey) for (?:invalid user )?\S+ from <HOST> port \d+
            ^.*Invalid user \S+ from <HOST>
ignoreregex =
`,
	"filter.d/common.conf": `# The demo's stand-in for fail2ban's common.conf, the prefixes most filters share.
[Definition]
__prefix_line = \s*
`,
	"action.d/iptables-allports.conf": `# The demo's stand-in for fail2ban's iptables-allports action.
[Definition]
actionstart = <iptables> -N f2b-<name>
actionban   = <iptables> -I f2b-<name> 1 -s <ip> -j <blocktype>
actionunban = <iptables> -D f2b-<name> -s <ip> -j <blocktype>
`,
	"action.d/iptables-multiport.conf": `# The demo's stand-in for fail2ban's iptables-multiport action.
[Definition]
actionstart = <iptables> -N f2b-<name>
actionban   = <iptables> -I f2b-<name> 1 -s <ip> -j <blocktype>
actionunban = <iptables> -D f2b-<name> -s <ip> -j <blocktype>
`,
}

// background is a line in a log that is not a failure, so a tester run over it misses some.
func background(j jail, t time.Time, r *rand.Rand) string {
	ip := fmt.Sprintf("198.51.100.%d", 20+r.IntN(200))
	switch j.name {
	case "cookie-snitches":
		cookies := []string{"oatmeal", "choc-chip", "ginger", "snickerdoodle", "shortbread"}
		return fmt.Sprintf(`{"at":%d.%03d,"door":"front","visitor":"%s","asked":"/cookies/%s","answer":"here you go"}`,
			t.Unix(), r.IntN(1000), ip, cookies[r.IntN(len(cookies))])
	case "clock-dwarfs":
		return fmt.Sprintf("%s tower clockwork[%d]: chimed %d times for the square", t.Format(time.Stamp), 100+r.IntN(900), 1+r.IntN(12))
	case "jelly-bombers":
		return fmt.Sprintf(`{"when":"%s","level":"info","event":"jar sealed","flavour":"%s"}`, t.Format(time.RFC3339), flavours[r.IntN(len(flavours))])
	case "sock-goblins":
		return fmt.Sprintf("%s [drum %d] cycle finished, %d pairs folded", t.Format("2006-01-02 15:04:05"), 1+r.IntN(8), 2+r.IntN(20))
	case "moon-borrowers":
		return fmt.Sprintf(`{"t":%d,"telescope":"%s","note":"star catalogued"}`, t.Unix(), telescopes[r.IntN(len(telescopes))])
	default:
		return fmt.Sprintf("%s gutter rainwatch: %d mm since noon", t.Format(time.Stamp), r.IntN(30))
	}
}

// address picks who did it: mostly from a crowd, often from a few regulars, which is what makes
// repeat offenders.
func address(r *rand.Rand) string {
	if r.IntN(4) == 0 {
		regulars := []string{"203.0.113.7", "203.0.113.45", "192.0.2.19", "203.0.113.200", "192.0.2.88", "2001:db8:5::17"}
		return regulars[r.IntN(len(regulars))]
	}
	if r.IntN(12) == 0 {
		return fmt.Sprintf("2001:db8:%x::%x", r.IntN(0xffff), r.IntN(0xffff))
	}
	nets := []string{"192.0.2", "203.0.113"}
	return fmt.Sprintf("%s.%d", nets[r.IntN(2)], 1+r.IntN(254))
}

func fail2banLine(t time.Time, logger, level, msg string) string {
	return fmt.Sprintf("%s %-24s[1]: %-8s %s", t.UTC().Format("2006-01-02 15:04:05,000"), logger, level, msg)
}

func jailNote(j string, msg string) string {
	return strings.TrimSpace(fmt.Sprintf("[%s] %s", j, msg))
}
