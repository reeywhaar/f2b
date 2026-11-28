import type { DaemonState } from "@app/api/types";
import { ago, span } from "@app/format";

/**
 * fail2ban's state as a dot: green running, amber starting, red and pulsing not answering, red
 * stopped or unreachable.
 */
export function StateDot({
  state,
}: {
  state: DaemonState["state"] | "unreachable" | undefined;
}) {
  const color =
    state === "running"
      ? "bg-good"
      : state === "starting"
        ? "bg-warn animate-pulse"
        : state === "not answering"
          ? "bg-accent animate-pulse"
          : state
            ? "bg-accent"
            : "bg-faint";
  return (
    <span
      aria-hidden="true"
      className={`size-2 shrink-0 rounded-full ${color}`}
    />
  );
}

/** fail2ban's state in a sentence. */
export function stateWords(s: DaemonState): string {
  const now = Date.now() / 1000;
  switch (s.state) {
    case "running":
      return `fail2ban ${s.version} running for ${span(now - s.since).split(" ")[0]}`;
    case "starting":
      return `fail2ban starting, since ${ago(s.since)}`;
    case "not answering":
      return `fail2ban not answering, since ${ago(s.since)}: it is restarted if it goes on`;
    case "stopped":
      return `fail2ban stopped ${ago(s.since)}${s.lastExit ? `: ${s.lastExit}` : ""}`;
  }
}
