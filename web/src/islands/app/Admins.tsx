import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  deleteAuthAdminsById,
  deleteAuthInvitationsById,
  getAuthAdmins,
  getAuthMe,
  postAuthAdminsByIdReset,
  postAuthInvitations,
} from "@app/api/actions";
import { qk } from "@app/api/keys";
import { messageOf } from "@app/api/transport";
import type { Admin, Invitation } from "@app/api/types";
import { Button } from "@app/components/Button";
import { useConfirm } from "@app/components/Confirm";
import { CopyButton } from "@app/components/CopyButton";
import { Dialog } from "@app/components/Dialog";
import { DummyRows } from "@app/components/Dummy";
import { Field, Fields } from "@app/components/Field";
import { Panel } from "@app/components/Panel";
import { TextField } from "@app/components/TextField";
import { ago, dateTime, until } from "@app/format";
import { leaveFor } from "@app/leave";

/** A link just made, shown this once: only a digest of its token is kept. */
type Made = { invitation: Invitation; link: string };

/**
 * Who may sign in: each a name and a password of their own. Somebody is let in with an
 * invitation, a link good for a day that they choose their password from, and their name too
 * unless it was chosen for them. Another admin's password is reset the same way; whoever lets a
 * link lapse is locked out until there is another. One's own password is Signing in's.
 */
export function Admins() {
  const admins = useQuery({ queryKey: qk.admins, queryFn: getAuthAdmins });
  const me = useQuery({ queryKey: qk.me, queryFn: getAuthMe });
  const [inviting, setInviting] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const list = admins.data?.admins ?? [];
  const invitations = admins.data?.invitations ?? [];
  const self = me.data?.admin.id ?? "";

  return (
    <Panel title="Admins" state={admins} dummy={<DummyRows count={2} />}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <p className="max-w-3xl flex-1 text-sm text-muted">
            Who may sign in, each with a name and a password of their own. An
            invitation is a link, good for a day, that somebody sets their
            password from.
          </p>
          <Button onClick={() => setInviting(true)}>Invite…</Button>
        </div>
        <ul
          aria-label="Admins"
          className="flex flex-col divide-y divide-line rounded-lg border border-line bg-bg"
        >
          {list.map((a) => (
            <AdminRow
              key={a.id}
              admin={a}
              you={a.id === self}
              reset={invitations.find(
                (i) => i.kind === "reset" && i.name === a.name,
              )}
              onMade={setMade}
            />
          ))}
        </ul>
        {invitations.length ? (
          <ul
            aria-label="Invitations"
            className="flex flex-col divide-y divide-line rounded-lg border border-line bg-bg"
          >
            {invitations.map((i) => (
              <InvitationRow key={i.id} invitation={i} />
            ))}
          </ul>
        ) : null}
      </div>
      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        onMade={(m) => {
          setInviting(false);
          setMade(m);
        }}
      />
      <LinkDialog made={made} onClose={() => setMade(null)} />
    </Panel>
  );
}

