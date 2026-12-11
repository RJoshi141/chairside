import { CallPanel } from "./call-panel";

const TRY = [
  { label: "Book", text: "“Can I get a fade with Jordan sometime Thursday afternoon?”" },
  { label: "Consult", text: "“My last salon totally messed up my color and I need it fixed.”" },
  { label: "Consult", text: "“I've got box-dyed black hair and I want to go platinum.”" },
  { label: "Reschedule", text: "After booking, call again: “I need to move my appointment.”" },
  { label: "Question", text: "“Are you open on Mondays? How much is a curly cut?”" },
];

export default function Home() {
  const publicKey = process.env.VAPI_PUBLIC_KEY;
  const assistantId = process.env.VAPI_ASSISTANT_ID;

  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">Chairside</h1>
      <p className="mt-3 text-neutral-600 dark:text-neutral-400">
        A phone receptionist for small salons. It books, reschedules and cancels against real stylist
        availability, and sends color corrections and extensions to a consult instead of booking them.
      </p>
      <p className="mt-2 text-neutral-600 dark:text-neutral-400">
        Call Fern &amp; Fade, a made-up three-chair salon in Portland, from your browser. You&apos;ll need a microphone.
      </p>

      <div className="mt-8">
        {publicKey && assistantId ? (
          <CallPanel publicKey={publicKey} assistantId={assistantId} />
        ) : (
          <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Calls aren&apos;t set up yet: set VAPI_PUBLIC_KEY and run <code>pnpm agent:sync</code>.
          </p>
        )}
      </div>

      <h2 className="mt-10 text-sm font-medium uppercase tracking-wide text-neutral-500">Things to try</h2>
      <ul className="mt-3 space-y-2">
        {TRY.map((t) => (
          <li key={t.text} className="flex gap-3 text-sm">
            <span className="w-24 shrink-0 text-neutral-500">{t.label}</span>
            <span>{t.text}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}
