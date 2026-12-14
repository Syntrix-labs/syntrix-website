const mongoose = require('mongoose');
const Consultation = require('../models/Consultation');
const Meeting = require('../models/Meeting');
const User = require('../models/User');
const { sendMail } = require('./mailer');
const { announceMessage, pushToUsers, escapeHtml, siteUrl } = require('./chatNotifier');
const { adminEmails } = require('./adminAccess');
const { emailLayout } = require('./emailLayout');
const { startsAtOf, endsAtOf, durationOf, tzOf, whenLabel } = require('./meetingTime');

/**
 * Keeping clients and the team informed about client meetings.
 *  - Chat messages (instant push to the client's phone; links are clickable).
 *  - Email only for the moments that matter (booked/confirmed, new time,
 *    cancelled, and one "starts in an hour" reminder) — Resend quota is small.
 *  - Free pushes for everything else ("starting in 15 min", new requests…).
 */

// Swappable so tests can capture emails instead of sending them.
const mailer = { send: sendMail };

const isUrl = (s) => /^https?:\/\//i.test(String(s || ''));
const MIN = 60 * 1000;

function details(meeting) {
  const start = startsAtOf(meeting);
  const tz = tzOf(meeting);
  return {
    start,
    when: start ? whenLabel(start, tz) : `${meeting.date} at ${meeting.time}`,
    link: isUrl(meeting.meetingLink) ? meeting.meetingLink : '',
    how: meeting.meetingPlatform || 'Google Meet',
    length: `${durationOf(meeting)} min`,
  };
}

function googleCalendarLink(meeting, link) {
  const start = startsAtOf(meeting);
  const end = endsAtOf(meeting);
  if (!start || !end) return '';
  const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${meeting.title} — Syntrix Labs`,
    dates: `${stamp(start)}/${stamp(end)}`,
    details: `${link ? `Join: ${link}\n` : ''}Your meetings: ${siteUrl()}/dashboard/meetings`,
    location: link || '',
  });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

async function staffIds(emails) {
  if (!emails.length) return [];
  const users = await User.find({ email: { $in: emails } }).select('_id');
  return users.map((u) => String(u._id));
}

/** Chat message from the team to the client (pushes to their phone). */
async function tellClient(io, meeting, sender, text) {
  const message = await Consultation.create({
    client: meeting.client._id || meeting.client,
    senderRole: 'Admin',
    senderName: sender && sender.name,
    message: text,
    // Already told by email/push — the unread-reminder sweep shouldn't email again.
    emailedAt: new Date(),
  });
  announceMessage(io, message, sender);
  return message;
}

async function emailClient(client, { subject, heading, paragraphs, quote, cta, extra, text }) {
  if (!client || !client.email) return false;
  try {
    return await mailer.send({ to: client.email, subject, html: emailLayout({ heading, paragraphs, quote, cta, extra }), text });
  } catch (error) {
    console.error('Meeting email failed:', error.message);
    return false;
  }
}

const COPY = {
  scheduled: {
    chat: (m, d) => `📅 Meeting scheduled: "${m.title}" — ${d.when} (${d.length}) on ${d.how}.`,
    subject: (m, d) => `Meeting scheduled: ${m.title} — ${d.when}`,
    heading: (first) => `Your meeting is booked, ${first}`,
    intro: (by) => `${escapeHtml(by || 'The Syntrix team')} scheduled a meeting with you.`,
  },
  confirmed: {
    chat: (m, d) => `✅ Your meeting is confirmed: "${m.title}" — ${d.when} (${d.length}) on ${d.how}.`,
    subject: (m, d) => `Confirmed: ${m.title} — ${d.when}`,
    heading: (first) => `You're all set, ${first}`,
    intro: () => 'Your meeting request has been confirmed.',
  },
  rescheduled: {
    chat: (m, d) => `🔁 Meeting moved: "${m.title}" is now ${d.when} (${d.length}) on ${d.how}.`,
    subject: (m, d) => `New time: ${m.title} — ${d.when}`,
    heading: () => 'Your meeting has a new time',
    intro: (by) => `${escapeHtml(by || 'The Syntrix team')} moved your meeting to a new time.`,
  },
};

/**
 * Tell the client about a booked / confirmed / moved meeting: chat message,
 * one email with "Add to Google Calendar", and a push to invited team members.
 */
