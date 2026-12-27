// A session that crashed never says goodbye, so leave quiet ones out of the menu. They stay
// in the village's memory and return with their next event. The one on screen always shows.
export const QUIET_SESSION_MS = 60 * 60e3;

export function menuSessions(sessions, current, now = Date.now()) {
  return Object.values(sessions)
    .filter((s) => s.id === current || now - s.lastSeen < QUIET_SESSION_MS)
    .sort((p, q) => q.lastSeen - p.lastSeen);
}
