# API

The engine's, on `/data/engine.sock`. The web passes every `/api` request to it as it came once
it is signed in, so the same paths work from a browser and, with `curl --unix-socket`, from the
host:

```sh
docker exec f2b-engine sh -c 'apk add -q curl && curl -s --unix-socket /data/engine.sock http://engine/api/jails'
```

JSON in, JSON out. Times are Unix seconds; durations are seconds, `-1` for good.

## Refusals

Every refusal is one shape, and the code is the contract; the message is written for a person
and may change.

```json
{ "ok": false, "code": "config_rejected", "message": "…", "output": "…" }
```

| status | code | |
| --- | --- | --- |
| 400 | `invalid` | a name, an address or a body that is not what is asked for |
| 404 | `not_found` | no such file, or no such endpoint |
| 409 | `conflict` | the file changed since the version given, or exists already |
| 422 | `config_rejected` | fail2ban would not start with that; `output` is what it said |
| 422 | `fail2ban` | fail2ban refused a command: a jail that is not running |
| 503 | `fail2ban` | fail2ban is not answering: starting, stopped, or not answering on its socket |
| 502 | `engine_unreachable` | the web could not reach the engine |
| 401 | `unauthenticated` | the web's: sign in first |

## The engine and fail2ban

`GET /api/engine` — `{version, fail2ban: {state, version, pid, since, restarts, lastExit}}`.
`state` is `starting`, `running`, `not answering` or `stopped`; `restarts` counts the times it stopped unasked.
`not answering` is a fail2ban that is there and has stopped answering on its socket: after three
minutes of it, it is restarted, and `lastExit` says so.

`POST /api/engine/restart` — stops fail2ban and starts it again with the configuration on disk.
`202`.

`GET /api/log?after=&epoch=&limit=` — `{epoch, last, lines: [{seq, text}]}`: the latest lines,
or those after `after`. `epoch` names the engine's run; a cursor from another run starts over.

## Jails and bans

`GET /api/jails` — every running jail: `name`, `failedNow`, `failedTotal`, `bannedNow`,
`bannedTotal`, `logs`, `findTime`, `banTime`, `maxRetry`, `file` and `filter`, the edited
file that defines it and the filter it names there, and `color`.

`color` is the number of the jail's color on the charts, from 1. The engine gives a jail one the
first time it sees it and keeps it in `/data/colors.json`, so a jail is the same color on every
chart, range and browser, and a new jail takes the next number without moving anybody's. Jails
first seen together, as every jail is on the first start, are numbered busiest first. Not in
`/api/v1`.

`GET /api/bans` — every ban in force: `jail`, `ip`, `at`, `duration`, `until` (0 for good or
unknown), `count` (which ban of this address in this jail), `failures`, `matches` (the log lines).

`POST /api/bans` `{jail, ip}` — bans an address or a range in a running jail. `204`.

`DELETE /api/bans/{ip}?jail=` — lifts a ban in one jail, or in every jail without `jail`. fail2ban
also deletes the address's earlier bans in that jail from its database. `204`.

## History

`GET /api/history?jail=&ip=&before=&limit=` — `{bans, next}`: bans newest first, 50 by default,
up to 500. Pass `next` as `before` for the page after; `0` is the end.

`GET /api/stats?days=` — `{days, from, jails, perDay: [{day, total, byJail}], bans, ips, repeat,
lastDay, top: [{ip, bans, last, jails}], colors}` over the days up to today, UTC. `days` is 1 to
366, 30 by default. `colors` is each jail's `color`, as `GET /api/jails` says it, for a jail in
`jails` that may no longer run.

## Files

Kinds are `jails` (`jail.d/`), `filters` (`filter.d/`), `actions` (`action.d/`) and `settings`
(`fail2ban.local`, `jail.local`, `paths-overrides.local`). Names end in `.local` or `.conf`.

`GET /api/files` — `{files: [{kind, name, size, modified, version, sections, disabled}]}`.
`sections` are the bracketed names in a file other than DEFAULT and INCLUDES: in a jail file, its
jails. `disabled` are those whose `enabled`, their own or else the file's `[DEFAULT]`'s, is false;
one not there may still not run, and `GET /api/jails` is what fail2ban runs.

`GET /api/files/{kind}/{name}` — `{file, content}`.

`PUT /api/files/{kind}/{name}` `{content, version}` — `version` is the file's as it was read, or
`""` for a new file. Checked with `fail2ban-client --test` against everything else, then written,
then fail2ban reloads: `{file, also, reload: {ok, output}}`. A reload that fails leaves the file
saved. One that leaves a jail without the actions configured for it is followed by a restart,
which `output` says.

