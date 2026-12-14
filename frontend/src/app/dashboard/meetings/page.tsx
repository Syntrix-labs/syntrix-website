"use client";

import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import DashboardShell from "@/components/layout/DashboardShell";
import SectionHeader from "@/components/ui/SectionHeader";
import { DashboardSkeleton } from "@/components/dashboard/States";
import { apiGet, apiPath, authHeaders } from "@/lib/api";
import {
  type Meeting,
  type Phase,
  DURATIONS,
  PLATFORM_ICON,
  byLatest,
  bySoonest,
  dayLabel,
  isActive,
  phaseOf,
  startOf,
  theirTime,
  timeRange,
  todayInput,
  useNow,
  viewerZone,
  zoneLabel,
} from "@/lib/meetings";
import { AddToCalendar, DateTile, JoinButton, PhaseBadge, SectionLabel, StartCountdown } from "@/components/meetings/MeetingBits";

const input =
  "w-full rounded-2xl border border-emerald-200/15 bg-emerald-950/50 px-4 py-3 text-sm text-emerald-50/85 outline-none transition placeholder:text-emerald-50/30 focus:border-emerald-400/60";

const ZONES = [
  ["Asia/Kolkata", "India (IST)"],
  ["Asia/Dubai", "Dubai (GST)"],
  ["Asia/Singapore", "Singapore"],
  ["Europe/London", "London"],
  ["Europe/Berlin", "Central Europe"],
  ["America/New_York", "New York (ET)"],
  ["America/Los_Angeles", "Los Angeles (PT)"],
  ["Australia/Sydney", "Sydney"],
  ["UTC", "UTC"],
];

