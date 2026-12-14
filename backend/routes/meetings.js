const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Meeting = require('../models/Meeting');
const User = require('../models/User');
const Consultation = require('../models/Consultation');
const authMiddleware = require('../middleware/authMiddleware');
const requireStaff = require('../middleware/staffMiddleware');
const requireAdmin = require('../middleware/adminMiddleware');
const { isAdminEmail } = require('../utils/adminAccess');
const { canSeeClient, visibleClientIds } = require('../utils/teamScope');
const { announceMessage } = require('../utils/chatNotifier');
const { DURATIONS, DEFAULT_DURATION, validTimezone, zonedToUtc, phaseOf, startsAtOf, endsAtOf, whenLabel, tzOf } = require('../utils/meetingTime');
const googleCalendar = require('../utils/googleCalendar');
const { emailGuests } = require('../utils/guestEmail');
const {
  announceMeeting,
  announceLink,
  announceCancelled,
  announceRequest,
  startMeetingReminders,
} = require('../utils/meetingNotice');

// "Starts in 15 min" pushes and "starts in an hour" emails (not in tests).
startMeetingReminders();

const PLATFORMS = ['Google Meet', 'Zoom', 'Phone', 'Other'];
const GRACE_MS = 5 * 60 * 1000; // a minute or two of clock skew is fine

const normalizeAssignees = (value) =>
  Array.isArray(value)
    ? [...new Set(value.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))]
    : undefined;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Guest emails: trimmed, lower-case, unique, max 20. Returns { list } or { bad } for the first invalid one. */
function parseGuests(value, exclude = []) {
  if (value === undefined) return { list: undefined };
  if (!Array.isArray(value)) return { bad: String(value) };
  const list = [];
  for (const raw of value) {
    const email = String(raw || '').trim().toLowerCase();
    if (!email) continue;
    if (!EMAIL.test(email)) return { bad: email };
    if (!list.includes(email) && !exclude.includes(email)) list.push(email);
  }
  return { list: list.slice(0, 20) };
}
const guestProblem = (bad) => `"${bad}" doesn't look like an email address.`;
/** Everyone who should be a guest on the Google Calendar event. */
const calendarGuests = (meeting, client) => [client && client.email, ...(meeting.assignees || []), ...(meeting.guests || [])];

const clean = (s, max = 500) => (typeof s === 'string' ? s.trim().slice(0, max) : undefined);
const bySoonest = (a, b) => (startsAtOf(a)?.getTime() || 0) - (startsAtOf(b)?.getTime() || 0);
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const hasLink = (m) => /^https?:\/\//i.test(m.meetingLink || '');

/** Give a Google Meet meeting a real Meet link (when Google Calendar is connected). */
async function addMeetLink(meeting, client) {
  if (hasLink(meeting) || (meeting.meetingPlatform || 'Google Meet') !== 'Google Meet') return false;
  const made = await googleCalendar.createMeet({
    title: client ? `${meeting.title} — ${client.name || 'Client'} × Syntrix Labs` : `${meeting.title} — Syntrix Labs`,
    start: startsAtOf(meeting),
    end: endsAtOf(meeting),
    description: [meeting.notes, 'Booked through syntrixlabs.in'].filter(Boolean).join('\n\n'),
    attendees: calendarGuests(meeting, client),
  });
  if (!made) return false;
  meeting.meetingLink = made.link;
  meeting.googleEventId = made.eventId;
  return true;
}

// ---- Google Calendar connection (auto Meet links) ----
router.get('/google/status', authMiddleware, requireStaff, async (req, res) => {
  res.json(await googleCalendar.status());
});
router.post('/google/connect', authMiddleware, requireAdmin, async (req, res) => {
  if (!googleCalendar.configured()) return fail(res, 400, 'Google sign-in keys are not set on the server.');
  res.json({ url: googleCalendar.connectUrl(req.user.id) });
});
router.delete('/google', authMiddleware, requireAdmin, async (req, res) => {
  await googleCalendar.disconnect();
  res.json({ success: true });
});

/** Checks date/time/timezone/duration; returns an error message or null. */
function checkTime({ date, time, timezone, duration }, { mustBeFuture = true } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || !/^\d{2}:\d{2}$/.test(String(time || ''))) return 'Pick a date and time.';
  if (timezone !== undefined && !validTimezone(timezone)) return 'Pick a valid timezone.';
  if (duration !== undefined && !DURATIONS.includes(Number(duration))) return 'Pick a meeting length.';
  const start = zonedToUtc(date, time, timezone || 'Asia/Kolkata');
  if (!start) return 'Pick a date and time.';
  if (mustBeFuture && start.getTime() < Date.now() - GRACE_MS) return 'That time has already passed — pick a future time.';
  return null;
}

