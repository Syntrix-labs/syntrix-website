import { useEffect, useState } from "react";

export type MeetingStatus = "Requested" | "Confirmed" | "Completed" | "Cancelled";

export type Meeting = {
  _id: string;
  title: string;
  date: string;
  time: string;
  timezone?: string;
  duration?: number;
  status: MeetingStatus;
  meetingLink?: string;
  meetingPlatform?: string;
  notes?: string;
  client?: { _id?: string; name?: string; email?: string };
  assignees?: string[];
  /** Outside guests (by email) the admin invited too. */
  guests?: string[];
  /** Real start/end instants, worked out by the server from date + time + timezone. */
  startsAt?: string | null;
  endsAt?: string | null;
  cancelledBy?: "client" | "staff";
  cancelReason?: string;
};

/**
 * Where a meeting stands right now:
 * requested · expired (request whose time passed) · upcoming · soon (≤15 min)
 * · live · ended · completed · cancelled
 */
export type Phase = "requested" | "expired" | "upcoming" | "soon" | "live" | "ended" | "completed" | "cancelled";

export const DURATIONS = [15, 30, 45, 60, 90];
export const PLATFORMS = ["Google Meet", "Zoom", "Phone", "Other"];
const SOON_MS = 15 * 60 * 1000;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const isLink = (s?: string) => /^https?:\/\//i.test(s || "");

