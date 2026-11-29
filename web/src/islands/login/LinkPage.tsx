import { useEffect, useState, type FormEvent } from "react";

import { postAuthLink, postAuthLinkCheck } from "@app/api/actions";
import type { LinkInfo } from "@app/api/types";
import { messageOf } from "@app/api/transport";
import { Button } from "@app/components/Button";
import { TextField } from "@app/components/TextField";
import { Wordmark } from "@app/components/Wordmark";
import { dateTime } from "@app/format";
import { leaveFor } from "@app/leave";
import { Shell } from "@app/islands/login/Login";

/** What the server refuses anything shorter than. */
const PASSWORD_MIN = 8;

/**
 * What a link opens, /password#…, for every kind: the server's own, logged when nobody can sign
 * in, an invitation, and a reset. Whether it works, and what it is for, is asked before anybody
 * types a password into it. Using it signs in: a sign-in form straight after would ask somebody
 * to prove what they just proved.
 *
 * The token is the fragment, which no request carries; it is posted in a body.
 */
export function LinkPage({ token }: { token: string }) {
  // What the link is for; undefined while it is asked, null when it works no longer.
  const [link, setLink] = useState<LinkInfo | null | undefined>(undefined);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) {
      setLink(null);
      return;
    }
    postAuthLinkCheck({ token }).then(setLink, () => setLink(null));
  }, [token]);

  if (link === null) {
    return (
      <Shell title={<Wordmark />}>
        <p className="text-sm text-muted">
          That link has been used, revoked or has expired. Ask an admin for a
          new one, or, on the server, run{" "}
          <code className="font-mono text-xs text-fg">
            docker exec f2b-web f2b admin reset
          </code>
          .
        </p>
      </Shell>
    );
  }

  if (link === undefined) {
    return (
      <Shell title={<Wordmark />}>
        <p className="text-sm text-muted">Checking the link…</p>
      </Shell>
    );
  }

  // A name is asked for unless the link says whose it is.
  const named = link.name;
  const asksName = named === "";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Caught here because the server cannot: it gets one password, not the two typed.
    if (password.length < PASSWORD_MIN) {
      setError(`A password is at least ${PASSWORD_MIN} characters.`);
      return;
    }
    if (password !== again) {
      setError("The two passwords are not the same.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await postAuthLink({ token, name: asksName ? name : named, password });
      leaveFor("/");
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };

  const title =
    link.kind === "reset"
      ? "Set a new password"
      : link.kind === "invitation"
        ? "You are invited"
        : "Make an admin";
  const about =
    link.kind === "reset"
      ? "Your password was reset. Choose a new one, to sign in to f2b with."
      : link.kind === "invitation"
        ? named
          ? "To sign in to f2b as an admin. Choose your password."
          : "To sign in to f2b as an admin. Choose a name nobody here has, and a password."
        : "The name and password to sign in to f2b with. A new name becomes an admin; one that already exists is given this password, and signed out everywhere.";

  return (
    <Shell title={title}>
      <p className="text-sm text-muted">{about}</p>
      <form className="flex flex-col gap-3" onSubmit={submit}>
        {asksName ? (
          <TextField
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Name"
            aria-label="Name"
            className="w-full"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        ) : (
          // The name these are the credentials of, which a password manager saves with the
          // password. Read-only and dressed as disabled: a disabled field is left out of the
          // form, and a password manager passes it over.
          <TextField
            name="username"
            autoComplete="username"
            aria-label="Name"
            readOnly
            className="w-full read-only:cursor-default read-only:bg-fill read-only:text-muted read-only:focus:border-line"
            value={named}
          />
        )}
        <TextField
          name="password"
          type="password"
          autoComplete="new-password"
          placeholder={`Password, at least ${PASSWORD_MIN} characters`}
          aria-label="Password"
          className="w-full"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus={!asksName}
        />
        <TextField
          name="again"
          type="password"
          autoComplete="new-password"
          placeholder="The password again"
          aria-label="The password again"
          className="w-full"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
        />
        {error ? <p className="text-sm text-accent">{error}</p> : null}
        <Button
          type="submit"
          variant="solid"
          className="justify-center"
          disabled={
            busy ||
            (asksName && name.trim() === "") ||
            password === "" ||
            again === ""
          }
        >
          Save and sign in
        </Button>
      </form>
      <p className="text-xs text-muted">
        The link works once, until {dateTime(link.expires)}.
      </p>
    </Shell>
  );
}