router.get('/', authMiddleware, async (req, res) => {
  const meetings = await Meeting.find({ client: req.user.id });
  res.json(meetings.sort(bySoonest));
});

// Client meetings the signed-in team member was invited to join.
// Admins see every meeting here too (they can always join).
router.get('/assigned', authMiddleware, requireStaff, async (req, res) => {
  const query = req.staff.isAdmin ? {} : { assignees: req.staff.email };
  const meetings = await Meeting.find(query).populate('client', 'name email');
  res.json(meetings.sort(bySoonest));
});

// A client asks for a meeting at a time that suits them (in their timezone).
router.post('/book', authMiddleware, async (req, res) => {
  const timezone = req.body.timezone || 'Asia/Kolkata';
  const duration = req.body.duration === undefined ? DEFAULT_DURATION : Number(req.body.duration);
  const problem = checkTime({ date: req.body.date, time: req.body.time, timezone, duration });
  if (problem) return fail(res, 400, problem);

  const meeting = await Meeting.create({
    client: req.user.id,
    title: clean(req.body.title, 120) || 'Client consultation',
    date: req.body.date,
    time: req.body.time,
    timezone,
    duration,
    status: 'Requested',
    notes: clean(req.body.notes, 1000),
  });

  const client = await User.findById(req.user.id).select('name email');
  announceRequest({ meeting, client }).catch(() => {});
  res.status(201).json({ success: true, meeting });
});

// Staff arrange a meeting with a client; the client is told right away
// (chat message + push, one email with an "Add to Google Calendar" link).
// The client is optional: an admin can also book a meeting with just guests
// (e.g. a partner or a prospect) — then at least one guest is required.
router.post('/', authMiddleware, requireStaff, async (req, res) => {
  const clientId = req.body.client || null;
  let client = null;
  if (clientId) {
    if (!mongoose.isValidObjectId(clientId)) return fail(res, 400, 'Choose a client for this meeting.');
    client = await User.findById(clientId).select('name email role');
    if (!client || client.role === 'team' || isAdminEmail(client.email)) return fail(res, 404, 'Client not found.');
    if (!(await canSeeClient(req.staff, clientId))) {
      return fail(res, 403, "You can only arrange meetings with clients whose projects you're assigned to.");
    }
  } else if (!req.staff.isAdmin) {
    return fail(res, 403, 'Only admins can book a meeting without a client.');
  }
  const timezone = req.body.timezone || 'Asia/Kolkata';
  const duration = req.body.duration === undefined ? DEFAULT_DURATION : Number(req.body.duration);
  const problem = checkTime({ date: req.body.date, time: req.body.time, timezone, duration });
  if (problem) return fail(res, 400, problem);

  const guests = parseGuests(req.body.guests, [String((client && client.email) || '').toLowerCase()]);
  if (guests.bad) return fail(res, 400, guestProblem(guests.bad));
  if (!client && !(guests.list || []).length) return fail(res, 400, 'Choose a client, or add at least one guest.');

  const meeting = await Meeting.create({
    client: client ? client._id : null,
    guests: guests.list || [],
    title: clean(req.body.title, 120) || (client ? 'Client consultation' : 'Meeting'),
    date: req.body.date,
    time: req.body.time,
    timezone,
    duration,
    status: 'Confirmed',
    confirmedAt: new Date(),
    meetingLink: clean(req.body.meetingLink, 500),
    meetingPlatform: PLATFORMS.includes(req.body.meetingPlatform) ? req.body.meetingPlatform : 'Google Meet',
    notes: clean(req.body.notes, 1000),
    assignees: normalizeAssignees(req.body.assignees) || [],
  });
  if (await addMeetLink(meeting, client)) await meeting.save();

  const scheduler = await User.findById(req.user.id).select('name email');
  let emailed = false;
  if (client) {
    try {
      ({ emailed } = await announceMeeting({ io: req.app.get('io'), meeting, client, scheduler, kind: 'scheduled' }));
    } catch (error) {
      console.error('Meeting notice failed:', error.message);
    }
  }
  emailGuests(meeting, 'invite', { to: meeting.guests, by: scheduler && scheduler.name, clientName: client && client.name }).catch(() => {});
  await meeting.populate('client', 'name email');
  res.status(201).json({ success: true, meeting, emailed });
});

router.get('/admin/all', authMiddleware, requireStaff, async (req, res) => {
  // Team members only see meetings of clients whose projects they're on.
  const visible = await visibleClientIds(req.staff);
  const meetings = await Meeting.find(visible ? { client: { $in: visible } } : {}).populate('client', 'name email');
  res.json(meetings.sort(bySoonest));
});

