# Screenshots

The pictures in the project README, captured from the real interface over a demo stilled at one
moment.

```sh
npm --prefix web run screenshots
```

That builds the demo's image from the checkout and starts it with docker compose, under a name of
its own and on a free port, with `F2B_DEMO_AT` set: `f2b demo` then makes its jails, bans and
logs at that moment, from a seed the moment gives, stops its clock there and bans nobody new. Then
it walks the interface in headless Chromium over the DevTools protocol and overwrites the PNGs
here. Everything it starts, containers, volume and image, is removed on the way out. Each PNG says
its density, 72 dpi times `SCALE`, as a macOS screenshot does.

Needs `node`, `docker` with compose, and Chromium or Chrome.

**Everything in them is invented**: the jails, the services they watch, their logs, and the
addresses they ban, which are from the ranges set aside for documentation. The demo is in
[`internal/demo`](../../internal/demo/content.go).

**A run with nothing changed changes nothing.** The demo is the same on every run, and each page's
clock starts at the demo's moment, in UTC and `en-US`, so every "ago" it draws is too; the caret
is hidden and animations finished. A new shot leaves the file already there alone when every 8 by
8 block of CSS pixels has the same average colour in both, within 24 levels: a Chromium update
redraws the edges of letters all over a picture, and that alone is not a new picture.

| knob | |
| --- | --- |
| `SCALE=2` | device pixels per CSS pixel |
| `THEME=dark` | the other theme; `OUT=/tmp/shots` keeps it off the committed set |
| `ONLY=filter` | just those shots |
| `NOTES=0` | without the notes |
| `TIMEOUT=30` | seconds a shot may take; one that runs over says what it was waiting for |

**The shots** are the list in [`capture.mjs`](../../web/scripts/screenshots/capture.mjs): where
to go, what to wait for and do there, optionally one element to crop to or a phone to take it as,
and what to do after. Each can carry notes: small popovers drawn over the page, pointing at what
they explain.