async function post(path: string, body: unknown) {
  try {
    const res = await fetch(apiPath(path), { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: { message: "Couldn't reach the server — please try again." } };
  }
}

export default function MeetingsPage() {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [loading, setLoading] = useState(true);
  const [showPast, setShowPast] = useState(false);
  // "Request a call" form
  const zone = useMemo(() => viewerZone(), []);
  const [form, setForm] = useState({ title: "", date: "", time: "", duration: 30, timezone: "Asia/Kolkata", notes: "" });
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // ticks every second while something is close, otherwise every 30 s
  const [fast, setFast] = useState(false);
  const now = useNow(fast ? 1000 : 30000);

  const load = () => apiGet<Meeting[]>("/api/meetings", []).then(setMeetings);
  useEffect(() => {
    setForm((f) => ({ ...f, timezone: zone }));
    load().finally(() => setLoading(false));
    // keep in step if the team changes something while the page is open
    const id = setInterval(() => document.visibilityState === "visible" && load(), 60000);
    return () => clearInterval(id);
  }, [zone]);

  const withPhase = meetings.map((m) => ({ m, phase: phaseOf(m, now) }));
  const active = withPhase.filter((x) => isActive(x.phase)).sort((a, b) => bySoonest(a.m, b.m));
  const featured = active[0];
  const laterUpcoming = active.slice(1);
  const requests = withPhase.filter((x) => x.phase === "requested").sort((a, b) => bySoonest(a.m, b.m));
  const past = withPhase.filter((x) => !isActive(x.phase) && x.phase !== "requested").sort((a, b) => byLatest(a.m, b.m));

  const featuredStart = featured ? startOf(featured.m)?.getTime() ?? 0 : 0;
  const needFast = Boolean(featured && featuredStart - now < 86400000);
  useEffect(() => setFast(needFast), [needFast]);

  const request = async () => {
    if (!form.date || !form.time) return setMsg({ text: "Pick a date and a time.", error: true });
    setBusy(true);
    setMsg(null);
    const { ok, data } = await post("/api/meetings/book", { ...form, title: form.title.trim() || "Client consultation" });
    setBusy(false);
    if (!ok) return setMsg({ text: data.message || "Couldn't send the request — please try again.", error: true });
    setForm((f) => ({ ...f, title: "", date: "", time: "", notes: "" }));
    setMsg({ text: "Request sent! We'll confirm it soon — you'll get a message in Chat." });
    load();
  };

  const cancel = async (m: Meeting, reason: string) => {
    const { ok, data } = await post(`/api/meetings/${m._id}/cancel`, { reason });
    if (ok) setMeetings((prev) => prev.map((x) => (x._id === m._id ? { ...x, ...data.meeting } : x)));
    return ok ? null : data.message || "Couldn't cancel — please try again.";
  };

  if (loading) {
    return (
      <DashboardShell>
        <DashboardSkeleton />
      </DashboardShell>
    );
  }

  return (
    <DashboardShell>
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
        <SectionHeader
          icon="calendar"
          eyebrow="Meetings"
          title="Your meetings"
          description="See when you're meeting the Syntrix team, join with one tap, or ask for a new time."
        />

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <div className="space-y-7 xl:col-span-2">
            {featured ? (
              <FeaturedMeeting meeting={featured.m} phase={featured.phase} now={now} onCancel={cancel} />
            ) : (
              <div className="rounded-3xl border border-emerald-200/12 bg-emerald-950/30 p-6 backdrop-blur-md">
                <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-400/15 text-xl text-emerald-200">
                  <i className="ti ti-calendar-event" aria-hidden />
                </span>
                <p className="mt-4 text-lg font-light text-white">No meetings booked</p>
                <p className="mt-1 text-sm font-light text-emerald-50/55">
                  {requests.length ? "We'll confirm your request soon." : "Pick a time that suits you and we'll confirm it."}
                </p>
              </div>
            )}

            {requests.length > 0 && (
              <div>
                <SectionLabel count={requests.length} tone="amber">Waiting for confirmation</SectionLabel>
                <div className="space-y-3">
                  {requests.map(({ m, phase }) => (
                    <MeetingRow key={m._id} meeting={m} phase={phase} now={now} onCancel={cancel} />
                  ))}
                </div>
              </div>
            )}

            {laterUpcoming.length > 0 && (
              <div>
                <SectionLabel count={laterUpcoming.length}>Coming up</SectionLabel>
                <div className="space-y-3">
                  {laterUpcoming.map(({ m, phase }) => (
                    <MeetingRow key={m._id} meeting={m} phase={phase} now={now} onCancel={cancel} />
                  ))}
                </div>
              </div>
            )}

            {past.length > 0 && (
              <div>
                <SectionLabel count={past.length}>Past meetings</SectionLabel>
                <div className="space-y-3">
                  {(showPast ? past : past.slice(0, 4)).map(({ m, phase }) => (
                    <MeetingRow key={m._id} meeting={m} phase={phase} now={now} />
                  ))}
                </div>
                {past.length > 4 && (
                  <button onClick={() => setShowPast((v) => !v)} className="mt-3 text-sm text-emerald-300 hover:text-emerald-200">
                    {showPast ? "Show less" : `Show all ${past.length}`}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* ---------- request a call ---------- */}
          <div className="h-fit rounded-3xl border border-emerald-200/12 bg-emerald-950/30 p-5 backdrop-blur-md md:p-6 xl:sticky xl:top-6">
            <h2 className="text-xl font-light tracking-wide">Request a call</h2>
            <p className="mb-5 mt-1 text-sm font-light text-emerald-50/50">Pick a time that suits you — we&apos;ll confirm it and send the joining link.</p>

            <label className="mb-1 block text-xs text-emerald-50/55">What would you like to discuss?</label>
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Homepage design review" maxLength={120} className={`${input} mb-4`} />

            <div className="mb-4 grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-emerald-50/55">Date</label>
                <input type="date" min={todayInput()} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={input} />
              </div>
              <div>
                <label className="mb-1 block text-xs text-emerald-50/55">Time</label>
                <input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} className={input} />
              </div>
            </div>

            <label className="mb-1.5 block text-xs text-emerald-50/55">Length</label>
            <div className="mb-4 flex flex-wrap gap-2">
              {DURATIONS.filter((d) => d <= 60).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setForm({ ...form, duration: d })}
                  className={`rounded-full border px-3.5 py-1.5 text-xs transition ${
                    form.duration === d ? "border-emerald-400/60 bg-emerald-500/20 text-white" : "border-emerald-200/15 text-emerald-50/60 hover:border-emerald-300/40"
                  }`}
                >
                  {d} min
                </button>
              ))}
            </div>

            <label className="mb-1 block text-xs text-emerald-50/55">Your timezone</label>
            <select value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} className={`${input} mb-4`}>
              {!ZONES.some(([z]) => z === zone) && <option value={zone}>{zone.replace(/_/g, " ")} ({zoneLabel(zone)})</option>}
              {ZONES.map(([z, label]) => (
                <option key={z} value={z}>
                  {label}
                </option>
              ))}
            </select>

            <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Anything we should prepare? (optional)" rows={3} className={`${input} mb-4`} />

            <button
              onClick={request}
              disabled={busy}
              className="w-full rounded-2xl bg-emerald-500/90 py-3 font-medium tracking-wide text-white transition hover:bg-emerald-400 active:scale-[0.98] disabled:opacity-60"
            >
              {busy ? "Sending…" : "Request this time"}
            </button>
            {msg && <p className={`mt-3 text-center text-sm ${msg.error ? "text-red-300" : "text-emerald-200"}`}>{msg.text}</p>}
          </div>
        </div>
      </motion.div>
    </DashboardShell>
  );
}

