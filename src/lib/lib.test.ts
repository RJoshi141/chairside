import { describe, expect, it } from "vitest";
import { normalizeUsPhone } from "./phone";
import { onePerStartTime, pickSpread } from "./slots";
import { formatSlotLabel, localDate } from "./time";

describe("normalizeUsPhone", () => {
  it.each([
    ["(503) 555-0100", "+15035550100"],
    ["503 555 0100", "+15035550100"],
    ["1-503-555-0100", "+15035550100"],
    ["+1 503.555.0100", "+15035550100"],
  ])("%s -> %s", (input, out) => expect(normalizeUsPhone(input)).toBe(out));

  it.each(["555-0100", "44 20 7946 0958", ""])("rejects %s", (input) => expect(normalizeUsPhone(input)).toBeNull());
});

describe("time formatting", () => {
  const at = new Date("2026-12-16T18:00:00Z"); // 10am Pacific
  it("labels in the shop timezone", () => {
    expect(formatSlotLabel(at, "America/Los_Angeles")).toBe("Wednesday, December 16 at 10:00 AM");
  });
  it("uses the shop-local date, not UTC", () => {
    expect(localDate(new Date("2026-12-17T05:00:00Z"), "America/Los_Angeles")).toBe("2026-12-16");
  });
});

describe("slot selection", () => {
  const at = (h: number, m = 0, stylistId = "a") => ({ stylistId, startsAt: new Date(Date.UTC(2026, 11, 16, h, m)) });
  const everyQuarter = Array.from({ length: 33 }, (_, i) => at(10 + Math.floor(i / 4), (i % 4) * 15)); // 10:00..18:00

  it("spreads options across the day instead of back to back", () => {
    const picked = pickSpread(everyQuarter, 3).map((c) => c.startsAt.getUTCHours() + c.startsAt.getUTCMinutes() / 60);
    expect(picked).toEqual([10, 12.75, 15.5]);
  });

  it("returns everything when there are few openings", () => {
    expect(pickSpread(everyQuarter.slice(0, 2), 3)).toHaveLength(2);
  });

  it("backfills when openings cluster at one end", () => {
    const clustered = [at(10), at(10, 15), at(10, 30), at(18)];
    expect(pickSpread(clustered, 3).map((c) => c.startsAt.getUTCHours() * 100 + c.startsAt.getUTCMinutes()))
      .toEqual([1000, 1015, 1800]);
  });

  it("keeps the first (least loaded) stylist per start time", () => {
    const rows = [at(10, 0, "maya"), at(10, 0, "jordan"), at(10, 15, "jordan")];
    expect(onePerStartTime(rows).map((r) => r.stylistId)).toEqual(["maya", "jordan"]);
  });
});
