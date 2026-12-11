import { z } from "zod";
import type { ShopProfile } from "@/db/shop-profile";
import { toolArgs, type ToolName } from "./tools";
import * as v1 from "./prompts/v1";

// The Vapi assistant, built from code so the prompt, tools and version travel
// together. Saved to Vapi rather than sent inline: Vapi only attaches the
// signing credential to server URLs saved in its org configuration.

export const CURRENT_PROMPT = v1;
export const PROMPT_VERSION = CURRENT_PROMPT.VERSION;

// Sonnet for the consult judgment calls; evals will say whether Haiku holds up for lower latency.
export const DEFAULT_MODEL = "claude-sonnet-5-5";

const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  check_availability:
    "Find open appointment times for a bookable service. Returns up to three options spread across the window, each with stylist, startsAt and a spoken label. Search one day or a short range.",
  book_appointment:
    "Book a slot the caller confirmed. Use the stylist and startsAt from a check_availability result exactly as given. Consult-only services are refused.",
  find_appointments:
    "Look up a caller's upcoming appointments by the phone number they're booked under. Returns appointment ids for reschedule and cancel.",
  reschedule_appointment:
    "Move an existing appointment to a new slot from check_availability. Keeps the same service.",
  cancel_appointment: "Cancel an existing appointment after the caller confirms which one.",
  request_callback:
    "Queue a callback from the shop owner, for a declined consult or anything you can't handle. Include what the caller wants in their own words.",
};

// Spoken as the tool starts, so the line isn't silent while it runs. Cancel and
// callback have none: the agent has just confirmed with the caller, and a filler would sound redundant.
const WAIT_MESSAGES: Partial<Record<ToolName, string>> = {
  check_availability: "Let me check.",
  book_appointment: "Booking that now.",
  find_appointments: "One moment while I look that up.",
  reschedule_appointment: "Moving that now.",
};

export interface AssistantOptions {
  serverBaseUrl: string; // public https URL of this app
  credentialId?: string; // Vapi HMAC credential for the signature check
  model?: string;
}

function server(url: string, credentialId?: string) {
  return { url, timeoutSeconds: 20, ...(credentialId ? { credentialId } : {}) };
}

type JsonSchema = Record<string, unknown>;

/**
 * Vapi wants a single `type` on every property and rejects zod's nullable forms
 * (`anyOf: [X, null]`, `type: [X, "null"]`). Nullable fields are all optional, so
 * the model just omits them; the server schema still accepts an explicit null.
 */
function forVapi(schema: JsonSchema): JsonSchema {
  const rest = { ...schema };
  delete rest.$schema;
  const props = rest.properties as Record<string, JsonSchema> | undefined;
  if (!props) return rest;
  const simplified = Object.fromEntries(
    Object.entries(props).map(([key, prop]) => {
      const { anyOf, type, description, ...other } = prop;
      if (Array.isArray(anyOf)) {
        const [only, ...more] = (anyOf as JsonSchema[]).filter((s) => s.type !== "null");
        if (more.length) throw new Error(`${key}: union types aren't supported by Vapi`);
        return [key, { ...only, ...other, ...(description ? { description } : {}) }];
      }
      if (Array.isArray(type)) {
        const [only, ...more] = type.filter((t) => t !== "null");
        if (more.length) throw new Error(`${key}: union types aren't supported by Vapi`);
        return [key, { ...other, type: only, ...(description ? { description } : {}) }];
      }
      return [key, prop];
    }),
  );
  return { ...rest, properties: simplified };
}

export function toolDefinitions(opts: AssistantOptions) {
  const toolsUrl = new URL("/api/tools", opts.serverBaseUrl).toString();
  const functionTools = (Object.keys(toolArgs) as ToolName[]).map((name) => {
    const parameters = forVapi(z.toJSONSchema(toolArgs[name], { io: "input" }) as JsonSchema);
    const wait = WAIT_MESSAGES[name];
    return {
      type: "function" as const,
      function: { name, description: TOOL_DESCRIPTIONS[name], parameters },
      server: server(toolsUrl, opts.credentialId),
      // Our own filler line, or none: an empty request-start keeps Vapi from adding a generic one.
      messages: [{ type: "request-start", content: wait ?? "" }],
    };
  });
  return [...functionTools, { type: "endCall" as const }];
}

export function buildAssistant(shop: ShopProfile, opts: AssistantOptions) {
  return {
    name: `${shop.name} receptionist`,
    firstMessage: `Hi, thanks for calling ${shop.name}. I'm the shop's automated receptionist. How can I help?`,
    firstMessageMode: "assistant-speaks-first",
    model: {
      provider: "anthropic",
      model: opts.model ?? DEFAULT_MODEL,
      messages: [{ role: "system", content: CURRENT_PROMPT.buildPrompt(shop) }],
      tools: toolDefinitions(opts),
      temperature: 0.3, // consistent behavior on the rules matters more than variety
    },
    server: server(new URL("/api/webhooks/vapi", opts.serverBaseUrl).toString(), opts.credentialId),
    serverMessages: ["status-update", "end-of-call-report"],
    endCallMessage: `Thanks for calling ${shop.name}. Bye!`,
    maxDurationSeconds: 600,
    metadata: { promptVersion: PROMPT_VERSION, shopTimezone: shop.timezone },
  };
}
