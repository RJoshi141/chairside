"use client";

import Vapi from "@vapi-ai/web";
import { useEffect, useRef, useState } from "react";

type Status = "idle" | "connecting" | "live" | "ended";
type Line =
  | { kind: "speech"; role: "caller" | "receptionist"; text: string }
  | { kind: "tool"; text: string };

// What the receptionist is doing behind the scenes, in words a salon owner would use.
const TOOL_LABELS: Record<string, string> = {
  check_availability: "Checking availability",
  book_appointment: "Booking the appointment",
  find_appointments: "Looking up appointments",
  reschedule_appointment: "Rescheduling",
  cancel_appointment: "Cancelling",
  request_callback: "Adding to the callback queue",
};

export function CallPanel({ publicKey, assistantId }: { publicKey: string; assistantId: string }) {
  const vapiRef = useRef<Vapi | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [lines, setLines] = useState<Line[]>([]);
  const [partial, setPartial] = useState<{ role: "caller" | "receptionist"; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const vapi = new Vapi(publicKey);
    vapiRef.current = vapi;
    vapi.on("call-start", () => setStatus("live"));
    vapi.on("call-end", () => {
      setStatus("ended");
      setPartial(null);
    });
    vapi.on("error", (e) => {
      console.error(e);
      setError(describeError(e));
      setStatus((s) => (s === "connecting" ? "idle" : s));
    });
    vapi.on("message", (m) => {
      if (m?.type === "transcript") {
        const role = m.role === "user" ? "caller" : "receptionist";
        if (m.transcriptType === "final") {
          setPartial(null);
          setLines((ls) => [...ls, { kind: "speech", role, text: m.transcript }]);
        } else {
          setPartial({ role, text: m.transcript });
        }
      } else if (m?.type === "tool-calls" && Array.isArray(m.toolCallList)) {
        const named = m.toolCallList.map((c: { function?: { name?: string } }) => c.function?.name).filter(Boolean) as string[];
        setLines((ls) => [...ls, ...named.map((n) => ({ kind: "tool" as const, text: TOOL_LABELS[n] ?? n }))]);
      }
    });
    return () => {
      vapi.removeAllListeners();
      void vapi.stop();
    };
  }, [publicKey]);

  useEffect(() => bottomRef.current?.scrollIntoView({ block: "nearest" }), [lines, partial]);

  async function start() {
    setError(null);
    setLines([]);
    setStatus("connecting");
    try {
      await vapiRef.current?.start(assistantId);
    } catch (e) {
      setError(describeError(e));
      setStatus("idle");
    }
  }

  const inCall = status === "connecting" || status === "live";

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="font-medium">Fern &amp; Fade</p>
          <p className="text-sm text-neutral-500">{statusText(status)}</p>
        </div>
        <button
          onClick={inCall ? () => vapiRef.current?.stop() : start}
          disabled={status === "connecting"}
          className={`rounded-full px-5 py-2.5 text-sm font-medium text-white transition disabled:opacity-60 ${
            inCall ? "bg-red-600 hover:bg-red-700" : "bg-emerald-700 hover:bg-emerald-800"
          }`}
        >
          {status === "connecting" ? "Connecting…" : inCall ? "Hang up" : status === "ended" ? "Call again" : "Call the salon"}
        </button>
      </div>

      {error && <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}

      {(lines.length > 0 || partial) && (
        <div className="mt-6 max-h-96 space-y-3 overflow-y-auto pr-1" aria-live="polite">
          {lines.map((l, i) =>
            l.kind === "tool" ? (
              <p key={i} className="text-center text-xs uppercase tracking-wide text-neutral-400">
                {l.text}
              </p>
            ) : (
              <Bubble key={i} role={l.role} text={l.text} />
            ),
          )}
          {partial && <Bubble role={partial.role} text={partial.text} faded />}
          <div ref={bottomRef} />
        </div>
      )}
    </section>
  );
}

function Bubble({ role, text, faded }: { role: "caller" | "receptionist"; text: string; faded?: boolean }) {
  const caller = role === "caller";
  return (
    <div className={`flex ${caller ? "justify-end" : "justify-start"}`}>
      <p
        className={`max-w-[80%] rounded-2xl px-4 py-2 text-sm ${faded ? "opacity-60" : ""} ${
          caller ? "bg-emerald-700 text-white" : "bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100"
        }`}
      >
        {text}
      </p>
    </div>
  );
}

function statusText(s: Status) {
  return { idle: "Ready", connecting: "Connecting…", live: "On the call. Speak normally.", ended: "Call ended" }[s];
}

function describeError(e: unknown): string {
  const detail = findMessage(e);
  if (/permission|NotAllowed/i.test(detail ?? "")) return "Microphone access was blocked. Allow it in your browser and try again.";
  return detail ? `The call couldn't connect: ${detail}` : "The call couldn't connect. Try again in a moment.";
}

// The SDK's errors nest the API's message at varying depths (and Error fields don't
// survive JSON.stringify), so dig for the first readable message.
function findMessage(e: unknown, depth = 0): string | null {
  if (depth > 4 || e == null) return null;
  if (typeof e === "string") return e || null;
  if (e instanceof Error && e.message) return e.message;
  if (typeof e !== "object") return null;
  const o = e as Record<string, unknown>;
  if (Array.isArray(o.message)) return o.message.join("; ");
  if (typeof o.message === "string" && o.message) return o.message;
  for (const key of ["error", "errorMsg", "data", "body"]) {
    const found = findMessage(o[key], depth + 1);
    if (found) return found;
  }
  return null;
}