async function announceMeeting({ io, meeting, client, scheduler, kind = 'scheduled' }) {
  const copy = COPY[kind] || COPY.scheduled;
  const d = details(meeting);
  const join = d.link ? ` Join here: ${d.link}` : ' The joining link will be shared here before the meeting.';
  const also = meeting.guests && meeting.guests.length ? ` Also joining: ${meeting.guests.join(', ')}.` : '';
  const message = await tellClient(io, meeting, scheduler, `${copy.chat(meeting, d)}${join}${also}${meeting.notes ? ` Note: ${meeting.notes}` : ''}`);

  const first = escapeHtml(String(client.name || 'there').split(' ')[0]);
  const meetingsPage = `${siteUrl()}/dashboard/meetings`;
  const calendar = googleCalendarLink(meeting, d.link);
  const emailed = await emailClient(client, {
    subject: copy.subject(meeting, d),
    heading: copy.heading(first),
    paragraphs: [
      copy.intro(scheduler && scheduler.name),
      `<strong>${escapeHtml(meeting.title)}</strong><br/>${escapeHtml(d.when)} · ${escapeHtml(d.length)} · ${escapeHtml(d.how)}`,
      d.link ? 'Use the button below to join at the meeting time.' : "We'll send the joining link before the meeting — it will also appear in your dashboard.",
    ],
    quote: meeting.notes,
    cta: d.link ? { href: d.link, label: 'Join meeting' } : { href: meetingsPage, label: 'View my meetings' },
    extra: calendar ? `<p style="margin:18px 0 0;font-size:13px"><a href="${escapeHtml(calendar)}" style="color:#34d399">+ Add to Google Calendar</a></p>` : '',
    text: [
      copy.chat(meeting, d),
      d.link ? `Join: ${d.link}` : "We'll share the joining link before the meeting.",
      meeting.notes ? `Note: ${meeting.notes}` : '',
      calendar ? `Add to Google Calendar: ${calendar}` : '',
      `Your meetings: ${meetingsPage}`,
    ].filter(Boolean).join('\n'),
  });

  if (meeting.assignees && meeting.assignees.length) {
    pushToUsers(await staffIds(meeting.assignees), {
      title: kind === 'rescheduled' ? 'Client meeting moved' : 'You joined a client meeting',
      body: `${meeting.title} with ${client.name || 'a client'} · ${d.when}`,
      url: '/admin/meetings',
      tag: `meeting-${meeting._id}`,
    }).catch(() => {});
  }
  return { emailed, message };
}

/** The joining link was added/changed later: chat message + push, no email. */
async function announceLink({ io, meeting, scheduler }) {
  const d = details(meeting);
  if (!d.link) return null;
  return tellClient(io, meeting, scheduler, `🔗 Joining link for "${meeting.title}" (${d.when}): ${d.link}`);
}

/** Staff cancelled or declined: chat message, plus one email if it had been confirmed. */
async function announceCancelled({ io, meeting, client, scheduler, wasConfirmed }) {
  const d = details(meeting);
  const why = meeting.cancelReason ? ` Reason: ${meeting.cancelReason}` : '';
  const text = wasConfirmed
    ? `❌ Meeting cancelled: "${meeting.title}" (${d.when}).${why} Reply here or request a new time from your Meetings page.`
    : `Sorry — we can't make "${meeting.title}" at ${d.when}.${why} Please request another time from your Meetings page.`;
  await tellClient(io, meeting, scheduler, text);

  let emailed = false;
  if (wasConfirmed) {
    emailed = await emailClient(client, {
      subject: `Cancelled: ${meeting.title} — ${d.when}`,
      heading: 'Your meeting was cancelled',
      paragraphs: [`<strong>${escapeHtml(meeting.title)}</strong> on ${escapeHtml(d.when)} has been cancelled.`, 'You can request a new time from your Meetings page.'],
      quote: meeting.cancelReason,
      cta: { href: `${siteUrl()}/dashboard/meetings`, label: 'Pick a new time' },
      text: `${text}\n${siteUrl()}/dashboard/meetings`,
    });
  }
  if (meeting.assignees && meeting.assignees.length) {
    pushToUsers(await staffIds(meeting.assignees), {
      title: 'Client meeting cancelled',
      body: `${meeting.title} · ${d.when}`,
      url: '/admin/meetings',
      tag: `meeting-${meeting._id}`,
    }).catch(() => {});
  }
  return { emailed };
}