/**
 * Admin changes a meeting: confirm / decline / cancel / complete, move it
 * (date, time, length), add the link, pick team members. The client is told
 * about everything that affects them.
 */
router.put('/:id', authMiddleware, requireAdmin, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Meeting not found.');
  const meeting = await Meeting.findById(req.params.id).populate('client', 'name email');
  if (!meeting) return fail(res, 404, 'Meeting not found.');

  const before = {
    status: meeting.status,
    start: startsAtOf(meeting)?.getTime(),
    duration: meeting.duration,
    link: meeting.meetingLink,
  };
  const body = req.body || {};

  for (const field of ['title', 'notes', 'meetingLink', 'cancelReason']) {
    if (body[field] !== undefined) meeting[field] = clean(body[field], field === 'notes' ? 1000 : 500) || undefined;
  }
  if (body.meetingPlatform !== undefined && PLATFORMS.includes(body.meetingPlatform)) meeting.meetingPlatform = body.meetingPlatform;
  if (body.assignees !== undefined) meeting.assignees = normalizeAssignees(body.assignees) || [];
  const beforeGuests = [...(meeting.guests || [])];
  const guests = parseGuests(body.guests, [String((meeting.client && meeting.client.email) || '').toLowerCase()]);
  if (guests.bad) return fail(res, 400, guestProblem(guests.bad));
  if (guests.list) meeting.guests = guests.list;
  if (!meeting.client && !(meeting.guests || []).length) return fail(res, 400, 'A meeting without a client needs at least one guest.');

  // Moving the meeting.
  const moving = ['date', 'time', 'timezone', 'duration'].some((f) => body[f] !== undefined);
  if (moving) {
    const next = {
      date: body.date ?? meeting.date,
      time: body.time ?? meeting.time,
      timezone: body.timezone ?? meeting.timezone,
      duration: body.duration === undefined ? meeting.duration || DEFAULT_DURATION : Number(body.duration),
    };
    const timeChanged = next.date !== meeting.date || next.time !== meeting.time || next.timezone !== meeting.timezone;
    const problem = checkTime(next, { mustBeFuture: timeChanged });
    if (problem) return fail(res, 400, problem);
    Object.assign(meeting, next);
  }

  if (body.status !== undefined) {
    if (!['Requested', 'Confirmed', 'Completed', 'Cancelled'].includes(body.status)) return fail(res, 400, 'Unknown status.');
    if (body.status === 'Confirmed' && before.status !== 'Confirmed' && !moving && phaseOf(meeting) === 'expired') {
      return fail(res, 400, 'That time has already passed — pick a new time to confirm it.');
    }
    meeting.status = body.status;
    if (body.status === 'Confirmed' && before.status !== 'Confirmed') meeting.confirmedAt = new Date();
    if (body.status === 'Cancelled' && before.status !== 'Cancelled') meeting.cancelledBy = 'staff';
  }

  const after = { start: startsAtOf(meeting)?.getTime(), duration: meeting.duration };
  const moved = after.start !== before.start || after.duration !== before.duration;
  if (moved) meeting.reminders = {};
  // Confirming a request: make the Meet link now, so it's in the confirmation.
  if (meeting.status === 'Confirmed' && before.status !== 'Confirmed') await addMeetLink(meeting, meeting.client);
  await meeting.save();

  // Keep the Google Calendar event in step (best effort, never blocks).
  if (meeting.googleEventId) {
    if (meeting.status === 'Cancelled' && before.status !== 'Cancelled') googleCalendar.deleteEvent(meeting.googleEventId);
    else if (moved || body.assignees !== undefined || guests.list) {
      googleCalendar.moveEvent(meeting.googleEventId, {
        start: startsAtOf(meeting),
        end: endsAtOf(meeting),
        attendees: calendarGuests(meeting, meeting.client),
      });
    }
  }

  // Tell the client what changed (never blocks the response).
  const io = req.app.get('io');
  const scheduler = await User.findById(req.user.id).select('name email');
  const client = meeting.client;
  const notify = async () => {
    if (!client || !client._id) return;
    const nowConfirmed = meeting.status === 'Confirmed';
    if (nowConfirmed && before.status === 'Requested') {
      await announceMeeting({ io, meeting, client, scheduler, kind: 'confirmed' });
    } else if (nowConfirmed && before.status === 'Confirmed' && moved) {
      await announceMeeting({ io, meeting, client, scheduler, kind: 'rescheduled' });
    } else if (meeting.status === 'Cancelled' && before.status !== 'Cancelled') {
      await announceCancelled({ io, meeting, client, scheduler, wasConfirmed: before.status === 'Confirmed' });
    } else if (nowConfirmed && meeting.meetingLink !== before.link && /^https?:\/\//i.test(meeting.meetingLink || '')) {
      await announceLink({ io, meeting, scheduler });
    }
  };
  notify().catch((error) => console.error('Meeting update notice failed:', error.message));

  // Guests: a confirmed meeting's guests hear about new invites, new times and cancellations.
  const tellGuests = async () => {
    const by = scheduler && scheduler.name;
    const clientName = client && client.name;
    const added = (meeting.guests || []).filter((g) => !beforeGuests.includes(g));
    const removed = beforeGuests.filter((g) => !(meeting.guests || []).includes(g));
    const kept = (meeting.guests || []).filter((g) => beforeGuests.includes(g));
    if (meeting.status === 'Cancelled' && before.status === 'Confirmed') {
      await emailGuests(meeting, 'cancelled', { to: beforeGuests, by, clientName });
      return;
    }
    if (meeting.status !== 'Confirmed') return;
    if (before.status !== 'Confirmed') {
      await emailGuests(meeting, 'invite', { to: meeting.guests, by, clientName });
      return;
    }
    if (moved) await emailGuests(meeting, 'moved', { to: kept, by, clientName });
    else if (meeting.meetingLink !== before.link && /^https?:\/\//i.test(meeting.meetingLink || '')) await emailGuests(meeting, 'link', { to: kept, by, clientName });
    await emailGuests(meeting, 'invite', { to: added, by, clientName });
    await emailGuests(meeting, 'cancelled', { to: removed, by, clientName });
  };
  tellGuests().catch((error) => console.error('Guest emails failed:', error.message));

  res.json({ success: true, meeting });
});