type CancelFn = (m: Meeting, reason: string) => Promise<string | null>;

/** The next meeting, front and centre: countdown, join, add to calendar. */
function FeaturedMeeting({ meeting, phase, now, onCancel }: { meeting: Meeting; phase: Phase; now: number; onCancel: CancelFn }) {
  const start = startOf(meeting);
  const other = theirTime(meeting);
  const live = phase === "live";
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className={`relative overflow-hidden rounded-3xl border p-5 backdrop-blur-md md:p-7 ${
        live ? "border-red-400/35 bg-gradient-to-br from-red-500/15 to-emerald-950/50" : "border-emerald-400/30 bg-gradient-to-br from-emerald-500/15 to-emerald-950/40"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-emerald-100/50">{live ? "Happening now" : "Your next meeting"}</p>
        <span className="ml-auto">
          <PhaseBadge meeting={meeting} phase={phase} now={now} size="md" />
        </span>
      </div>
      <h2 className="mt-3 text-2xl font-light tracking-wide text-white md:text-3xl">{meeting.title}</h2>
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-emerald-50/70">
        <span>
          <i className="ti ti-calendar" aria-hidden /> {start ? `${dayLabel(start, now)}, ${start.toLocaleDateString(undefined, { day: "numeric", month: "long" })}` : meeting.date}
        </span>
        <span>
          <i className="ti ti-clock" aria-hidden /> {timeRange(meeting)}
        </span>
        <span>
          <i className={`ti ${PLATFORM_ICON[meeting.meetingPlatform || "Google Meet"] || "ti-video"}`} aria-hidden /> {meeting.meetingPlatform || "Google Meet"}
        </span>
      </p>
      {other && <p className="mt-1 text-xs text-emerald-50/40">Booked as {other}</p>}
      {!!meeting.guests?.length && (
        <p className="mt-1 text-xs text-emerald-50/55">
          <i className="ti ti-user-plus" aria-hidden /> Also joining: {meeting.guests.join(", ")}
        </p>
      )}

      {(phase === "upcoming" || phase === "soon") && (
        <div className="mt-5">
          <StartCountdown meeting={meeting} now={now} />
        </div>
      )}
      {phase === "soon" && <p className="mt-3 text-sm text-amber-100/90">Starting very soon — join a minute early to check your mic and camera.</p>}
      {live && <p className="mt-4 text-sm text-red-100/90">Your meeting has started — the team is waiting for you.</p>}

      {meeting.notes && <p className="mt-4 rounded-2xl border-l-2 border-emerald-400/50 bg-emerald-950/40 px-4 py-2.5 text-sm font-light text-emerald-50/70">{meeting.notes}</p>}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <JoinButton meeting={meeting} phase={phase} />
        <AddToCalendar meeting={meeting} />
        {!live && <CancelLink meeting={meeting} onCancel={onCancel} label="Can't make it?" />}
      </div>
    </motion.div>
  );
}

function MeetingRow({ meeting, phase, now, onCancel }: { meeting: Meeting; phase: Phase; now: number; onCancel?: CancelFn }) {
  const start = startOf(meeting);
  const dim = phase === "ended" || phase === "completed" || phase === "cancelled" || phase === "expired";
  return (
    <div className={`rounded-2xl border border-emerald-200/10 bg-emerald-950/40 p-3.5 ${dim ? "opacity-75" : ""}`}>
      <div className="flex items-center gap-3.5">
        <DateTile date={start} phase={phase} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-white">{meeting.title}</p>
          <p className="truncate text-xs text-emerald-50/50">
            {start ? `${dayLabel(start, now)} · ` : ""}
            {timeRange(meeting)} · {meeting.duration || 45} min
          </p>
          <div className="mt-1.5 sm:hidden">
            <PhaseBadge meeting={meeting} phase={phase} now={now} />
          </div>
        </div>
        <div className="hidden sm:block">
          <PhaseBadge meeting={meeting} phase={phase} now={now} />
        </div>
      </div>
      {phase === "expired" && <p className="mt-2 text-xs text-emerald-50/45">This time passed before we could confirm it — please request a new time.</p>}
      {phase === "cancelled" && meeting.cancelReason && <p className="mt-2 text-xs text-emerald-50/45">Reason: {meeting.cancelReason}</p>}
      {(isActive(phase) || phase === "requested") && onCancel && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-emerald-200/8 pt-3">
          <JoinButton meeting={meeting} phase={phase} />
          {isActive(phase) && <AddToCalendar meeting={meeting} />}
          {phase !== "live" && <CancelLink meeting={meeting} onCancel={onCancel} label={phase === "requested" ? "Withdraw request" : "Cancel"} />}
        </div>
      )}
    </div>
  );
}

/** "Cancel" that asks first (with an optional reason). */
function CancelLink({ meeting, onCancel, label }: { meeting: Meeting; onCancel: CancelFn; label: string }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!asking) {
    return (
      <button onClick={() => setAsking(true)} className="rounded-xl px-3 py-2.5 text-sm text-emerald-50/50 transition hover:text-red-200">
        {label}
      </button>
    );
  }
  return (
    <div className="mt-1 w-full space-y-2 rounded-2xl border border-red-400/25 bg-red-500/[0.06] p-3">
      <p className="text-sm text-red-100/85">{meeting.status === "Requested" ? "Withdraw this request?" : "Cancel this meeting? The team will be told."}</p>
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" className={`${input} py-2`} />
      <div className="flex gap-2">
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const err = await onCancel(meeting, reason.trim());
            setBusy(false);
            if (err) setError(err);
          }}
          className="rounded-xl bg-red-500/80 px-4 py-2 text-sm font-medium text-white transition hover:bg-red-500 disabled:opacity-60"
        >
          {busy ? "Cancelling…" : "Yes, cancel"}
        </button>
        <button onClick={() => setAsking(false)} className="rounded-xl px-4 py-2 text-sm text-emerald-50/60 hover:text-white">
          Keep it
        </button>
      </div>
      {error && <p className="text-xs text-red-300">{error}</p>}
    </div>
  );
}
