/**
 * Meeting times. A meeting is stored as the date + time the person picked
 * ("2026-11-05", "18:30") plus the timezone they picked it in. These helpers
 * turn that into the real moment it starts/ends and say where it stands now
 * (upcoming, starting soon, live, ended).
 */

const DEFAULT_TZ = 'Asia/Kolkata';
const DEFAULT_DURATION = 45; // minutes
const DURATIONS = [15, 30, 45, 60, 90, 120];
const SOON_MS = 15 * 60 * 1000;

function validTimezone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const tzOf = (meeting) => (validTimezone(meeting && meeting.timezone) ? meeting.timezone : DEFAULT_TZ);

/** How far ahead of UTC `tz` is at instant `ts` (ms). */
function tzOffsetMs(ts, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ts));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - ts;
}

/** "2026-11-05" + "18:30" in `tz` → Date (UTC instant), or null. */
function zonedToUtc(date, time, tz = DEFAULT_TZ) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  const tm = /^(\d{2}):(\d{2})$/.exec(String(time || ''));
  if (!dm || !tm) return null;
  const zone = validTimezone(tz) ? tz : DEFAULT_TZ;
  const wall = Date.UTC(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2]);
  let utc = wall - tzOffsetMs(wall, zone);
  // Second pass settles daylight-saving edges.
  const again = wall - tzOffsetMs(utc, zone);
  if (again !== utc) utc = again;
  return new Date(utc);
}

const startsAtOf = (m) => zonedToUtc(m.date, m.time, tzOf(m));
const durationOf = (m) => (Number(m.duration) > 0 ? Number(m.duration) : DEFAULT_DURATION);
function endsAtOf(m) {
  const start = startsAtOf(m);
  return start ? new Date(start.getTime() + durationOf(m) * 60000) : null;
}

/**
 * Where a meeting stands at `now`:
 * requested | expired (request whose time passed) | upcoming | soon (≤15 min)
 * | live | ended | completed | cancelled
 */
function phaseOf(m, now = Date.now()) {
  if (m.status === 'Cancelled') return 'cancelled';
  if (m.status === 'Completed') return 'completed';
  const start = startsAtOf(m);
  if (!start) return m.status === 'Requested' ? 'requested' : 'upcoming';
  const end = start.getTime() + durationOf(m) * 60000;
  if (m.status === 'Requested') return now >= start.getTime() ? 'expired' : 'requested';
  if (now >= end) return 'ended';
  if (now >= start.getTime()) return 'live';
  if (start.getTime() - now <= SOON_MS) return 'soon';
  return 'upcoming';
}

function zoneName(tz, at) {
  if (tz === 'Asia/Kolkata') return 'IST';
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName');
    return part ? part.value : tz;
  } catch {
    return tz;
  }
}

/** "Thu 5 Nov 2026, 6:30 pm IST" in the given timezone. */
function whenLabel(start, tz = DEFAULT_TZ) {
  const zone = validTimezone(tz) ? tz : DEFAULT_TZ;
  const day = start.toLocaleDateString('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const time = start.toLocaleTimeString('en-IN', { timeZone: zone, hour: 'numeric', minute: '2-digit' });
  return `${day.replace(/,/g, '')}, ${time} ${zoneName(zone, start)}`;
}

module.exports = {
  DEFAULT_TZ,
  DEFAULT_DURATION,
  DURATIONS,
  SOON_MS,
  validTimezone,
  tzOf,
  zonedToUtc,
  startsAtOf,
  endsAtOf,
  durationOf,
  phaseOf,
  whenLabel,
};