// Admin: make a Google Meet link for a meeting that doesn't have one; the client gets it in Chat.
router.post('/:id/meet-link', authMiddleware, requireAdmin, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Meeting not found.');
  const meeting = await Meeting.findById(req.params.id).populate('client', 'name email');
  if (!meeting) return fail(res, 404, 'Meeting not found.');
  if (hasLink(meeting)) return res.json({ success: true, meeting });
  meeting.meetingPlatform = 'Google Meet';
  if (!(await addMeetLink(meeting, meeting.client))) {
    return fail(res, 503, (await googleCalendar.status()).connected ? "Google couldn't make a Meet link right now — try again." : 'Connect Google Calendar first.');
  }
  await meeting.save();
  if (meeting.status === 'Confirmed') {
    const scheduler = await User.findById(req.user.id).select('name email');
    if (meeting.client) announceLink({ io: req.app.get('io'), meeting, scheduler }).catch(() => {});
    emailGuests(meeting, 'link', { to: meeting.guests, by: scheduler && scheduler.name, clientName: meeting.client && meeting.client.name }).catch(() => {});
  }
  res.json({ success: true, meeting });
});

// The client cancels their own request or upcoming meeting; the team hears
// about it through a chat message from the client.
router.post('/:id/cancel', authMiddleware, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Meeting not found.');
  const meeting = await Meeting.findById(req.params.id);
  if (!meeting || String(meeting.client) !== String(req.user.id)) return fail(res, 404, 'Meeting not found.');
  const phase = phaseOf(meeting);
  if (!['requested', 'upcoming', 'soon'].includes(phase)) {
    return fail(res, 409, phase === 'live' ? 'This meeting has already started.' : 'This meeting can no longer be cancelled.');
  }

  const wasConfirmed = meeting.status === 'Confirmed';
  meeting.status = 'Cancelled';
  meeting.cancelledBy = 'client';
  meeting.cancelReason = clean(req.body && req.body.reason, 500);
  await meeting.save();
  if (meeting.googleEventId) googleCalendar.deleteEvent(meeting.googleEventId);

  const me = await User.findById(req.user.id).select('name email');
  if (wasConfirmed) emailGuests(meeting, 'cancelled', { to: meeting.guests, clientName: me && me.name }).catch(() => {});
  const start = startsAtOf(meeting);
  const when = start ? whenLabel(start, tzOf(meeting)) : `${meeting.date} ${meeting.time}`;
  const message = await Consultation.create({
    client: meeting.client,
    senderRole: 'Client',
    senderName: me && me.name,
    message: `${wasConfirmed ? 'I cancelled our meeting' : 'I withdrew my meeting request'} "${meeting.title}" (${when}).${meeting.cancelReason ? ` Reason: ${meeting.cancelReason}` : ''}`,
  });
  announceMessage(req.app.get('io'), message, me);

  res.json({ success: true, meeting });
});

module.exports = router;
