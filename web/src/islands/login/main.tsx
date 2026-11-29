import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "@app/main.css";
import { Boundary } from "@app/components/Boundary";
import { LinkPage } from "@app/islands/login/LinkPage";
import { Login } from "@app/islands/login/Login";

/** Two pages, told apart by path: the sign-in, and what a link opens, its token the fragment. */
const page =
  window.location.pathname === "/password" ? (
    <LinkPage token={window.location.hash.slice(1)} />
  ) : (
    <Login />
  );

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Boundary page>{page}</Boundary>
  </StrictMode>,
);
