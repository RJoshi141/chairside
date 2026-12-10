// Booking policy for v1. Constants rather than shop columns since there's no
// settings UI; move them onto the shop row when a second shop needs different ones.
export const SLOT_STEP_MINUTES = 15; // mirrored in candidate_slots()
export const MIN_LEAD_MINUTES = 60;
export const MAX_DAYS_AHEAD = 60;
export const MAX_SEARCH_DAYS = 14; // widest date range one availability check covers
export const SLOT_OPTIONS = 3;

export function bookingWindow(now: Date): { earliest: Date; latest: Date } {
  return {
    earliest: new Date(now.getTime() + MIN_LEAD_MINUTES * 60_000),
    latest: new Date(now.getTime() + MAX_DAYS_AHEAD * 86_400_000),
  };
}
