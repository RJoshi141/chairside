import { describe, expect, it } from "vitest";
import { endOfCallReportOf, parseVapiMessage, promptVersionOf, signVapiBody, toolCallsOf, verifyVapiSignature } from "./vapi";

const SECRET = "s3cret";
const BODY = JSON.stringify({ message: { type: "status-update", status: "in-progress", call: { id: "c1" } } });
const NOW = 1_800_000_000_000;

const headers = (h: Record<string, string>) => new Headers(h);

describe("verifyVapiSignature", () => {
  it("accepts a body signed with the shared secret", () => {
    expect(verifyVapiSignature(BODY, headers(signVapiBody(BODY, SECRET, NOW)), SECRET, NOW)).toBe(true);
  });

  it("accepts a sha256= prefix", () => {
    const h = signVapiBody(BODY, SECRET, NOW);
    expect(verifyVapiSignature(BODY, headers({ ...h, "x-signature": `sha256=${h["x-signature"]}` }), SECRET, NOW)).toBe(true);
  });

  it("rejects a tampered body", () => {
    const h = signVapiBody(BODY, SECRET, NOW);
    expect(verifyVapiSignature(BODY.replace("in-progress", "ended"), headers(h), SECRET, NOW)).toBe(false);
  });

  it("rejects the wrong secret", () => {
    expect(verifyVapiSignature(BODY, headers(signVapiBody(BODY, "other", NOW)), SECRET, NOW)).toBe(false);
  });

  it("accepts a timestamp in seconds as well as milliseconds", () => {
    const seconds = Math.floor(NOW / 1000);
    expect(verifyVapiSignature(BODY, headers(signVapiBody(BODY, SECRET, seconds)), SECRET, NOW)).toBe(true);
    expect(verifyVapiSignature(BODY, headers(signVapiBody(BODY, SECRET, seconds - 600)), SECRET, NOW)).toBe(false);
  });

  it("rejects a stale timestamp, which would allow replays", () => {
    const h = signVapiBody(BODY, SECRET, NOW - 10 * 60_000);
    expect(verifyVapiSignature(BODY, headers(h), SECRET, NOW)).toBe(false);
  });

  it("rejects missing headers and malformed signatures", () => {
    expect(verifyVapiSignature(BODY, headers({}), SECRET, NOW)).toBe(false);
    expect(verifyVapiSignature(BODY, headers({ "x-signature": "zz", "x-timestamp": String(NOW) }), SECRET, NOW)).toBe(false);
  });

  it("fails closed when no secret is configured", () => {
    expect(verifyVapiSignature(BODY, headers(signVapiBody(BODY, "", NOW)), undefined, NOW)).toBe(false);
  });
});

describe("message parsing", () => {
  it("accepts tool arguments as an object or a JSON string", () => {
    const m = parseVapiMessage({
      message: {
        type: "tool-calls",
        call: { id: "c1" },
        toolCallList: [
          { id: "t1", function: { name: "find_appointments", arguments: { client_phone: "5035550100" } } },
          { id: "t2", function: { name: "find_appointments", arguments: '{"client_phone":"5035550101"}' } },
          { id: "t3", function: { name: "find_appointments", arguments: "{not json" } },
        ],
      },
    })!;
    expect(toolCallsOf(m).map((c) => c.args)).toEqual([
      { client_phone: "5035550100" }, { client_phone: "5035550101" }, null,
    ]);
  });

  it("reads the prompt version from assistant metadata, else records unknown", () => {
    const withVersion = parseVapiMessage({ message: { type: "x", assistant: { metadata: { promptVersion: "v3" } } } })!;
    const onCall = parseVapiMessage({ message: { type: "x", call: { assistant: { metadata: { promptVersion: "v4" } } } } })!;
    expect(promptVersionOf(withVersion)).toBe("v3");
    expect(promptVersionOf(onCall)).toBe("v4");
    expect(promptVersionOf(parseVapiMessage({ message: { type: "x" } })!)).toBe("unknown");
  });

  it("pulls the end-of-call fields and converts cost to cents", () => {
    const m = parseVapiMessage({
      message: {
        type: "end-of-call-report",
        startedAt: "2026-12-16T18:00:00.000Z",
        endedAt: "nonsense",
        endedReason: "customer-ended-call",
        cost: 0.1234,
        analysis: { summary: "Booked a cut." },
        artifact: { messages: [{ role: "user", message: "hi" }] },
      },
    })!;
    expect(endOfCallReportOf(m)).toEqual({
      startedAt: new Date("2026-12-16T18:00:00.000Z"),
      endedAt: null,
      endedReason: "customer-ended-call",
      summary: "Booked a cut.",
      transcript: [{ role: "user", message: "hi" }],
      costCents: 12,
    });
  });

  it("returns null for bodies without a typed message", () => {
    expect(parseVapiMessage({})).toBeNull();
    expect(parseVapiMessage({ message: {} })).toBeNull();
    expect(parseVapiMessage("nope")).toBeNull();
  });
});
