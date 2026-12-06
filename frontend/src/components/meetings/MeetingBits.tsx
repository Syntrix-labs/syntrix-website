"use client";

import { useEffect, useRef, useState } from "react";
import {
  type Meeting,
  type Phase,
  downloadIcs,
  endOf,
  googleCalendarUrl,
  agoLabel,
  isLink,
  spanLabel,
  startOf,
} from "@/lib/meetings";

/** Live status pill: "Starts in 2 h 10 min", "● Live now · ends in 30 min", "Ended 2 h ago"… */
export function PhaseBadge({ meeting, phase, now, size = "sm" }: { meeting: Meeting; phase: Phase; now: number; size?: "sm" | "md" }) {
  const s = startOf(meeting)?.getTime() ?? now;
  const e = endOf(meeting)?.getTime() ?? now;
  const base = `inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium ${size === "md" ? "px-3 py-1.5 text-xs" : "px-2.5 py-1 text-[11px]"}`;
  const dot = (color: string) => (
    <span className="relative flex h-2 w-2">
      <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-70 ${color}`} />
      <span className={`relative inline-flex h-2 w-2 rounded-full ${color}`} />
    </span>
  );

  switch (phase) {
    case "live":
      return (
        <span className={`${base} border-red-400/40 bg-red-500/15 text-red-100`}>
          {dot("bg-red-400")} Live now · ends in {spanLabel(e - now)}
        </span>
      );
    case "soon":
      return (
        <span className={`${base} border-amber-300/40 bg-amber-400/15 text-amber-100`}>
          {dot("bg-amber-300")} Starts in {spanLabel(s - now)}
        </span>
      );
    case "upcoming":
      return (
        <span className={`${base} border-emerald-300/30 bg-emerald-500/12 text-emerald-100`}>
          <i className="ti ti-clock" aria-hidden /> Starts in {spanLabel(s - now)}
        </span>
      );
    case "requested":
      return (
        <span className={`${base} border-amber-300/30 bg-amber-400/10 text-amber-100`}>
          <i className="ti ti-hourglass" aria-hidden /> Awaiting confirmation
        </span>
      );
    case "expired":
      return (
        <span className={`${base} border-emerald-200/15 bg-emerald-950/40 text-emerald-50/50`}>
          <i className="ti ti-clock-off" aria-hidden /> Time passed
        </span>
      );
    case "ended":
      return (
        <span className={`${base} border-emerald-200/15 bg-emerald-950/40 text-emerald-50/60`}>
          <i className="ti ti-check" aria-hidden /> Ended {agoLabel(now - e)} ago
        </span>
      );
    case "completed":
      return (
        <span className={`${base} border-emerald-300/20 bg-emerald-500/10 text-emerald-200/80`}>
          <i className="ti ti-circle-check" aria-hidden /> Completed
        </span>
      );
    case "cancelled":
      return (
        <span className={`${base} border-red-400/25 bg-red-500/10 text-red-200/80`}>
          <i className="ti ti-circle-x" aria-hidden /> Cancelled{meeting.cancelledBy === "client" ? " by client" : ""}
        </span>
      );
  }
}

/** Calendar-page style date: NOV / 5 / Thu. */
export function DateTile({ date, phase }: { date: Date | null; phase?: Phase }) {
  const hot = phase === "live" || phase === "soon";
  const dim = phase === "ended" || phase === "completed" || phase === "cancelled" || phase === "expired";
  return (
    <div
      className={`flex w-14 shrink-0 flex-col items-center self-start rounded-2xl border py-2 text-center ${
        hot ? "border-emerald-300/50 bg-emerald-500/20" : "border-emerald-200/12 bg-emerald-900/40"
      } ${dim ? "opacity-60" : ""}`}
    >
      <span className="font-mono text-[9.5px] uppercase tracking-[0.15em] text-emerald-200/70">
        {date ? date.toLocaleDateString(undefined, { month: "short" }) : "—"}
      </span>
      <span className="text-xl font-light leading-tight text-white">{date ? date.getDate() : ""}</span>
      <span className="text-[10px] text-emerald-50/45">{date ? date.toLocaleDateString(undefined, { weekday: "short" }) : ""}</span>
    </div>
  );
}

/** Join button that gets louder as the meeting gets closer. */
export function JoinButton({ meeting, phase, full }: { meeting: Meeting; phase: Phase; full?: boolean }) {
  if (phase !== "upcoming" && phase !== "soon" && phase !== "live") return null;
  const width = full ? "w-full justify-center sm:w-auto" : "";
  if (!isLink(meeting.meetingLink)) {
    return (
      <span className={`inline-flex items-center gap-2 rounded-xl border border-emerald-200/15 px-4 py-2.5 text-sm text-emerald-50/45 ${width}`}>
        <i className="ti ti-link-off" aria-hidden /> {meeting.meetingPlatform === "Phone" ? "We'll call you" : "Link coming soon"}
      </span>
    );
  }
  const hot = phase === "live" || phase === "soon";
  return (
    <a
      href={meeting.meetingLink}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium text-white transition active:scale-[0.98] ${width} ${
        phase === "live"
          ? "bg-red-500/90 shadow-lg shadow-red-500/30 hover:bg-red-500"
          : hot
          ? "bg-emerald-500 shadow-lg shadow-emerald-500/30 hover:bg-emerald-400"
          : "bg-emerald-500/80 hover:bg-emerald-400"
      }`}
    >
      <i className={`ti ${phase === "live" ? "ti-player-play" : "ti-video"}`} aria-hidden />
      {phase === "live" ? "Join now" : hot ? "Join meeting" : "Join link"}
    </a>
  );
}

