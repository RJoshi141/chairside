import { z } from "zod";

// Tool argument schemas. The server validates every call against these, and the
// same schemas become the JSON Schema the assistant sees, so the two can't drift.
// Descriptions are written for the model.

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Shop-local date, YYYY-MM-DD");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Shop-local time, HH:MM 24-hour");
const phone = z.string().min(7).describe("Caller's phone number as they said it; it's normalized on the server");
const service = z.string().min(1).describe("Service slug from the catalog, e.g. womens-cut, fade, consult");

export const toolArgs = {
  check_availability: z.object({
    service,
    stylist: z.string().nullish().describe('Stylist name, or omit / "anyone" for no preference'),
    date_from: date,
    date_to: date.nullish().describe("Last date to search, inclusive. Defaults to date_from. At most 14 days."),
    time_from: time.nullish().describe("Earliest start time wanted"),
    time_to: time.nullish().describe("Latest start time wanted (exclusive)"),
  }),
  book_appointment: z.object({
    service,
    stylist: z.string().min(1).describe("The stylist on the slot you offered"),
    starts_at: z.string().min(1).describe("The slot's starts_at exactly as check_availability returned it"),
    client_name: z.string().min(1),
    client_phone: phone,
  }),
  find_appointments: z.object({ client_phone: phone }),
  reschedule_appointment: z.object({
    appointment_id: z.string().min(1).describe("From find_appointments"),
    client_phone: phone,
    starts_at: z.string().min(1).describe("New slot's starts_at exactly as check_availability returned it"),
    stylist: z.string().nullish().describe("Only if the caller is switching stylists"),
  }),
  cancel_appointment: z.object({
    appointment_id: z.string().min(1).describe("From find_appointments"),
    client_phone: phone,
  }),
  request_callback: z.object({
    client_name: z.string().min(1),
    client_phone: phone,
    reason: z.enum(["consult_declined", "other"]).describe(
      "consult_declined: caller needs a consult service but didn't want a consult slot. other: anything the owner must handle.",
    ),
    service: service.nullish().describe("The consult service asked about, if any (color-correction, extensions)"),
    details: z.string().min(1).describe("What the caller wants, in their words, so the owner can call back prepared"),
  }),
} as const;

export type ToolName = keyof typeof toolArgs;
export type ToolArgs<T extends ToolName> = z.infer<(typeof toolArgs)[T]>;

export const isToolName = (name: string): name is ToolName => Object.hasOwn(toolArgs, name);
