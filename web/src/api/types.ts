/** The engine's answers, as docs/api.md describes them. Times are Unix seconds. */

export type DaemonState = {
  /** "not answering": there, and answering nothing on its socket; restarted if it goes on. */
  state: "starting" | "running" | "not answering" | "stopped";
  version: string;
  pid: number;
  since: number;
  restarts: number;
  lastExit: string;
};

export type Engine = { version: string; fail2ban: DaemonState };

/** Who the web says this is: its version, and the label F2B_LABEL gives it, or "". */
export type Me = {
  ok: boolean;
  version: string;
  label: string;
  /** Who is signed in. */
  admin: { id: string; name: string };
};

/** Somebody who may sign in: a name and a password of their own. */
export type Admin = {
  id: string;
  name: string;
  created: number;
  /** False for one whose password was reset, until they set another, or once its link lapses. */
  hasPassword: boolean;
  /** When one of their sessions was last used, or 0 with none. */
  lastSeen: number;
};

export type LinkKind = "admin" | "invitation" | "reset";

/** A link an admin made, letting somebody in or setting a reset admin's password. */
export type Invitation = {
  id: string;
  kind: Exclude<LinkKind, "admin">;
  /** Who it is for: a reset's admin, or the name an invitation was made for; "" when the invitee chooses. */
  name: string;
  /** Who made it, "" from the command line. */
  by: string;
  created: number;
  expires: number;
};

/** What a link's page is told before anybody types a password into it. */
export type LinkInfo = { kind: LinkKind; name: string; expires: number };

/** One of the signed-in admin's sessions: a browser signed in as them. */
export type SessionInfo = {
  id: string;
  /** This browser's. */
  current: boolean;
  /** Where it was last used from. */
  ip: string;
  /** A guess, from userAgent. */
  device: string;
  userAgent: string;
  created: number;
  lastSeen: number;
  expires: number;
};

export type Kind = "jails" | "filters" | "actions" | "settings";

export type FileRef = { kind: Kind; name: string };

export type Jail = {
  name: string;
  failedNow: number;
  failedTotal: number;
  bannedNow: number;
  bannedTotal: number;
  logs: string[];
  findTime: number;
  banTime: number;
  maxRetry: number;
  file: FileRef | null;
  /** The filter it names, without options, or its own name. */
  filter: string;
  /** Its color's number, from 1, which it keeps. */
  color: number;
};

export type Ban = {
  id: number;
  jail: string;
  ip: string;
  at: number;
  /** Seconds; -1 is for good. */
  duration: number;
  count: number;
  failures: number;
  matches: string[];
};

/** A ban in force; until is 0 for for good, or when the database does not say. */
export type CurrentBan = Ban & { until: number };

export type Stats = {
  days: number;
  from: number;
  jails: string[];
  /** Each jail's color's number, from 1, which it keeps. */
  colors: Record<string, number>;
  perDay: { day: string; total: number; byJail: Record<string, number> }[];
  bans: number;
  ips: number;
  repeat: number;
  lastDay: number;
  top: { ip: string; bans: number; last: number; jails: string[] }[];
};

export type File = {
  kind: Kind;
  name: string;
  size: number;
  modified: number;
  version: string;
  sections: string[];
  /** Sections its own enabled turns off, theirs or else its [DEFAULT]'s. */
  disabled: string[];
};

export type Result = { ok: boolean; output: string };

/** What a save, a delete or a rename did: the file, the others changed with it, the reload. */
export type Applied = { file: File | null; also: FileRef[]; reload: Result };

export type Stock = { filters: string[]; actions: string[]; other: string[] };

/**
 * A directory or a file among the logs the engine reads: what is mounted into it read-only, and
 * where the running jails read theirs.
 */
export type LogEntry = {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  modified: number;
  /** The running jails that read it. */
  jails: string[];
  /** On a place logs are read from only: why it is one. */
  source?: "mount" | "jail";
};

export type LogDir = {
  entry: LogEntry;
  entries: LogEntry[];
  more: boolean;
  /** A file's last lines, when asked for. */
  lines?: string[];
};

/** What an API token may do on /api/v1. */
export type Scope = "read" | "write";

/** An API token as the web lists it: never its secret. Times are Unix seconds, 0 for never. */
export type Token = {
  id: string;
  name: string;
  scope: Scope;
  created: number;
  lastUsed: number;
  expires: number;
  /** Seconds it lasts unused. */
  idle: number;
  /** When it stops working at the latest, unused from now. */
  ends: number;
  expired: boolean;
  /** An agent access link's: listed while it works, and gone once it does not. */
  temporary: boolean;
};

/** How long a token lasts, and how long unused: the web's keys for them. */
export type Lifetime = "1d" | "1w" | "30d" | "90d" | "180d" | "1y" | "never";

/** What the filter made of a line: "" where fail2ban-regex did not say. */
export type Verdict = "matched" | "ignored" | "missed" | "";

export type RegexLine = { text: string; verdict: Verdict };

export type RegexResult = {
  ok: boolean;
  /** What fail2ban-regex said, without the lines, which lines has. */
  output: string;
  /** Each line tried, in order. */
  lines: RegexLine[];
  summary: {
    lines: number;
    ignored: number;
    matched: number;
    missed: number;
  } | null;
};

export type LogPage = {
  epoch: string;
  last: number;
  lines: { seq: number; text: string }[];
};