/** A client asked for a meeting: push to admins (free). */
async function announceRequest({ meeting, client }) {
  const d = details(meeting);
  return pushToUsers(await staffIds(adminEmails()), {
    title: `Meeting request from ${client.name || 'a client'}`,
    body: `${meeting.title} · ${d.when}`,
    url: '/admin/meetings',
    tag: `meeting-${meeting._id}`,
  });
}

/**
 * Before a confirmed meeting:
 *  - ~15 min before: push to the client, invited team and admins ("Join now").
 *  - ~1 hour before: one email to the client — only if it was confirmed at
 *    least 2 hours ahead (otherwise the booking email is recent enough).
 * Safe to run often; each reminder goes out once per meeting time.
 */
async function runMeetingReminders({ now = new Date() } = {}) {
  const day = (offset) => new Date(now.getTime() + offset * 86400000).toISOString().slice(0, 10);
  const candidates = await Meeting.find({ status: 'Confirmed', date: { $in: [day(-1), day(0), day(1), day(2)] } }).populate('client', 'name email');
  let pushes = 0;
  let emails = 0;
  for (const meeting of candidates) {
    const start = startsAtOf(meeting);
    if (!start) continue;
    const until = start.getTime() - now.getTime();
    const d = details(meeting);
    meeting.reminders = meeting.reminders || {};

    if (!meeting.reminders.pushAt && until <= 15 * MIN && until > -5 * MIN) {
      meeting.reminders.pushAt = now;
      await meeting.save();
      const mins = Math.max(1, Math.round(until / MIN));
      const body = `${meeting.title} · ${until > 0 ? `starts in ${mins} min` : 'starting now'}${d.link ? ' — tap to join' : ''}`;
      const client = meeting.client;
      if (client && client._id) {
        pushToUsers([String(client._id)], { title: 'Your meeting is about to start', body, url: d.link || '/dashboard/meetings', tag: `meeting-${meeting._id}` }).catch(() => {});
      }
      const staff = await staffIds([...adminEmails(), ...(meeting.assignees || [])]);
      const withWhom = (client && client.name) || (meeting.guests && meeting.guests[0]) || 'a client';
      pushToUsers(staff, { title: `Meeting with ${withWhom} soon`, body, url: d.link || '/admin/meetings', tag: `meeting-${meeting._id}` }).catch(() => {});
      pushes += 1;
    }

    const confirmedAt = (meeting.confirmedAt || meeting.createdAt || now).getTime();
    if (!meeting.reminders.emailAt && until <= 60 * MIN && until > 10 * MIN && start.getTime() - confirmedAt >= 2 * 60 * MIN) {
      meeting.reminders.emailAt = now;
      await meeting.save();
      const first = escapeHtml(String((meeting.client && meeting.client.name) || 'there').split(' ')[0]);
      const sent = await emailClient(meeting.client, {
        subject: `Starting in an hour: ${meeting.title}`,
        heading: `See you soon, ${first}`,
        paragraphs: [`<strong>${escapeHtml(meeting.title)}</strong> starts at ${escapeHtml(d.when)} (${escapeHtml(d.length)}, ${escapeHtml(d.how)}).`],
        cta: d.link ? { href: d.link, label: 'Join meeting' } : { href: `${siteUrl()}/dashboard/meetings`, label: 'View my meetings' },
        text: `${meeting.title} starts at ${d.when}.\n${d.link ? `Join: ${d.link}` : `${siteUrl()}/dashboard/meetings`}`,
      });
      if (sent) emails += 1;
    }
  }
  return { pushes, emails };
}

let reminderTimer = null;
function startMeetingReminders() {
  if (process.env.NODE_ENV === 'test' || reminderTimer) return;
  const tick = () => {
    if (mongoose.connection.readyState !== 1) return;
    runMeetingReminders().catch((error) => console.error('Meeting reminders failed:', error.message));
  };
  reminderTimer = setInterval(tick, 2 * 60 * 1000);
  if (reminderTimer.unref) reminderTimer.unref();
  setTimeout(tick, 20 * 1000);
}

module.exports = {
  mailer,
  announceMeeting,
  announceLink,
  announceCancelled,
  announceRequest,
  runMeetingReminders,
  startMeetingReminders,
  whenLabel,
};
