const { sendMail } = require('./mailer');
const { escapeHtml } = require('./chatNotifier');
const { emailLayout } = require('./emailLayout');
const { buildIcs, stamp } = require('./ics');
const { startsAtOf, endsAtOf, durationOf, tzOf, whenLabel } = require('./meetingTime');

/**
 * Emails for outside guests an admin adds to a client meeting (by email
 * address): invite, new time, cancelled. Each guest gets their own email
 * (they may not know each other), with a calendar file attached.
 */

// Swappable so tests can capture emails instead of sending them.
const mailer = { send: sendMail };

const isUrl = (s) => /^https?:\/\//i.test(String(s || ''));

function googleCalendarLink(meeting, link) {
  const start = startsAtOf(meeting);
  const end = endsAtOf(meeting);
  if (!start || !end) return '';
  const q = new URLSearchParams({ action: 'TEMPLATE', text: `${meeting.title} — Syntrix Labs`, dates: `${stamp(start)}/${stamp(end)}`, details: link ? `Join: ${link}` : '', location: link || '' });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/**
 * kind: 'invite' | 'moved' | 'link' | 'cancelled'
 * to: guest email addresses; by: who (staff name); clientName: who the meeting is with.
 */
async function emailGuests(meeting, kind, { to = [], by, clientName } = {}) {
  const list = [...new Set(to.filter(Boolean))];
  if (!list.length) return 0;
  const start = startsAtOf(meeting);
  const when = start ? whenLabel(start, tzOf(meeting)) : `${meeting.date} ${meeting.time}`;
  const link = isUrl(meeting.meetingLink) ? meeting.meetingLink : '';
  const title = escapeHtml(meeting.title);
  const host = escapeHtml(by || 'The Syntrix Labs team');
  const withWhom = clientName ? ` with ${escapeHtml(clientName)}` : '';

  const copy = {
    invite: {
      subject: `Invitation: ${meeting.title} — ${when}`,
      heading: "You're invited to a meeting",
      lead: `${host} from <strong>Syntrix Labs</strong> invited you to join <strong>${title}</strong>${withWhom}.`,
    },
    moved: {
      subject: `New time: ${meeting.title} — ${when}`,
      heading: 'This meeting has a new time',
      lead: `<strong>${title}</strong>${withWhom} has moved. Here are the new details.`,
    },
    link: {
      subject: `Joining link: ${meeting.title} — ${when}`,
      heading: "Here's the link to join",
      lead: `The joining link for <strong>${title}</strong>${withWhom} is ready.`,
    },
    cancelled: {
      subject: `Cancelled: ${meeting.title} — ${when}`,
      heading: 'This meeting was cancelled',
      lead: `<strong>${title}</strong>${withWhom} on ${escapeHtml(when)} won't go ahead. You can remove it from your calendar.`,
    },
  }[kind];
  if (!copy) return 0;

  const row = (label, value) =>
    `<tr><td style="padding:6px 14px 6px 0;color:#7f9a86;font-size:13px;white-space:nowrap;vertical-align:top">${label}</td><td style="padding:6px 0;color:#eafff2;font-size:14px">${value}</td></tr>`;
  const table =
    kind === 'cancelled'
      ? ''
      : `<table role="presentation" style="border-collapse:collapse;margin:0 0 6px">${[
          row('When', escapeHtml(when)),
          row('Length', `${durationOf(meeting)} min`),
          row('Where', escapeHtml(meeting.meetingPlatform || 'Google Meet')),
          link ? row('Link', `<a href="${escapeHtml(link)}" style="color:#34d399">${escapeHtml(link)}</a>`) : '',
        ].join('')}</table>`;
  const calendar = kind === 'cancelled' ? '' : googleCalendarLink(meeting, link);
  const html = emailLayout({
    heading: copy.heading,
    paragraphs: [copy.lead, table, link || kind === 'cancelled' ? '' : "The joining link will be sent before the meeting."].filter(Boolean),
    quote: kind === 'cancelled' ? undefined : meeting.notes,
    cta: link && kind !== 'cancelled' ? { href: link, label: 'Join meeting' } : { href: 'https://syntrixlabs.in', label: 'Syntrix Labs' },
    extra: calendar ? `<p style="margin:18px 0 0;font-size:13px;color:#7f9a86"><a href="${escapeHtml(calendar)}" style="color:#34d399">+ Add to Google Calendar</a> · or open the attached invite.ics</p>` : '',
  });
  const text = [
    copy.heading,
    '',
    `${meeting.title}${clientName ? ` with ${clientName}` : ''}`,
    `When: ${when} (${durationOf(meeting)} min)`,
    link && kind !== 'cancelled' ? `Join: ${link}` : '',
    calendar ? `Add to Google Calendar: ${calendar}` : '',
    '— Syntrix Labs · syntrixlabs.in',
  ].filter(Boolean).join('\n');
  const ics = buildIcs({
    uid: `meeting-${meeting._id}`,
    title: `${meeting.title} — Syntrix Labs`,
    start,
    end: endsAtOf(meeting),
    link,
    description: meeting.notes,
    cancelled: kind === 'cancelled',
  });

  let sent = 0;
  for (const email of list) {
    try {
      if (await mailer.send({ to: email, subject: copy.subject, html, text, attachments: ics ? [{ filename: 'invite.ics', content: ics }] : undefined })) sent += 1;
    } catch (error) {
      console.error(`Guest email (${kind}) failed:`, error.message);
    }
  }
  return sent;
}

module.exports = { mailer, emailGuests };
