import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DaemonState } from "@app/api/types";
import { StateDot, stateWords } from "@app/islands/app/state";

const now = Math.floor(Date.now() / 1000);
const quiet: DaemonState = {
  state: "not answering",
  version: "1.1.0",
  pid: 7,
  since: now - 300,
  restarts: 0,
  lastExit: "",
};

describe("a fail2ban that is not answering", () => {
  it("is said so, and that it is restarted if it goes on", () => {
    expect(stateWords(quiet)).toBe(
      "fail2ban not answering, since 5m ago: it is restarted if it goes on",
    );
  });

  it("is a red dot that pulses, not a green one", () => {
    const { container } = render(<StateDot state="not answering" />);
    const dot = container.querySelector("span")!;
    expect(dot.className).toContain("bg-accent");
    expect(dot.className).toContain("animate-pulse");
  });
});
