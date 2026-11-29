import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@app/api/transport";
import { Login } from "@app/islands/login/Login";

const postAuthLogin = vi.fn();
const leaveFor = vi.fn();

vi.mock("@app/api/actions", () => ({
  postAuthLogin: (body: unknown) => postAuthLogin(body),
}));
vi.mock("@app/leave", () => ({ leaveFor: (path: string) => leaveFor(path) }));

afterEach(() => vi.clearAllMocks());

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("signing in", () => {
  it("goes to the overview once the name and password match", async () => {
    postAuthLogin.mockResolvedValue(undefined);
    render(<Login />);
    type("Name", "keeper");
    type("Password", "a good password");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(leaveFor).toHaveBeenCalledWith("/"));
    expect(postAuthLogin).toHaveBeenCalledWith({
      name: "keeper",
      password: "a good password",
    });
  });

  it("says what the server said when they do not", async () => {
    postAuthLogin.mockRejectedValue(
      new ApiError(
        401,
        "unauthenticated",
        "That name and password do not match.",
      ),
    );
    render(<Login />);
    type("Name", "keeper");
    type("Password", "not it");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(
      await screen.findByText("That name and password do not match."),
    ).toBeTruthy();
    expect(leaveFor).not.toHaveBeenCalled();
  });
});
