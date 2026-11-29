import { useState, type FormEvent, type ReactNode } from "react";

import { postAuthLogin } from "@app/api/actions";
import { messageOf } from "@app/api/transport";
import { Button } from "@app/components/Button";
import { TextField } from "@app/components/TextField";
import { Wordmark } from "@app/components/Wordmark";
import { leaveFor } from "@app/leave";

/**
 * The only document a signed-out visitor loads: a few kilobytes instead of the whole
 * application. Each admin signs in with a name and a password of their own.
 */
export function Login() {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await postAuthLogin({ name, password });
      leaveFor("/");
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };

  return (
    <Shell title={<Wordmark />}>
      <form className="flex flex-col gap-3" onSubmit={submit}>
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
        <TextField
          name="password"
          type="password"
          autoComplete="current-password"
          placeholder="Password"
          aria-label="Password"
          className="w-full"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error ? <p className="text-sm text-accent">{error}</p> : null}
        <Button
          type="submit"
          variant="solid"
          className="justify-center"
          disabled={busy || name.trim() === "" || password === ""}
        >
          Sign in
        </Button>
      </form>
    </Shell>
  );
}

/** A page of the sign-in island: a title, and what it asks. */
export function Shell({
  title,
  children,
}: {
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-(--h-padding)">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {children}
    </main>
  );
}
