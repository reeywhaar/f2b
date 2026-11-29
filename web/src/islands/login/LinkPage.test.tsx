import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@app/api/transport";
import { LinkPage } from "@app/islands/login/LinkPage";

const postAuthLinkCheck = vi.fn();
const postAuthLink = vi.fn();
const leaveFor = vi.fn();

vi.mock("@app/api/actions", () => ({
  postAuthLinkCheck: (b: unknown) => postAuthLinkCheck(b),
  postAuthLink: (b: unknown) => postAuthLink(b),
}));
vi.mock("@app/leave", () => ({ leaveFor: (path: string) => leaveFor(path) }));

afterEach(() => vi.clearAllMocks());

const expires = Math.floor(Date.now() / 1000) + 86400;
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("a link's page", () => {
  it("makes the first admin from a name and a password, and signs in", async () => {
    postAuthLinkCheck.mockResolvedValue({ kind: "admin", name: "", expires });
    postAuthLink.mockResolvedValue(undefined);
    render(<LinkPage token="tok" />);
    expect(await screen.findByText("Make an admin")).toBeTruthy();
    expect(postAuthLinkCheck).toHaveBeenCalledWith({ token: "tok" });
    type("Name", "ada");
    type("Password", "a long one");
    type("The password again", "a long one");
    fireEvent.click(screen.getByRole("button", { name: "Save and sign in" }));
    await waitFor(() => expect(leaveFor).toHaveBeenCalledWith("/"));
    expect(postAuthLink).toHaveBeenCalledWith({
      token: "tok",
      name: "ada",
      password: "a long one",
    });
  });

  it("asks a reset only for the password, its name in a field a password manager reads", async () => {
    postAuthLinkCheck.mockResolvedValue({
      kind: "reset",
      name: "eve",
      expires,
    });
    postAuthLink.mockResolvedValue(undefined);
    render(<LinkPage token="tok" />);
    expect(await screen.findByText("Set a new password")).toBeTruthy();
    const name = screen.getByDisplayValue<HTMLInputElement>("eve");
    expect(name.readOnly).toBe(true);
    // Not disabled: a disabled field is left out of the form, and a password manager with it.
    expect(name.disabled).toBe(false);
    expect(name.autocomplete).toBe("username");
    type("Password", "eve's second");
    type("The password again", "eve's second");
    fireEvent.click(screen.getByRole("button", { name: "Save and sign in" }));
    await waitFor(() =>
      expect(postAuthLink).toHaveBeenCalledWith({
        token: "tok",
        name: "eve",
        password: "eve's second",
      }),
    );
  });

  it("catches two passwords that are not the same before sending either", async () => {
    postAuthLinkCheck.mockResolvedValue({
      kind: "invitation",
      name: "",
      expires,
    });
    render(<LinkPage token="tok" />);
    expect(await screen.findByText("You are invited")).toBeTruthy();
    type("Name", "bea");
    type("Password", "one password");
    type("The password again", "another one");
    fireEvent.click(screen.getByRole("button", { name: "Save and sign in" }));
    expect(
      await screen.findByText("The two passwords are not the same."),
    ).toBeTruthy();
    expect(postAuthLink).not.toHaveBeenCalled();
  });

  it("says a link works no longer before anything is typed into it", async () => {
    postAuthLinkCheck.mockRejectedValue(
      new ApiError(404, "not_found", "That link has been used."),
    );
    render(<LinkPage token="tok" />);
    expect(
      await screen.findByText(
        /That link has been used, revoked or has expired/,
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Password")).toBeNull();
  });
});
