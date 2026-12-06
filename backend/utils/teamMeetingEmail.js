const { sendMail } = require('./mailer');
const { escapeHtml, siteUrl } = require('./chatNotifier');
const { emailLayout } = require('./emailLayout');
const { startsAtOf, endsAtOf, durationOf, tzOf, whenLabel } = require('./meetingTime');

/**
 * Team-meeting emails: invite, new time, cancelled. One email per change,
 * addressed to everyone invited together (it's the internal team), with a
 * calendar file attached so it drops straight into Google/Apple/Outlook.
 */

// Swappable so tests can capture emails instead of sending them.
const mailer = { send: sendMail };

const isUrl = (s) => /^https?:\/\//i.test(String(s || ''));
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (t) => String(t || '').replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');

/** An .ics calendar file. Same UID for every version, so calendars update/remove the one event. */
function buildIcs(meeting, { cancelled = false } = {}) {
  const start = startsAtOf(meeting);
  const end = endsAtOf(meeting);
  if (!start || !end) return null;
  const link = isUrl(meeting.link) ? meeting.link : '';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Syntrix Labs//Team meetings//EN',
    `METHOD:${cancelled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:team-${meeting._id}@syntrixlabs.in`,
    `SEQUENCE:${Math.floor(Date.now() / 1000)}`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${icsText(meeting.title)}`,
    `DESCRIPTION:${icsText([link && `Join: ${link}`, meeting.agenda].filter(Boolean).join('\n'))}`,
    `LOCATION:${icsText(link || 'Syntrix Labs')}`,
    link ? `URL:${link}` : '',
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    cancelled ? '' : 'BEGIN:VALARM\r\nTRIGGER:-PT15M\r\nACTION:DISPLAY\r\nDESCRIPTION:Team meeting in 15 minutes\r\nEND:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return Buffer.from(lines.filter(Boolean).join('\r\n'));
}

function googleCalendarLink(meeting) {
  const start = startsAtOf(meeting);
  const end = endsAtOf(meeting);
  if (!start || !end) return '';
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: meeting.title,
    dates: `${stamp(start)}/${stamp(end)}`,
    details: [isUrl(meeting.link) && `Join: ${meeting.link}`, meeting.agenda].filter(Boolean).join('\n'),
    location: isUrl(meeting.link) ? meeting.link : '',
  });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/**
 * kind: 'invite' | 'moved' | 'cancelled'
 * people: [{ name, email }] to email; `by` = name of who did it.
 */
async function emailTeamMeeting(meeting, kind, { people = [], who: whoNames, by } = {}) {
  const to = [...new Set(people.map((p) => p.email).filter(Boolean))];
  if (!to.length) return false;
  const start = startsAtOf(meeting);
  const when = start ? whenLabel(start, tzOf(meeting)) : `${meeting.date} ${meeting.time}`;
  const link = isUrl(meeting.link) ? meeting.link : '';
  const page = `${siteUrl()}/admin/team-meetings`;
  const length = `${durationOf(meeting)} min`;
  const who = meeting.attendees && meeting.attendees.length ? (whoNames || people.map((p) => p.name)).filter(Boolean).join(', ') : 'Whole team';
  const title = escapeHtml(meeting.title);
  const byName = escapeHtml(by || 'The Syntrix team');

  const copy = {
    invite: {
      subject: `Team meeting: ${meeting.title} — ${when}`,
      heading: "You're invited to a team meeting",
      lead: `${byName} scheduled <strong>${title}</strong>.`,
    },
    moved: {
      subject: `New time: ${meeting.title} — ${when}`,
      heading: 'A team meeting has a new time',
      lead: `${byName} moved <strong>${title}</strong>. Here are the new details.`,
    },
    cancelled: {
      subject: `Cancelled: ${meeting.title} — ${when}`,
      heading: 'A team meeting was cancelled',
      lead: `${byName} cancelled <strong>${title}</strong>. You can remove it from your calendar.`,
    },
  }[kind];
  if (!copy) return false;

  const row = (label, value) =>
    `<tr><td style="padding:6px 14px 6px 0;color:#7f9a86;font-size:13px;white-space:nowrap;vertical-align:top">${label}</td><td style="padding:6px 0;color:#eafff2;font-size:14px">${value}</td></tr>`;
  const table = `<table role="presentation" style="border-collapse:collapse;margin:0 0 6px">${[
    row('When', escapeHtml(when)),
    row('Length', escapeHtml(length)),
    row('Who', escapeHtml(who)),
    link && kind !== 'cancelled' ? row('Link', `<a href="${escapeHtml(link)}" style="color:#34d399">${escapeHtml(link)}</a>`) : '',
  ].join('')}</table>`;

  const calendar = kind === 'cancelled' ? '' : googleCalendarLink(meeting);
  const html = emailLayout({
    heading: copy.heading,
    paragraphs: [copy.lead, table],
    quote: kind === 'cancelled' ? undefined : meeting.agenda,
    cta: link && kind !== 'cancelled' ? { href: link, label: 'Join meeting' } : { href: page, label: 'Open team meetings' },
    extra: calendar
      ? `<p style="margin:18px 0 0;font-size:13px;color:#7f9a86"><a href="${escapeHtml(calendar)}" style="color:#34d399">+ Add to Google Calendar</a> · or open the attached invite.ics</p>`
      : '',
  });
  const text = [
    copy.heading,
    '',
    `${meeting.title}`,
    `When: ${when} (${length})`,
    `Who: ${who}`,
    link && kind !== 'cancelled' ? `Join: ${link}` : '',
    meeting.agenda && kind !== 'cancelled' ? `Agenda: ${meeting.agenda}` : '',
    calendar ? `Add to Google Calendar: ${calendar}` : '',
    page,
  ].filter(Boolean).join('\n');

  const ics = buildIcs(meeting, { cancelled: kind === 'cancelled' });
  try {
    return await mailer.send({
      to,
      subject: copy.subject,
      html,
      text,
      attachments: ics ? [{ filename: 'invite.ics', content: ics }] : undefined,
    });
  } catch (error) {
    console.error(`Team meeting email (${kind}) failed:`, error.message);
    return false;
  }
}

module.exports = { mailer, emailTeamMeeting, buildIcs };
