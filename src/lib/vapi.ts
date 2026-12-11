import { createHmac, timingSafeEqual } from "node:crypto";

// Vapi server messages: signature verification and the few fields we read.
// Payloads are loosely typed on purpose: Vapi adds fields freely, and we only
// trust what we pull out and validate here.

/** Retries reuse the original timestamp, so this has to cover Vapi's backoff, not just clock skew. */
export const SIGNATURE_TOLERANCE_MS = 5 * 60_000;

/**
 * Verifies Vapi's HMAC credential with its defaults: sha256, hex, headers
 * x-signature / x-timestamp (Unix ms), signed payload "{timestamp}.{body}".
 * Must run on the raw body, before JSON parsing.
 */
export function verifyVapiSignature(
  rawBody: string,
  headers: Headers,
  secret: string | undefined,
  now: number = Date.now(),
): boolean {
  if (!secret) return false; // fail closed when unconfigured
  const signature = headers.get("x-signature");
  const timestamp = headers.get("x-timestamp");
  if (!signature || !timestamp || !/^\d+$/.test(timestamp)) return false;
  // Documented as Unix ms, but seconds are common for HMAC webhooks; a ms value is > 1e12.
  const sentAt = Number(timestamp) < 1e12 ? Number(timestamp) * 1000 : Number(timestamp);
  if (Math.abs(now - sentAt) > SIGNATURE_TOLERANCE_MS) return false;

  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest();
  const given = Buffer.from(signature.replace(/^sha256=/, ""), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** For tests and local scripts that simulate Vapi. */
export function signVapiBody(rawBody: string, secret: string, timestamp: number = Date.now()) {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return { "x-signature": signature, "x-timestamp": String(timestamp) };
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);

export interface VapiMessage {
  type: string;
  callId: string | undefined;
  raw: Obj;
}

export function parseVapiMessage(body: unknown): VapiMessage | null {
  const message = obj(obj(body)?.message);
  const type = str(message?.type);
  if (!message || !type) return null;
  return { type, callId: str(obj(message.call)?.id), raw: message };
}

/**
 * The prompt version rides on the assistant's metadata (set when the assistant
 * is built from src/agent). Where it lands in the payload depends on how the
 * call was started, so check the likely spots. "unknown" is recorded rather
 * than guessed, so a missing version shows up in the data.
 */
export function promptVersionOf(m: VapiMessage): string {
  const call = obj(m.raw.call);
  const candidates = [
    obj(obj(m.raw.assistant)?.metadata)?.promptVersion,
    obj(obj(call?.assistant)?.metadata)?.promptVersion,
    obj(obj(call?.assistantOverrides)?.metadata)?.promptVersion,
    obj(call?.metadata)?.promptVersion,
  ];
  return candidates.map(str).find(Boolean) ?? "unknown";
}

export interface ToolCall {
  id: string;
  name: string;
  args: unknown; // validated per tool
}

export function toolCallsOf(m: VapiMessage): ToolCall[] {
  const list = Array.isArray(m.raw.toolCallList) ? m.raw.toolCallList : [];
  return list.flatMap((item): ToolCall[] => {
    const fn = obj(obj(item)?.function);
    const id = str(obj(item)?.id);
    const name = str(fn?.name);
    if (!id || !name) return [];
    let args: unknown = fn?.arguments ?? {};
    // Documented as an object; OpenAI-style models send a JSON string, so accept both.
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        args = null;
      }
    }
    return [{ id, name, args }];
  });
}

export interface EndOfCallReport {
  startedAt: Date | null;
  endedAt: Date | null;
  endedReason: string | null;
  summary: string | null;
  transcript: unknown[] | null;
  costCents: number | null;
}

export function endOfCallReportOf(m: VapiMessage): EndOfCallReport {
  const artifact = obj(m.raw.artifact);
  const date = (v: unknown) => {
    const d = str(v) ? new Date(v as string) : null;
    return d && !Number.isNaN(d.getTime()) ? d : null;
  };
  const cost = typeof m.raw.cost === "number" && Number.isFinite(m.raw.cost) ? m.raw.cost : null;
  return {
    startedAt: date(m.raw.startedAt),
    endedAt: date(m.raw.endedAt),
    endedReason: str(m.raw.endedReason) ?? null,
    // Only present if an analysis plan is configured; post-call extraction fills the gap later.
    summary: str(obj(m.raw.analysis)?.summary) ?? null,
    transcript: Array.isArray(artifact?.messages) ? artifact.messages : null,
    costCents: cost === null ? null : Math.round(cost * 100),
  };
}

export const statusOf = (m: VapiMessage) => str(m.raw.status) ?? null;