/** Big "starts in" clock for the next meeting. */
export function StartCountdown({ meeting, now }: { meeting: Meeting; now: number }) {
  const s = startOf(meeting)?.getTime();
  if (!s || s <= now) return null;
  const left = s - now;
  const parts: [number, string][] = [
    [Math.floor(left / 86400000), "days"],
    [Math.floor(left / 3600000) % 24, "hrs"],
    [Math.floor(left / 60000) % 60, "min"],
    [Math.floor(left / 1000) % 60, "sec"],
  ];
  const soon = left <= 15 * 60000;
  return (
    <div role="timer" aria-label={`Starts in ${spanLabel(left)}`} className="flex gap-2">
      {parts.map(([v, label]) => (
        <div
          key={label}
          className={`min-w-[3.4rem] rounded-2xl border px-2 py-2 text-center ${soon ? "border-amber-300/40 bg-amber-400/10" : "border-emerald-300/25 bg-emerald-500/10"}`}
        >
          <p className={`font-mono text-2xl font-light tabular-nums ${soon ? "text-amber-100" : "text-white"}`}>{String(v).padStart(2, "0")}</p>
          <p className="text-[10px] uppercase tracking-wider text-emerald-50/45">{label}</p>
        </div>
      ))}
    </div>
  );
}

/** "Add to calendar" → Google Calendar or a .ics file (Apple, Outlook, phone). */
export function AddToCalendar({ meeting, withWhom }: { meeting: Meeting; withWhom?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (!startOf(meeting)) return null;
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-2 rounded-xl border border-emerald-200/20 px-4 py-2.5 text-sm text-emerald-50/85 transition hover:border-emerald-300/50 hover:text-white"
        aria-expanded={open}
      >
        <i className="ti ti-calendar-plus" aria-hidden /> Add to calendar
      </button>
      {open && (
        <div className="absolute left-0 z-30 mt-2 w-56 overflow-hidden rounded-2xl border border-emerald-200/15 bg-[#0a1f16] shadow-2xl shadow-black/50">
          <a
            href={googleCalendarUrl(meeting, withWhom)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2.5 px-4 py-3 text-sm text-emerald-50/85 hover:bg-emerald-500/10"
          >
            <i className="ti ti-brand-google" aria-hidden /> Google Calendar
          </a>
          <button
            onClick={() => {
              downloadIcs(meeting, withWhom);
              setOpen(false);
            }}
            className="flex w-full items-center gap-2.5 border-t border-emerald-200/10 px-4 py-3 text-left text-sm text-emerald-50/85 hover:bg-emerald-500/10"
          >
            <i className="ti ti-brand-apple" aria-hidden /> Apple / Outlook (.ics)
          </button>
        </div>
      )}
    </div>
  );
}

/** Small section heading with a count. */
export function SectionLabel({ children, count, tone = "muted" }: { children: React.ReactNode; count?: number; tone?: "muted" | "live" | "amber" }) {
  const color = tone === "live" ? "text-red-200/80" : tone === "amber" ? "text-amber-200/80" : "text-emerald-100/45";
  return (
    <p className={`mb-3 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.25em] ${color}`}>
      {children}
      {count !== undefined && <span className="rounded-full bg-emerald-200/10 px-2 py-0.5 text-[10px] tracking-normal text-emerald-50/60">{count}</span>}
    </p>
  );
}