function AdminRow({
  admin: a,
  you,
  reset,
  onMade,
}: {
  admin: Admin;
  you: boolean;
  /** Their reset's link, while it works. */
  reset?: Invitation;
  onMade: (m: Made) => void;
}) {
  const client = useQueryClient();
  const confirm = useConfirm();
  const [error, setError] = useState("");
  const done = () => client.invalidateQueries({ queryKey: qk.admins });
  const resetting = useMutation({
    mutationFn: () => postAuthAdminsByIdReset(a.id),
    onSuccess: (m) => {
      done();
      onMade(m);
    },
    onError: (err) => setError(messageOf(err)),
  });
  const deleting = useMutation({
    mutationFn: () => deleteAuthAdminsById(a.id),
    onSuccess: () => (you ? leaveFor("/login") : done()),
    onError: (err) => setError(messageOf(err)),
  });
  const askReset = async () => {
    setError("");
    if (
      await confirm({
        title: a.hasPassword
          ? `Reset ${a.name}'s password`
          : `A new link for ${a.name}`,
        message: a.hasPassword
          ? `${a.name}'s password stops working now, and they are signed out everywhere. They set a new one from a link good for a day, which you are shown next and hand to them.`
          : `A link good for a day, for ${a.name} to set a password from, which you are shown next and hand to them.`,
        confirm: a.hasPassword ? "Reset" : "Make link",
        danger: a.hasPassword,
      })
    ) {
      resetting.mutate();
    }
  };
  const askDelete = async () => {
    setError("");
    if (
      await confirm({
        title: `Delete ${a.name}`,
        message: you
          ? "That is you: you are signed out, and cannot sign in again."
          : `${a.name} is signed out everywhere and cannot sign in again. Invitations they made stop working.`,
        confirm: "Delete",
        danger: true,
      })
    ) {
      deleting.mutate();
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-(--h-padding) py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium break-all">{a.name}</span>
          {you ? (
            <span className="rounded bg-fill px-1.5 py-0.5 text-xs">you</span>
          ) : null}
          {a.hasPassword ? null : reset ? (
            <span className="text-xs text-warn">
              reset, until {dateTime(reset.expires)}
            </span>
          ) : (
            <span className="text-xs text-warn">locked out</span>
          )}
        </div>
        <p className="text-xs text-muted tabular-nums">
          <span title={dateTime(a.created)}>added {ago(a.created)}</span>
          {" · "}
          {a.lastSeen ? (
            <span title={dateTime(a.lastSeen)}>seen {ago(a.lastSeen)}</span>
          ) : (
            "not signed in"
          )}
        </p>
        {error ? <p className="text-sm text-accent">{error}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {you ? null : (
          <Button onClick={askReset} disabled={resetting.isPending}>
            {a.hasPassword ? "Reset password…" : "New link…"}
          </Button>
        )}
        <Button
          variant="danger"
          onClick={askDelete}
          disabled={deleting.isPending}
        >
          Delete…
        </Button>
      </div>
    </li>
  );
}

/** What an invitation lets in, in a few words. */
function about(i: Invitation): string {
  if (i.kind === "reset") return `New password for ${i.name}`;
  return i.name ? `Invitation for ${i.name}` : "Invitation, any name";
}

function InvitationRow({ invitation: i }: { invitation: Invitation }) {
  const client = useQueryClient();
  const confirm = useConfirm();
  const [error, setError] = useState("");
  const revoke = useMutation({
    mutationFn: () => deleteAuthInvitationsById(i.id),
    onSuccess: () => client.invalidateQueries({ queryKey: qk.admins }),
    onError: (err) => setError(messageOf(err)),
  });
  const ask = async () => {
    setError("");
    if (
      await confirm({
        title: "Revoke the link",
        message:
          i.kind === "reset"
            ? `It stops working, and ${i.name} stays locked out until there is another: New link…, on their row.`
            : "It stops working, and nobody is let in with it.",
        confirm: "Revoke",
        danger: true,
      })
    ) {
      revoke.mutate();
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-(--h-padding) py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium break-all">{about(i)}</span>
        <p className="text-xs text-muted tabular-nums">
          <span title={dateTime(i.created)}>
            made {ago(i.created)}
            {i.by ? ` by ${i.by}` : " from the command line"}
          </span>
          {" · "}
          <span title={dateTime(i.expires)}>ends {until(i.expires)}</span>
        </p>
        {error ? <p className="text-sm text-accent">{error}</p> : null}
      </div>
      <Button variant="danger" onClick={ask} disabled={revoke.isPending}>
        Revoke…
      </Button>
    </li>
  );
}

/** A name, or none for one they choose, then the link. */
function InviteDialog({
  open,
  onClose,
  onMade,
}: {
  open: boolean;
  onClose: () => void;
  onMade: (m: Made) => void;
}) {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    setName("");
    setError("");
  }, [open]);
  const make = useMutation({
    mutationFn: () => postAuthInvitations({ name: name.trim() }),
    onSuccess: (m) => {
      client.invalidateQueries({ queryKey: qk.admins });
      onMade(m);
    },
    onError: (err) => setError(messageOf(err)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError("");
    make.mutate();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Invite an admin"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="solid"
            type="submit"
            form="invite"
            disabled={make.isPending}
          >
            Make link
          </Button>
        </>
      }
    >
      <form id="invite" onSubmit={submit}>
        <Fields>
          <Field
            label="Name"
            wide
            hint="What they sign in with. Leave it empty for them to choose one."
          >
            <TextField
              data-autofocus
              className="w-full"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Their choice"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={64}
            />
          </Field>
        </Fields>
      </form>
      <p className="mt-3 text-sm text-muted">
        A link good for a day, that they set their password from, once. You are
        shown it next, and only then.
      </p>
      {error ? <p className="text-sm text-accent">{error}</p> : null}
    </Dialog>
  );
}

/** A link just made, this once: f2b keeps a digest of its token and cannot show it again. */
function LinkDialog({
  made,
  onClose,
}: {
  made: Made | null;
  onClose: () => void;
}) {
  const i = made?.invitation;
  return (
    <Dialog
      open={made !== null}
      onClose={onClose}
      title={i ? about(i) : ""}
      footer={
        <Button variant="solid" onClick={onClose}>
          Done
        </Button>
      }
    >
      {made && i ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Hand it to{" "}
            {i.kind === "reset"
              ? i.name
              : i.name
                ? i.name
                : "whoever you are letting in"}
            . Whoever opens it{" "}
            {i.kind === "reset"
              ? `sets ${i.name}'s password`
              : i.name
                ? `signs in as ${i.name}, with a password they choose`
                : "chooses a name and a password, and signs in as an admin"}
            .
          </p>
          <div className="flex items-start gap-2 rounded-md bg-(--color-code-bg) p-2">
            <code className="min-w-0 flex-1 font-mono text-xs break-all select-all">
              {made.link}
            </code>
            <CopyButton text={made.link} label="the link" />
          </div>
          <p className="text-xs text-muted">
            It works once, until {dateTime(i.expires)}. This is the only time it
            is shown; it can be revoked under Admins until it is used.
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}
