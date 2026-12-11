// The assistant built from the seeded shop: the prompt states what the database says,
// and the tool schemas the model sees match what the server validates.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { loadShopProfile, type ShopProfile } from "@/db/shop-profile";
import { parseVapiMessage, promptVersionOf } from "@/lib/vapi";
import { buildAssistant, PROMPT_VERSION } from "./assistant";
import { toolArgs } from "./tools";
import { SHOP } from "../../test/helpers";

let shop: ShopProfile;
let assistant: ReturnType<typeof buildAssistant>;
let prompt: string;

beforeAll(async () => {
  shop = await loadShopProfile(db, SHOP);
  assistant = buildAssistant(shop, { serverBaseUrl: "https://chairside.example", credentialId: "cred_123" });
  prompt = assistant.model.messages[0].content;
});
afterAll(() => db.destroy());

describe("shop profile", () => {
  it("reads hours, stylists and who does what from the seed", () => {
    expect(shop.hours.map((h) => h.weekday)).toEqual([2, 3, 4, 5, 6]);
    expect(shop.stylists.find((s) => s.name === "Jordan")?.weekdays).toEqual([2, 3, 4, 5]);
    expect(shop.services.find((s) => s.slug === "extensions")).toMatchObject({ requiresConsult: true, stylists: ["Priya"] });
  });
});

describe("prompt", () => {
  it("lists every bookable service with its slug and price", () => {
    expect(prompt).toContain("Men's cut (`mens-cut`): $45, 30 minutes. Jordan.");
    expect(prompt).toContain("Balayage (`balayage`): $250, 180 minutes. Maya.");
    expect(prompt).toContain("Free consult (`consult`): free, 15 minutes, with Maya or Priya.");
  });

  it("puts consult-only services in their own section, with no price", () => {
    const section = prompt.split("can never be booked directly:")[1].split("\n\n")[0];
    expect(section).toContain("Color correction (`color-correction`): consults with Maya.");
    expect(section).toContain("Extensions (`extensions`): consults with Priya.");
    expect(section).not.toMatch(/\$|\d+ minutes/);
  });

  it("states hours and closed days", () => {
    expect(prompt).toContain("- Tuesday: 10am to 7pm");
    expect(prompt).toContain("Closed Monday and Sunday.");
  });

  it("gets today's date from Vapi at call time, in the shop's timezone", () => {
    const liquid = prompt.match(/\{\{.*?\}\}/g) ?? [];
    expect(liquid).toHaveLength(3); // any other {{ would be mangled by Vapi's templating
    for (const tag of liquid) expect(tag).toContain('"America/Los_Angeles"');
    expect(prompt).toContain('{{"now" | date: "%Y-%m-%d", "America/Los_Angeles"}}');
  });
});

describe("tools", () => {
  const fnTools = () => assistant.model.tools.filter((t) => t.type === "function");

  it("exposes every server tool plus endCall", () => {
    expect(fnTools().map((t) => t.function.name).sort()).toEqual(Object.keys(toolArgs).sort());
    expect(assistant.model.tools.some((t) => t.type === "endCall")).toBe(true);
  });

  it("generates parameters from the same schemas the server validates", () => {
    const book = fnTools().find((t) => t.function.name === "book_appointment")!.function.parameters;
    expect(book.required).toEqual(["service", "stylist", "starts_at", "client_name", "client_phone"]);
    const avail = fnTools().find((t) => t.function.name === "check_availability")!.function.parameters;
    expect(avail.required).toEqual(["service", "date_from"]);
    expect(JSON.stringify(avail)).not.toContain("$schema");
  });

  it("gives every property a single type, as Vapi requires", () => {
    for (const t of fnTools()) {
      for (const [key, prop] of Object.entries(t.function.parameters.properties as Record<string, { type?: unknown }>)) {
        expect(typeof prop.type, `${t.function.name}.${key}`).toBe("string");
      }
    }
    const avail = fnTools().find((t) => t.function.name === "check_availability")!.function.parameters;
    expect((avail.properties as Record<string, unknown>).date_to).toEqual({
      type: "string",
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "Last date to search, inclusive. Defaults to date_from. At most 14 days.",
    });
  });

  it("sends tool calls and webhooks to this app with the signing credential", () => {
    for (const t of fnTools()) expect(t.server).toEqual({ url: "https://chairside.example/api/tools", timeoutSeconds: 20, credentialId: "cred_123" });
    expect(assistant.server.url).toBe("https://chairside.example/api/webhooks/vapi");
  });
});

it("carries the prompt version where the webhook and tool routes read it", () => {
  const message = parseVapiMessage({ message: { type: "status-update", assistant } })!;
  expect(promptVersionOf(message)).toBe(PROMPT_VERSION);
});
