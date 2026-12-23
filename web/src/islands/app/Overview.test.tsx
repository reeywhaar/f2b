import { screen } from "@testing-library/react";
import { expect, it } from "vitest";

import type { Jail } from "@app/api/types";
import { Jails } from "@app/islands/app/Overview";
import { mount } from "@app/test/harness";

it("a jail's count leads to who it has banned now", () => {
  const jail: Jail = {
    name: "clock-dwarfs",
    failedNow: 0,
    failedTotal: 9,
    bannedNow: 1,
    bannedTotal: 2,
    logs: ["/var/log/clocktower.log"],
    findTime: 900,
    banTime: 21600,
    maxRetry: 4,
    file: null,
    filter: "clock-dwarfs",
    color: 1,
  };
  mount(<Jails jails={[jail]} colors={new Map()} />);
  // The phone's card and the table, one of them hidden by the width.
  const links = screen.getAllByRole("link", {
    name: "Banned by clock-dwarfs: 1 now, 2 since fail2ban started",
  });
  expect(links).toHaveLength(2);
  for (const l of links) {
    expect(l.getAttribute("href")).toBe("/bans?jail=clock-dwarfs");
  }
});
