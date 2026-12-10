// Domain functions return results instead of throwing for expected failures.
// Messages are written for the agent: they're passed through in tool responses.
export type ErrorCode =
  | "invalid_input"
  | "unknown_service"
  | "requires_consult"
  | "unknown_stylist"
  | "stylist_does_not_offer_service"
  | "slot_unavailable"
  | "invalid_phone"
  | "not_found";

export type Fail = { ok: false; error: ErrorCode; message: string };
export type Result<T> = ({ ok: true } & T) | Fail;

export const fail = (error: ErrorCode, message: string): Fail => ({ ok: false, error, message });

export function pgCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err ? String((err as { code: unknown }).code) : undefined;
}
