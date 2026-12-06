const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const TeamMeeting = require('../models/TeamMeeting');
const User = require('../models/User');
const authMiddleware = require('../middleware/authMiddleware');
const requireStaff = require('../middleware/staffMiddleware');
const { adminEmails } = require('../utils/adminAccess');
const { pushToUsers } = require('../utils/chatNotifier');
const { emailTeamMeeting } = require('../utils/teamMeetingEmail');
const googleCalendar = require('../utils/googleCalendar');
const { DURATIONS, validTimezone, zonedToUtc, startsAtOf, endsAtOf, whenLabel, tzOf } = require('../utils/meetingTime');

const GRACE_MS = 5 * 60 * 1000;
const clean = (s, max = 500) => (typeof s === 'string' ? s.trim().slice(0, max) : undefined);
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const lower = (e) => String(e || '').trim().toLowerCase();
const bySoonest = (a, b) => (startsAtOf(a)?.getTime() || 0) - (startsAtOf(b)?.getTime() || 0);

function checkTime({ date, time, timezone, duration }, { mustBeFuture = true } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || !/^\d{2}:\d{2}$/.test(String(time || ''))) return 'Title, date and time are required';
  if (!validTimezone(timezone)) return 'Pick a valid timezone.';
  if (!DURATIONS.includes(Number(duration))) return 'Pick a meeting length.';
  const start = zonedToUtc(date, time, timezone);
  if (!start) return 'Title, date and time are required';
  if (mustBeFuture && start.getTime() < Date.now() - GRACE_MS) return 'That time has already passed — pick a future time.';
  return null;
}

/** Everyone on the team: admins + team accounts. */
async function people() {
  const users = await User.find({ $or: [{ role: 'team' }, { email: { $in: adminEmails() } }] }).select('name email');
  return users.map((u) => ({ id: String(u._id), name: u.name, email: lower(u.email) }));
}

/** People to notify about a meeting: its invitees (or the whole team), minus `exceptEmail`. */
async function invitees(meeting, exceptEmail) {
  const everyone = await people();
  const invited = meeting.attendees && meeting.attendees.length ? everyone.filter((p) => meeting.attendees.includes(p.email)) : everyone;
  return invited.filter((p) => p.email !== lower(exceptEmail));
}
const audience = async (meeting, exceptEmail) => (await invitees(meeting, exceptEmail)).map((p) => p.id);

const canSee = (meeting, staff) =>
  staff.isAdmin || !meeting.attendees || !meeting.attendees.length || meeting.attendees.includes(lower(staff.email)) || lower(meeting.createdBy && meeting.createdBy.email) === lower(staff.email);
const canEdit = (meeting, staff) => staff.isAdmin || (meeting.createdBy && lower(meeting.createdBy.email) === lower(staff.email));

/** Give a team meeting a Google Meet link with everyone invited as guests. */
async function addMeetLink(meeting) {
  if (/^https?:\/\//i.test(meeting.link || '')) return false;
  const guests = (await invitees(meeting)).map((p) => p.email);
  const made = await googleCalendar.createMeet({
    title: `${meeting.title} (Syntrix team)`,
    start: startsAtOf(meeting),
    end: endsAtOf(meeting),
    description: meeting.agenda,
    attendees: [...guests, meeting.createdBy && meeting.createdBy.email],
  });
  if (!made) return false;
  meeting.link = made.link;
  meeting.googleEventId = made.eventId;
  return true;
}

/** Push + one email to everyone invited (except whoever made the change). */
function notify(meeting, by, title, kind) {
  const start = startsAtOf(meeting);
  const when = start ? whenLabel(start, tzOf(meeting)) : `${meeting.date} ${meeting.time}`;
  invitees(meeting)
    .then((all) => {
      const list = all.filter((p) => p.email !== lower(by && by.email));
      pushToUsers(list.map((p) => p.id), { title, body: `${meeting.title} · ${when}`, url: '/admin/team-meetings', tag: `team-meeting-${meeting._id}` }).catch(() => {});
      return emailTeamMeeting(meeting, kind, { people: list, who: all.map((p) => p.name), by: by && by.name });
    })
    .catch(() => {});
}

// Who can be invited (names for the picker).
router.get('/people', authMiddleware, requireStaff, async (req, res) => {
  res.json((await people()).map(({ name, email }) => ({ name, email })));
});

// Team members see the meetings they're invited to (or whole-team ones); admins see all.
router.get('/', authMiddleware, requireStaff, async (req, res) => {
  const meetings = (await TeamMeeting.find()).filter((m) => canSee(m, req.staff));
  res.json(meetings.sort(bySoonest));
});

router.post('/', authMiddleware, requireStaff, async (req, res) => {
  const title = clean(req.body.title, 120);
  if (!title) return fail(res, 400, 'Title, date and time are required');
  const timezone = req.body.timezone || 'Asia/Kolkata';
  const duration = req.body.duration === undefined ? 30 : Number(req.body.duration);
  const problem = checkTime({ date: req.body.date, time: req.body.time, timezone, duration });
  if (problem) return fail(res, 400, problem);

  const me = await User.findById(req.user.id).select('name email');
  const meeting = await TeamMeeting.create({
    title,
    date: req.body.date,
    time: req.body.time,
    timezone,
    duration,
    agenda: clean(req.body.agenda, 1000),
    attendees: Array.isArray(req.body.attendees) ? [...new Set(req.body.attendees.map(lower).filter(Boolean))] : [],
    link: clean(req.body.link, 500),
    createdBy: { name: me && me.name, email: lower(me && me.email) },
  });
  if (await addMeetLink(meeting)) await meeting.save();
  notify(meeting, me, `New team meeting from ${(me && me.name) || 'the team'}`, 'invite');
  res.status(201).json({ success: true, meeting });
});

// Edit / move a meeting (whoever scheduled it, or an admin).
router.put('/:id', authMiddleware, requireStaff, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Meeting not found.');
  const meeting = await TeamMeeting.findById(req.params.id);
  if (!meeting || !canSee(meeting, req.staff)) return fail(res, 404, 'Meeting not found.');
  if (!canEdit(meeting, req.staff)) return fail(res, 403, 'Only the person who scheduled it (or an admin) can change it.');

  const before = startsAtOf(meeting)?.getTime();
  const body = req.body || {};
  if (body.title !== undefined) meeting.title = clean(body.title, 120) || meeting.title;
  if (body.agenda !== undefined) meeting.agenda = clean(body.agenda, 1000) || undefined;
  if (body.link !== undefined) meeting.link = clean(body.link, 500) || undefined;
  if (Array.isArray(body.attendees)) meeting.attendees = [...new Set(body.attendees.map(lower).filter(Boolean))];
  if (['date', 'time', 'timezone', 'duration'].some((f) => body[f] !== undefined)) {
    const next = {
      date: body.date ?? meeting.date,
      time: body.time ?? meeting.time,
      timezone: body.timezone ?? meeting.timezone ?? 'Asia/Kolkata',
      duration: body.duration === undefined ? meeting.duration || 30 : Number(body.duration),
    };
    const moving = next.date !== meeting.date || next.time !== meeting.time || next.timezone !== meeting.timezone;
    const problem = checkTime(next, { mustBeFuture: moving });
    if (problem) return fail(res, 400, problem);
    Object.assign(meeting, next);
  }
  const moved = startsAtOf(meeting)?.getTime() !== before;
  if (moved) meeting.reminderPushAt = undefined;
  await meeting.save();
  if (meeting.googleEventId && (moved || Array.isArray(body.attendees))) {
    invitees(meeting)
      .then((list) => googleCalendar.moveEvent(meeting.googleEventId, { start: startsAtOf(meeting), end: endsAtOf(meeting), attendees: [...list.map((p) => p.email), meeting.createdBy && meeting.createdBy.email] }))
      .catch(() => {});
  }
  if (moved) notify(meeting, await User.findById(req.user.id).select('name email'), 'Team meeting moved', 'moved');
  res.json({ success: true, meeting });
});