export function startOf(m: Meeting): Date | null {
  if (m.startsAt) {
    const d = new Date(m.startsAt);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const d = new Date(`${m.date}T${/^\d{2}:\d{2}$/.test(m.time || "") ? m.time : "00:00"}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function endOf(m: Meeting): Date | null {
  if (m.endsAt) {
    const d = new Date(m.endsAt);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const s = startOf(m);
  return s ? new Date(s.getTime() + (m.duration || 45) * MIN) : null;
}

export function phaseOf(m: Meeting, now = Date.now()): Phase {
  if (m.status === "Cancelled") return "cancelled";
  if (m.status === "Completed") return "completed";
  const s = startOf(m);
  const e = endOf(m);
  if (!s || !e) return m.status === "Requested" ? "requested" : "upcoming";
  if (m.status === "Requested") return now >= s.getTime() ? "expired" : "requested";
  if (now >= e.getTime()) return "ended";
  if (now >= s.getTime()) return "live";
  if (s.getTime() - now <= SOON_MS) return "soon";
  return "upcoming";
}

/** Phases that still lie ahead (or are happening). */
export const isActive = (p: Phase) => p === "upcoming" || p === "soon" || p === "live";
export const isPast = (p: Phase) => p === "ended" || p === "completed" || p === "cancelled" || p === "expired";

export const bySoonest = (a: Meeting, b: Meeting) => (startOf(a)?.getTime() || 0) - (startOf(b)?.getTime() || 0);
export const byLatest = (a: Meeting, b: Meeting) => bySoonest(b, a);

/** Re-renders every `ms` so countdowns and "live now" stay current. */
export function useNow(ms = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    const wake = () => setNow(Date.now());
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [ms]);
  return now;
}

/** "3 days", "1 day 4 h", "3 h 20 min", "12 min", "under a minute" */
export function spanLabel(ms: number) {
  const a = Math.abs(ms);
  if (a < MIN) return "under a minute";
  if (a < HOUR) return `${Math.round(a / MIN)} min`;
  if (a < DAY) {
    const h = Math.floor(a / HOUR);
    const m = Math.round((a % HOUR) / MIN);
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  const d = Math.floor(a / DAY);
  const h = Math.floor((a % DAY) / HOUR);
  if (d >= 2) {
    const days = Math.round(a / DAY);
    return `${days} days`;
  }
  if (!h) return `${d} day`;
  return `${d} day${d === 1 ? "" : "s"} ${h} h`;
}

/** For things in the past: "40 min", "5 h", "2 days". */
export function agoLabel(ms: number) {
  const a = Math.abs(ms);
  if (a < DAY) return spanLabel(a).replace(/ \d+ min$/, "");
  const d = Math.round(a / DAY);
  return `${d} day${d === 1 ? "" : "s"}`;
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "Today", "Tomorrow", "Yesterday" or "Thu, 5 Nov" (adds the year when it isn't this year). */
export function dayLabel(d: Date, now = Date.now()) {
  const today = new Date(now);
  if (sameDay(d, today)) return "Today";
  if (sameDay(d, new Date(now + DAY))) return "Tomorrow";
  if (sameDay(d, new Date(now - DAY))) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** "7:05 pm" */
export const clock = (d: Date, timeZone?: string) =>
  d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, ...(timeZone ? { timeZone } : {}) });

/** "6:30 – 7:15 pm" style range in the viewer's time. */
export function timeRange(m: Meeting) {
  const s = startOf(m);
  const e = endOf(m);
  if (!s) return m.time;
  return e ? `${clock(s)} – ${clock(e)}` : clock(s);
}

export const viewerZone = () => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata";
    return tz === "Asia/Calcutta" ? "Asia/Kolkata" : tz;
  } catch {
    return "Asia/Kolkata";
  }
};

/** Short zone name: "IST", "EST", "GMT+4"… */
export function zoneLabel(tz: string, at = new Date()) {
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "IST";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value || tz;
  } catch {
    return tz;
  }
}

/** When the meeting was booked in another timezone: "10:00 am EST" (that side's local time), else "". */
export function theirTime(m: Meeting) {
  const tz = m.timezone || "Asia/Kolkata";
  const s = startOf(m);
  if (!s || tz === viewerZone()) return "";
  try {
    const there = clock(s, tz);
    return there === clock(s) ? "" : `${there} ${zoneLabel(tz, s)}`;
  } catch {
    return "";
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A Date as the viewer's local <input type="date"> / <input type="time"> values. */
export function localInputs(d: Date | null) {
  if (!d) return { date: "", time: "" };
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** The same instant written as date + time in another timezone (for keeping a meeting's own timezone). */
export function inputsIn(d: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

export const todayInput = () => localInputs(new Date()).date;

const icsStamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function googleCalendarUrl(m: Meeting, withWhom = "Syntrix Labs") {
  const s = startOf(m);
  const e = endOf(m);
  if (!s || !e) return "";
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: `${m.title} — ${withWhom}`,
    dates: `${icsStamp(s)}/${icsStamp(e)}`,
    details: `${isLink(m.meetingLink) ? `Join: ${m.meetingLink}\n` : ""}${m.notes || ""}`,
    location: isLink(m.meetingLink) ? m.meetingLink! : m.meetingPlatform || "",
  });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/** Downloads an .ics file (Apple Calendar, Outlook, phone calendars). */
export function downloadIcs(m: Meeting, withWhom = "Syntrix Labs") {
  const s = startOf(m);
  const e = endOf(m);
  if (!s || !e) return;
  const esc = (t: string) => t.replace(/\\/g, "\\\\").replace(/[,;]/g, (c) => `\\${c}`).replace(/\n/g, "\\n");
  const body = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Syntrix Labs//Meetings//EN",
    "BEGIN:VEVENT",
    `UID:${m._id}@syntrixlabs.in`,
    `DTSTAMP:${icsStamp(new Date())}`,
    `DTSTART:${icsStamp(s)}`,
    `DTEND:${icsStamp(e)}`,
    `SUMMARY:${esc(`${m.title} — ${withWhom}`)}`,
    `DESCRIPTION:${esc(`${isLink(m.meetingLink) ? `Join: ${m.meetingLink}\n` : ""}${m.notes || ""}`)}`,
    isLink(m.meetingLink) ? `URL:${m.meetingLink}` : "",
    `LOCATION:${esc(isLink(m.meetingLink) ? m.meetingLink! : m.meetingPlatform || "")}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT15M",
    "ACTION:DISPLAY",
    "DESCRIPTION:Meeting starts in 15 minutes",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
  const url = URL.createObjectURL(new Blob([body], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${m.title.replace(/[^\w\- ]+/g, "").trim() || "meeting"}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const PLATFORM_ICON: Record<string, string> = {
  "Google Meet": "ti-brand-google",
  Zoom: "ti-video",
  Phone: "ti-phone",
  Other: "ti-link",
};
