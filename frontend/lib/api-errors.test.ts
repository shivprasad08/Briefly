import { describe, expect, it } from "vitest";
import { ApiError, isBusyError, readError } from "./api";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

describe("readError", () => {
  it("reads the busy message and retry_after from a 429", async () => {
    const error = await readError(
      json(429, { detail: "Briefly is busy right now. Try again in 25 seconds.", retry_after: 25 }, { "Retry-After": "25" }),
    );
    expect(error.status).toBe(429);
    expect(error.message).toBe("Briefly is busy right now. Try again in 25 seconds.");
    expect(error.retryAfter).toBe(25);
    expect(isBusyError(error)).toBe(true);
  });

  it("falls back to the Retry-After header", async () => {
    const error = await readError(json(429, { detail: "Busy" }, { "Retry-After": "7" }));
    expect(error.retryAfter).toBe(7);
  });

  it("is not a busy error without a wait or for other statuses", async () => {
    expect(isBusyError(await readError(json(500, { detail: "Something went wrong" })))).toBe(false);
    expect(isBusyError(new ApiError(429, "Too many sign-in attempts"))).toBe(false);
  });

  it("joins FastAPI validation messages", async () => {
    const error = await readError(json(422, { detail: [{ msg: "field required" }, { msg: "too short" }] }));
    expect(error.message).toBe("field required; too short");
    expect(error.retryAfter).toBeNull();
  });
});
