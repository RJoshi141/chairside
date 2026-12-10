// Callers read their number aloud and transcription formats it every which way.
// Normalize US numbers to E.164 so "(503) 555-0100" and "503 555 0100" match.
export function normalizeUsPhone(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}
