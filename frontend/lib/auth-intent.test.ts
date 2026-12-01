import { describe, expect, it } from "vitest";
import { config } from "../middleware";
import { AUTH_INTENT_PATHS, authIntentTarget } from "./auth-intent";

const at = (url: string) => {
  const u = new URL(url, "http://x");
  return authIntentTarget(u.pathname, u.searchParams);
};

describe("authIntentTarget", () => {
  it("serves a plain / as the landing page", () => {
    expect(at("/")).toBeNull();
    expect(at("/?utm_source=x")).toBeNull();
    expect(at("/?mode=unknown")).toBeNull();
  });

  it("sends old auth links on / to the auth pages", () => {
    expect(at("/?mode=login")).toBe("/sign-in");
    expect(at("/?mode=signup")).toBe("/sign-up");
    expect(at("/?mode=SignUp")).toBe("/sign-up");
    expect(at("/?mode=forgot")).toBe("/sign-in?mode=forgot");
    expect(at("/?mode=reset")).toBe("/sign-in?mode=forgot");
    expect(at("/?signup")).toBe("/sign-up");
    expect(at("/?login=1")).toBe("/sign-in");
  });

  it("maps guessed paths", () => {
    expect(at("/login")).toBe("/sign-in");
    expect(at("/register")).toBe("/sign-up");
    expect(at("/dashboard")).toBeNull();
  });
});

describe("middleware matcher", () => {
  it("covers every path the mapping handles", () => {
    expect([...config.matcher].sort()).toEqual([...AUTH_INTENT_PATHS].sort());
  });
});
