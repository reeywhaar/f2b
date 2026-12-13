import { Fragment, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { getFiles, getJails, getStock } from "@app/api/actions";
import { qk } from "@app/api/keys";
import type { File, Kind } from "@app/api/types";
import { Button } from "@app/components/Button";
import { DummyRows } from "@app/components/Dummy";
import { Frame } from "@app/components/Frame";
import { Panel } from "@app/components/Panel";
import { SearchField } from "@app/components/SearchField";
import { ago, size } from "@app/format";
import { Link } from "@app/islands/app/Link";
import { Admins } from "@app/islands/app/Admins";
import { NameDialog } from "@app/islands/app/NameDialog";
import { go, paths } from "@app/islands/app/route";
import { Session } from "@app/islands/app/Session";
import { Tokens } from "@app/islands/app/Tokens";

const lists: {
  kind: Exclude<Kind, "settings">;
  title: string;
  one: string;
  dir: string;
  about: string;
}[] = [
  {
    kind: "jails",
    title: "Jails",
    one: "jail",
    dir: "jail.d",
    about:
      "Which log to read, with which filter, and what to do past how many failures.",
  },
  {
    kind: "filters",
    title: "Filters",
    one: "filter",
    dir: "filter.d",
    about:
      "What a failure looks like in a log. A file named after a stock filter overrides it.",
  },
  {
    kind: "actions",
    title: "Actions",
    one: "action",
    dir: "action.d",
    about:
      "What a ban does. Most jails use a stock iptables action, and need none here.",
  },
];

/** The top-level files fail2ban reads after its own, which the engine passes through. */
const settings = [
  {
    name: "fail2ban.local",
    about:
      "fail2ban's own: its log level, and how long its database keeps bans.",
  },
  {
    name: "jail.local",
    about: "What every jail does unless it says otherwise, under [DEFAULT].",
  },
  {
    name: "paths-overrides.local",
    about: "Where the stock jails look for logs: sshd_log and the rest.",
  },
];

/** What is edited, by kind, and fail2ban's own files to read and override. */
export function Config() {
  const files = useQuery({ queryKey: qk.files, queryFn: getFiles });
  // What fail2ban runs, to say of a jail that is not; unknown while fail2ban does not answer.
  const jails = useQuery({ queryKey: qk.jails, queryFn: getJails });
  const running = useMemo(
    () =>
      jails.data ? new Set(jails.data.jails.map((j) => j.name)) : undefined,
    [jails.data],
  );
  const [adding, setAdding] = useState<(typeof lists)[number] | null>(null);
  const all = files.data?.files ?? [];

  return (
    <Frame>
      <p className="max-w-3xl text-sm text-muted">
        These are the files in{" "}
        <code className="font-mono text-xs">/data/fail2ban</code>, laid over
        fail2ban&rsquo;s own configuration. A save is tried on fail2ban first
        and refused if fail2ban would refuse it; then fail2ban reloads.
      </p>
      {lists.map((l) => (
        <Panel
          key={l.kind}
          title={l.title}
          state={files}
          dummy={<DummyRows count={3} />}
        >
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <p className="flex-1 text-sm text-muted">{l.about}</p>
              <Button onClick={() => setAdding(l)}>New {l.one}…</Button>
            </div>
            <Files
              files={all.filter((f) => f.kind === l.kind)}
              kind={l.kind}
              dir={l.dir}
              running={running}
            />
          </div>
        </Panel>
      ))}
      <Panel title="Settings" state={files} dummy={<DummyRows count={3} />}>
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-bg">
          {settings.map((s) => {
            const f = all.find(
              (x) => x.kind === "settings" && x.name === s.name,
            );
            return (
              <li key={s.name}>
                <FileRow
                  href={paths.file("settings", s.name, !f)}
                  name={s.name}
                  about={s.about}
                  size={f?.size}
                  modified={f?.modified}
                />
              </li>
            );
          })}
        </ul>
      </Panel>
      <StockList />
      <Tokens />
      <Admins />
      <Session />
      <NameDialog
        open={adding !== null}
        onClose={() => setAdding(null)}
        title={adding ? `New ${adding.one}` : ""}
        suggest=""
        taken=""
        action="Open the editor"
        dir={adding?.dir}
        placeholder={
          adding?.kind === "jails"
            ? "sshd"
            : adding?.kind === "filters"
              ? "my-app"
              : "notify"
        }
        hint={
          adding?.kind === "jails"
            ? "The file's name. The jail's own name is the section inside it, which the editor starts with this one."
            : "A jail names a filter or an action by this, without .local. Named after a stock one, it overrides that one's settings."
        }
        onName={(name) => {
          if (!adding) return;
          setAdding(null);
          go(paths.file(adding.kind, name, true));
        }}
      />
    </Frame>
  );
}

export function Files({
  files,
  kind,
  dir,
  running,
}: {
  files: File[];
  kind: Kind;
  dir: string;
  /** The jails fail2ban runs, or undefined when that is not known. */
  running?: Set<string>;
}) {
  if (files.length === 0) {
    return <p className="text-sm text-faint">Nothing in {dir} yet.</p>;
  }
  return (
    <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-bg">
      {files.map((f) => (
        <li key={f.name}>
          <FileRow
            href={paths.file(kind, f.name)}
            name={f.name}
            about={
              kind === "jails" && f.sections.length > 0 ? (
                <JailsIn file={f} running={running} />
              ) : null
            }
            size={f.size}
            modified={f.modified}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * The jails a file defines, each said to be off where it is: disabled by the file's own enabled,
 * or not run by fail2ban though the file does not turn it off, which wants looking at. A jail
 * fail2ban runs is just its name; nothing is said of one while fail2ban's list is not known.
 */
function JailsIn({ file, running }: { file: File; running?: Set<string> }) {
  return (
    <>
      {file.sections.length === 1 ? "jail " : "jails "}
      {file.sections.map((name, i) => {
        const disabled = file.disabled.includes(name);
        const stopped =
          !disabled && running !== undefined && !running.has(name);
        return (
          <Fragment key={name}>
            {i > 0 ? ", " : null}
            {name}
            {disabled ? (
              <span className="text-faint"> (disabled)</span>
            ) : stopped ? (
              <span className="text-warn"> (not running)</span>
            ) : null}
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * One file in a list: its name, what it is, and how big and how old. One line where there is
 * room; on a phone the name and its age on top, and what it is under them at the full width,
 * rather than squeezed into a column between the two.
 */
function FileRow({
  href,
  name,
  about,
  size: bytes,
  modified,
}: {
  href: string;
  name: string;
  about: ReactNode;
  /** Neither, for a settings file not made yet. */
  size?: number;
  modified?: number;
}) {
  return (
    <Link
      href={href}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 px-(--h-padding) py-2.5 hover:bg-fill sm:grid-cols-[auto_minmax(0,1fr)_auto]"
    >
      <span className="col-start-1 row-start-1 truncate font-mono text-sm">
        {name}
      </span>
      {about ? (
        <span className="col-span-2 row-start-2 text-xs text-muted sm:col-span-1 sm:col-start-2 sm:row-start-1">
          {about}
        </span>
      ) : null}
      <span className="col-start-2 row-start-1 text-xs whitespace-nowrap text-faint sm:col-start-3">
        {modified === undefined ? (
          "not made: create"
        ) : (
          <>
            <span className="hidden sm:inline">
              {size(bytes ?? 0)}, changed{" "}
            </span>
            {ago(modified)}
          </>
        )}
      </span>
    </Link>
  );
}

/** fail2ban's own filters and actions, to read, and to start an override from. */
function StockList() {
  const stock = useQuery({ queryKey: qk.stock, queryFn: getStock });
  const [filter, setFilter] = useState("");
  const groups = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const pick = (names: string[]) =>
      f ? names.filter((n) => n.toLowerCase().includes(f)) : names;
    const s = stock.data;
    return s
      ? [
          { title: "Filters", dir: "filter.d/", names: pick(s.filters) },
          { title: "Actions", dir: "action.d/", names: pick(s.actions) },
          { title: "Configuration", dir: "", names: pick(s.other) },
        ]
      : [];
  }, [stock.data, filter]);
  const total = groups.reduce((n, g) => n + g.names.length, 0);

  return (
    <Panel title="fail2ban's own" state={stock} dummy={<DummyRows count={2} />}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          What the engine&rsquo;s fail2ban package came with, read-only. A jail
          names these by their name without{" "}
          <code className="font-mono text-xs">.conf</code>; override one from
          its page.
        </p>
        <SearchField
          placeholder="Find a filter or an action"
          aria-label="Find a stock filter or action"
          className="w-full sm:w-72"
          value={filter}
          onChange={setFilter}
        />
        {total === 0 ? (
          <p className="text-sm text-faint">
            {filter ? "Nothing by that name." : "The engine has none to show."}
          </p>
        ) : (
          groups
            .filter((g) => g.names.length > 0)
            .map((g) => (
              <details
                key={g.title}
                open={!!filter}
                className="rounded-lg border border-line bg-bg"
              >
                <summary className="cursor-pointer px-(--h-padding) py-2 text-sm select-none hover:bg-fill">
                  {g.title} <span className="text-faint">{g.names.length}</span>
                </summary>
                <ul className="grid grid-cols-1 gap-x-4 border-t border-line px-(--h-padding) py-2 sm:grid-cols-2 lg:grid-cols-3">
                  {g.names.map((n) => (
                    <li key={n}>
                      <Link
                        href={paths.stock(g.dir + n)}
                        className="font-mono text-xs leading-6 text-muted hover:text-fg hover:underline"
                      >
                        {n.replace(/\.conf$/, "")}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            ))
        )}
      </div>
    </Panel>
  );
}
