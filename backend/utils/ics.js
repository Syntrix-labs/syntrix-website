/** A single-event .ics calendar file (Google, Apple, Outlook). Same `uid` each time so calendars update/remove the one event. */
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const esc = (t) => String(t || '').replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');

function buildIcs({ uid, title, start, end, link, description, cancelled = false }) {
  if (!start || !end) return null;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Syntrix Labs//Meetings//EN',
    `METHOD:${cancelled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:${uid}@syntrixlabs.in`,
    `SEQUENCE:${Math.floor(Date.now() / 1000)}`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${esc(title)}`,
    `DESCRIPTION:${esc([link && `Join: ${link}`, description].filter(Boolean).join('\n'))}`,
    `LOCATION:${esc(link || 'Syntrix Labs')}`,
    link ? `URL:${link}` : '',
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    cancelled ? '' : 'BEGIN:VALARM\r\nTRIGGER:-PT15M\r\nACTION:DISPLAY\r\nDESCRIPTION:Meeting in 15 minutes\r\nEND:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return Buffer.from(lines.filter(Boolean).join('\r\n'));
}

module.exports = { buildIcs, stamp };