// Make a Google Meet link for a meeting without one (organiser or admin).
router.post('/:id/meet-link', authMiddleware, requireStaff, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Meeting not found.');
  const meeting = await TeamMeeting.findById(req.params.id);
  if (!meeting || !canSee(meeting, req.staff)) return fail(res, 404, 'Meeting not found.');
  if (!canEdit(meeting, req.staff)) return fail(res, 403, 'Only the person who scheduled it (or an admin) can change it.');
  if (!(await addMeetLink(meeting))) {
    if (/^https?:\/\//i.test(meeting.link || '')) return res.json({ success: true, meeting });
    return fail(res, 503, (await googleCalendar.status()).connected ? "Google couldn't make a Meet link right now — try again." : 'Ask an admin to connect Google Calendar first.');
  }
  await meeting.save();
  res.json({ success: true, meeting });
});

// Cancel (whoever scheduled it, or an admin). Invitees are told if it hadn't happened yet.
router.delete('/:id', authMiddleware, requireStaff, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Meeting not found.');
  const meeting = await TeamMeeting.findById(req.params.id);
  if (!meeting || !canSee(meeting, req.staff)) return fail(res, 404, 'Meeting not found.');
  if (!canEdit(meeting, req.staff)) return fail(res, 403, 'Only the person who scheduled it (or an admin) can cancel it.');
  await meeting.deleteOne();
  if (meeting.googleEventId) googleCalendar.deleteEvent(meeting.googleEventId);
  if ((endsAtOf(meeting)?.getTime() || 0) > Date.now()) notify(meeting, await User.findById(req.user.id).select('name email'), 'Team meeting cancelled', 'cancelled');
  res.json({ success: true });
});

/** "Starts in 15 min" push to everyone invited. Safe to run often. */
async function runTeamMeetingReminders({ now = new Date() } = {}) {
  const day = (offset) => new Date(now.getTime() + offset * 86400000).toISOString().slice(0, 10);
  const candidates = await TeamMeeting.find({ reminderPushAt: null, date: { $in: [day(-1), day(0), day(1)] } });
  let sent = 0;
  for (const meeting of candidates) {
    const start = startsAtOf(meeting);
    if (!start) continue;
    const until = start.getTime() - now.getTime();
    if (until > 15 * 60000 || until < -5 * 60000) continue;
    meeting.reminderPushAt = now;
    await meeting.save();
    const mins = Math.max(1, Math.round(until / 60000));
    audience(meeting)
      .then((ids) =>
        pushToUsers(ids, {
          title: 'Team meeting starting soon',
          body: `${meeting.title} · ${until > 0 ? `in ${mins} min` : 'starting now'}${meeting.link ? ' — tap to join' : ''}`,
          url: /^https?:\/\//i.test(meeting.link || '') ? meeting.link : '/admin/team-meetings',
          tag: `team-meeting-${meeting._id}`,
        })
      )
      .catch(() => {});
    sent += 1;
  }
  return sent;
}

let timer = null;
function startTeamMeetingReminders() {
  if (process.env.NODE_ENV === 'test' || timer) return;
  const tick = () => mongoose.connection.readyState === 1 && runTeamMeetingReminders().catch((e) => console.error('Team meeting reminders failed:', e.message));
  timer = setInterval(tick, 2 * 60 * 1000);
  if (timer.unref) timer.unref();
}
startTeamMeetingReminders();

router.runTeamMeetingReminders = runTeamMeetingReminders;
module.exports = router;