`DELETE /api/files/{kind}/{name}?version=` — the same, without the file. `{file: null, reload}`.

`GET /api/files/{kind}/{name}/references` — `{files}`: the jail files, and `jail.local`, that name
this filter (`filter =`) or action (`action =`, `banaction =`), as references to them.

`POST /api/files/{kind}/{name}/rename` `{to, version, references}` — moves the file to `to`. With
`references`, the jail files that name it are changed to name the new one, and everything is
checked as one change and reloaded once: `{file, also, reload}`, `also` being the jail files
changed. Without it, a rename that leaves a jail naming what is gone is fail2ban's to refuse.
Settings files keep their names.

`POST /api/check` `{kind, name, content}` — whether fail2ban would start with that file as given,
or without it for `content: null`, changing nothing: `{ok, output}`.

`GET /api/stock` — `{filters, actions, other}`: fail2ban's own files, by name.

`GET /api/stock/{path}` — `{path, content}` of `filter.d/x.conf`, `action.d/x.conf` or a top-level
one such as `jail.conf`.

## The filter tester

`POST /api/regex` — fail2ban-regex, without resolving names:

```json
{
  "filter": "sshd[mode=aggressive]",
  "file": "sshd.local",
  "content": "…",
  "log": "/var/log/auth.log",
  "lines": 2000
}
```

`filter` is as a jail names it. `file` and `content` are a filter file as it would be, saved or
not. `log` is a file among the logs below, of which the last `lines` are tried (2,000 by default,
20,000 at most), or `text` the lines themselves; a log ending `.gz` is read through. One that is
not among them is `400`. `{ok, output, summary: {lines, ignored, matched, missed}, lines}`,
`summary` null when fail2ban-regex did not get as far as counting. `lines` is each line tried,
in order, as `{text, verdict}`: `matched`, `ignored` or `missed`, as fail2ban-regex printed it
under each, or `""` where it did not say, as when it stopped on an error. `output` is what
fail2ban-regex said without those lines.

## Logs

The logs the engine reads are what is mounted into its container read-only, and the directories
the running jails read logs in; never the data directory, or one holding it. A jail reading a log
in the data directory brings that log alone.

`GET /api/logs` — `{roots: [entry]}`: each of those places, `source` saying why it is one,
`mount` or `jail`. With `files=1`, also `files`, every file among them by path, and `more`: the
search goes 8 directories down and stops at 5,000 files or 50,000 entries, saying so in `more`.
A link is followed only to a file, and only inside its place.

`GET /api/logs/{path}` — `{entry, entries, more}` for a directory or a file among them, its path
without the first slash: `/api/logs/var/log`. With `tail=n`, a file's last `n` lines too, as
`lines`: 2,000 for a `tail` that is not a number, 20,000 at most, a `.gz` read through. `entries` is what a directory holds, directories
first, then files, each by name, and only those: 2,000 at most, with `more` true when there were
more. A link is followed only while it stays inside the place it is in. A path that is not among
the logs, or not there, is `404`.

An entry is `{name, path, dir, size, modified, jails, source}`: `jails` the running jails that
read it, `modified` Unix seconds.

## Signing in, admins and sessions

The web's own, under `/api/auth`, in the same shapes; never passed to the engine, and never taken
with a token. A wrong password, a dead link and too many tries are the refusals above: `401`, `404`
and `429 rate_limited`.

`POST /api/auth/login` `{name, password}` — `204`, and the session cookie.
`POST /api/auth/logout` — `204`; this session ends.
`GET /api/auth/me` — `{ok, version, label, admin: {id, name}}`.
`PUT /api/auth/password` `{current, password}` — `204`. Every other session of the admin's ends;
a wrong `current` is `400`. A password is 8 to 72 bytes.

`GET /api/auth/sessions` — `{sessions: [{id, current, ip, device, userAgent, created, lastSeen,
expires}]}`, the signed-in admin's own, the one used last first. `ip` and `userAgent` are where
it was last used from; `device` is a guess from the agent, as `Safari on iPhone`.
`DELETE /api/auth/sessions/{id}` — `204`, this one too. `DELETE /api/auth/sessions` — `204`,
every one but this.

