import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  deleteAuthSessions,
  deleteAuthSessionsById,
  getAuthMe,
  getAuthSessions,
  postAuthLogout,
  putAuthPassword,
} from "@app/api/actions";
import { qk } from "@app/api/keys";
import { messageOf } from "@app/api/transport";
import type { SessionInfo } from "@app/api/types";
import { Button } from "@app/components/Button";
import { useConfirm } from "@app/components/Confirm";
import { Dialog } from "@app/components/Dialog";
import { DummyRows } from "@app/components/Dummy";
import { Field, Fields } from "@app/components/Field";
import { Panel } from "@app/components/Panel";
import { TextField } from "@app/components/TextField";
import { ago, dateTime } from "@app/format";
import { leaveFor } from "@app/leave";

/** What the server refuses anything shorter than. */
const PASSWORD_MIN = 8;

/**
 * Signing in, at the end of Config: who this is, their password, and every browser signed in as
 * them, each with where it was last used from, to sign out there. Something looked at now and
 * then, and kept out of the way of everything done often.
 */
export function Session() {
  const me = useQuery({ queryKey: qk.me, queryFn: getAuthMe });
  const sessions = useQuery({
    queryKey: qk.sessions,
    queryFn: getAuthSessions,
  });
  const client = useQueryClient();
  const confirm = useConfirm();
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState("");
  const list = sessions.data?.sessions ?? [];
  const others = list.filter((s) => !s.current).length;

  const signOut = async () => {
    setError("");
    try {
      await postAuthLogout();
      leaveFor("/login");
    } catch (err) {
      setError(messageOf(err));
    }
  };
  const elsewhere = useMutation({
    mutationFn: deleteAuthSessions,
    onSuccess: () => client.invalidateQueries({ queryKey: qk.sessions }),
    onError: (err) => setError(messageOf(err)),
  });
  const askElsewhere = async () => {
    setError("");
    if (
      await confirm({
        title: "Sign out everywhere else",
        message: `${others === 1 ? "The other browser" : `The other ${others} browsers`} signed in as you ${others === 1 ? "is" : "are"} signed out, and ${others === 1 ? "has" : "have"} to sign in again. This one stays.`,
        confirm: "Sign out everywhere else",
        danger: true,
      })
    ) {
      elsewhere.mutate();
    }
  };

  return (
    <Panel title="Signing in" state={sessions} dummy={<DummyRows count={2} />}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <p className="max-w-3xl flex-1 text-sm text-muted">
            {me.data ? (
              <>
                Signed in as{" "}
                <span className="font-medium text-fg">
                  {me.data.admin.name}
                </span>
                .{" "}
              </>
            ) : null}
            A browser stays signed in for thirty days from its last visit. These
            are the ones signed in as you, and where each was last used from.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setChanging(true)}>Change password…</Button>
            <Button onClick={signOut}>Sign out</Button>
          </div>
        </div>
        <ul
          aria-label="Sessions"
          className="flex flex-col divide-y divide-line rounded-lg border border-line bg-bg"
        >
          {list.map((s) => (
            <SessionRow key={s.id} session={s} />
          ))}
        </ul>
        {others > 0 ? (
          <div>
            <Button
              variant="danger"
              onClick={askElsewhere}
              disabled={elsewhere.isPending}
            >
              Sign out everywhere else…
            </Button>
          </div>
        ) : null}
        {error ? <p className="text-sm text-accent">{error}</p> : null}
      </div>
      <PasswordDialog open={changing} onClose={() => setChanging(false)} />
    </Panel>
  );
}

function SessionRow({ session: s }: { session: SessionInfo }) {
  const client = useQueryClient();
  const confirm = useConfirm();
  const [error, setError] = useState("");
  const device = s.device || "A browser";
  const end = useMutation({
    mutationFn: () => deleteAuthSessionsById(s.id),
    onSuccess: () => {
      if (s.current) leaveFor("/login");
      else client.invalidateQueries({ queryKey: qk.sessions });
    },
    onError: (err) => setError(messageOf(err)),
  });
  const ask = async () => {
    setError("");
    if (
      await confirm({
        title: s.current ? "Sign this browser out" : `Sign out ${device}`,
        message: s.current
          ? "This is the browser you are using: signing it out takes you to the sign-in."
          : `${device}, last used from ${s.ip || "an address not known"}, is signed out, and has to sign in again.`,
        confirm: "Sign out",
        danger: !s.current,
      })
    ) {
      end.mutate();
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-(--h-padding) py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium">{device}</span>
          {s.current ? (
            <span className="rounded bg-fill px-1.5 py-0.5 text-xs">
              this browser
            </span>
          ) : null}
        </div>
        <p className="text-xs text-muted tabular-nums">
          {s.ip ? <span className="font-mono">{s.ip}</span> : null}
          {s.ip ? " · " : null}
          <span title={dateTime(s.lastSeen)}>used {ago(s.lastSeen)}</span>
          {" · "}
          <span title={dateTime(s.created)}>signed in {ago(s.created)}</span>
        </p>
        {/* What the device was guessed from, whole, scrolling rather than wrapping. */}
        {s.userAgent ? (
          <span className="block overflow-x-auto font-mono text-[11px] whitespace-nowrap text-muted">
            {s.userAgent}
          </span>
        ) : null}
        {error ? <p className="text-sm text-accent">{error}</p> : null}
      </div>
      <Button onClick={ask} disabled={end.isPending}>
        Sign out…
      </Button>
    </li>
  );
}

/**
 * A new password for oneself, the current one first: being signed in is not knowing it, and that
 * is what keeps a borrowed browser from becoming a taken admin.
 */
function PasswordDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    setCurrent("");
    setPassword("");
    setAgain("");
    setError("");
  }, [open]);
  const save = useMutation({
    mutationFn: () => putAuthPassword({ current, password }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: qk.sessions });
      onClose();
    },
    onError: (err) => setError(messageOf(err)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Caught here because the server cannot: it gets one new password, not the two typed.
    if (password.length < PASSWORD_MIN) {
      setError(`A password is at least ${PASSWORD_MIN} characters.`);
      return;
    }
    if (password !== again) {
      setError("The two new passwords are not the same.");
      return;
    }
    setError("");
    save.mutate();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Change password"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="solid"
            type="submit"
            form="password"
            disabled={save.isPending || !current || !password || !again}
          >
            Save
          </Button>
        </>
      }
    >
      <form id="password" onSubmit={submit}>
        <Fields>
          <PasswordField
            label="Current password"
            value={current}
            onChange={setCurrent}
            autoComplete="current-password"
            first
          />
          <PasswordField
            label="New password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
          />
          <PasswordField
            label="New password again"
            value={again}
            onChange={setAgain}
            autoComplete="new-password"
          />
        </Fields>
      </form>
      <p className="mt-3 text-sm text-muted">
        At least {PASSWORD_MIN} characters. Every other browser signed in as you
        is signed out; this one stays.
      </p>
      {error ? <p className="text-sm text-accent">{error}</p> : null}
    </Dialog>
  );
}

function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  first = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  /** The field the dialog opens on. */
  first?: boolean;
}) {
  return (
    <Field label={label} wide>
      <TextField
        type="password"
        className="w-full"
        autoComplete={autoComplete}
        data-autofocus={first ? true : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}
