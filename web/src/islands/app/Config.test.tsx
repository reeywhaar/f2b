import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { File } from "@app/api/types";
import { Files } from "@app/islands/app/Config";
import { mount } from "@app/test/harness";

const jail = (name: string, sections: string[], disabled: string[] = []) =>
  ({
    kind: "jails",
    name,
    size: 64,
    modified: Math.floor(Date.now() / 1000) - 60,
    version: "v1",
    sections,
    disabled,
  }) as File;

const files = [
  jail("cookie-snitches.local", ["cookie-snitches"]),
  jail("clock-dwarfs.local", ["clock-dwarfs"], ["clock-dwarfs"]),
  jail("weather.local", ["puddle-splashers", "moon-borrowers"]),
];

// A row's line about its jails, whole.
const about = (row: string) =>
  screen.getByText(row).closest("a")!.textContent ?? "";

describe("the jail files", () => {
  it("say which jails are disabled, and which fail2ban does not run though nothing turns them off", () => {
    mount(
      <Files
        files={files}
        kind="jails"
        dir="jail.d"
        running={new Set(["cookie-snitches", "puddle-splashers"])}
      />,
    );
    expect(about("cookie-snitches.local")).toContain("jail cookie-snitches");
    expect(about("cookie-snitches.local")).not.toMatch(/disabled|running/);
    expect(about("clock-dwarfs.local")).toContain(
      "jail clock-dwarfs (disabled)",
    );
    expect(about("weather.local")).toContain(
      "jails puddle-splashers, moon-borrowers (not running)",
    );
  });

  it("say only what the files say while fail2ban's own list is not known", () => {
    mount(<Files files={files} kind="jails" dir="jail.d" />);
    expect(about("clock-dwarfs.local")).toContain("(disabled)");
    expect(about("weather.local")).not.toContain("not running");
  });
});