`GET /api/auth/admins` — `{admins: [{id, name, created, hasPassword, lastSeen}], invitations:
[{id, kind, name, by, created, expires}]}`: admins by name, and the links that still work, newest
first. `kind` is `invitation` or `reset`; `name` is who it is for, `""` for an invitation whose
invitee chooses; `by` is who made it, `""` from the command line.
`POST /api/auth/invitations` `{name}` — `201 {invitation, link}`; `name` may be `""`. `link` is in
this answer and nowhere else.
`POST /api/auth/admins/{id}/reset` — `201 {invitation, link}`: their password and sessions end
now. Not one's own, which is `400`.
`DELETE /api/auth/invitations/{id}` — `204`.
`DELETE /api/auth/admins/{id}` — `204`, with their sessions and the links they made or that were
for them. The last admin with a password is `409`.

A link is `/password#<token>`. Its page asks first, then spends it, signed in or not:

`POST /api/auth/link/check` `{token}` — `{kind, name, expires}`: `kind` is `admin`, `invitation`
or `reset`, and `name` who it is for, `""` when the page asks for one.
`POST /api/auth/link` `{token, name, password}` — `204`, and the session cookie; `name` is read
only when the link asks for one. An invitation for a name somebody has is `409`.

## /api/v1, for scripts and agents

Tokens are the web's, issued to a signed-in browser and never to a token:

`GET /api/auth/tokens` — `{tokens: [{id, name, scope, created, lastUsed, expires, idle, ends,
expired, temporary}]}`, newest first. `ends` is when it stops working at the latest, unused from
now; `0` for never. `temporary` is an agent access link's token, listed only while it works.

`POST /api/auth/tokens` `{name, scope, expiresIn, idleFor}` — `scope` is `read` or `write`; the
two lifetimes are each `1d`, `1w`, `30d`, `90d`, `180d`, `1y` or `never`. `201 {token, secret}`:
`secret` is the whole token, in this answer and nowhere else.

`DELETE /api/auth/tokens/{id}` — `204`. It stops working at once.

`POST /api/auth/agent-access` `{scope}` — `201 {url, token, linkEnds}`: a link to paste into an
agent, and the temporary token it shows, which works for thirty minutes and is then deleted.
`linkEnds` is when the link stops showing it, five minutes on.

`GET /agent-access/{code}` — what the link opens, with no sign-in: a brief for the agent, in
markdown served as `text/plain`, with the token. `no-store`, `noindex`, `no-referrer`. A link past
its five minutes, or never one, is `404`, and a line for fail2ban, `link refused`, with the
caller's address.

The same engine in JSON:API 1.1, at `/api/v1`, described route by route in
[`openapi.json`](../internal/engine/openapi.json), which the web also serves, unauthenticated, at
`/api/v1/openapi.json`. The interface keeps the plain API above.

Through the web, a request carries an API token, `Authorization: Bearer f2b_…`, or the browser's
session. Each route says in `x-f2b-scope` which token takes it: a read token every `read` route,
a write token every route. Trying a filter (`POST /api/v1/regex-tests`) and checking a file
(`POST /api/v1/config-checks`) change nothing, so they are `read`. The web says which scope a
request has in `F2B-Scope`; one to the socket without it is the socket's own caller, trusted as
the web is.

What JSON:API asks, and what this adds:

- `application/vnd.api+json` both ways: another body is `415`, an Accept naming it only with
  parameters other than `ext` and `profile` is `406`.
- A document is `{jsonapi, data, meta, links}`; a refusal is `{jsonapi, errors: [{status, code,
  title, detail, meta}]}`, with the codes of the refusals above and `meta.output` for
  `config_rejected`.
- Query parameters are `filter[…]` and `page[…]`: `filter[jail]`, `filter[ip]`, `filter[kind]`,
  `filter[days]`, `filter[dir]`, `filter[path]`, `page[before]`, `page[after]`, `page[epoch]`, `page[size]`. `links.next` is the
  page after, where there is one.
- A ban in force is `bans` with the id `jail/ip`, and is lifted at
  `DELETE /api/v1/jails/{jail}/bans/{ip}`, a range's slash escaped as `%2F`. A ban in the database
  is `history-bans`, with the database's id.
- A file is `files` with the id `kind/name`. Its `ETag` is its version: `PATCH` and `DELETE`, and
  a rename, send it back in `If-Match`. Without it, `428`; against an older one, `412`. A write's
  `meta` is what the plain API's `{also, reload}` is.
- A rename, `POST /api/v1/files/{kind}/{name}/rename`, is an action rather than a resource, and
  takes `{meta: {to, references}}`.
- The logs are `log-files` with the path as id: `GET /api/v1/log-files` the places,
  `?filter[dir]=/var/log` what one directory holds with `meta.more`, `?filter[path]=inventory`
  every file whose path holds it, and
  `GET /api/v1/log-files/var/log/auth.log` one; with `page[size]`, a file's last lines in
  `attributes.lines`.
