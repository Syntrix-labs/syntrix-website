"use client";

import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import DashboardShell from "@/components/layout/DashboardShell";
import SectionHeader from "@/components/ui/SectionHeader";
import { DashboardSkeleton, EmptyState } from "@/components/dashboard/States";
import { apiGet, apiPath, authHeaders } from "@/lib/api";
import {
  type Meeting,
  type Phase,
  DURATIONS,
  byLatest,
  bySoonest,
  dayLabel,
  inputsIn,
  isActive,
  localInputs,
  phaseOf,
  startOf,
  timeRange,
  todayInput,
  useNow,
  viewerZone,
  zoneLabel,
} from "@/lib/meetings";
import { AddToCalendar, DateTile, JoinButton, PhaseBadge, SectionLabel } from "@/components/meetings/MeetingBits";

type TeamMeeting = {
  _id: string;
  title: string;
  date: string;
  time: string;
  timezone?: string;
  duration?: number;
  agenda?: string;
  link?: string;
  attendees?: string[];
  createdBy?: { name?: string; email?: string };
  startsAt?: string | null;
  endsAt?: string | null;
};
type Person = { name: string; email: string };

const field =
  "w-full rounded-2xl border border-emerald-200/15 bg-emerald-950/50 px-4 py-3 text-sm text-emerald-50/85 outline-none transition placeholder:text-emerald-50/30 focus:border-emerald-400/60";
const btn = "inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm transition active:scale-[0.98] disabled:opacity-50";
const ghost = `${btn} border border-emerald-200/15 text-emerald-50/80 hover:border-emerald-300/50 hover:text-white`;
const primary = `${btn} bg-emerald-500/90 font-medium text-white hover:bg-emerald-400`;
const emptyForm = { title: "", date: "", time: "", duration: 30, link: "", agenda: "", attendees: [] as string[] };

const platformOf = (link?: string) => (/zoom\.us/i.test(link || "") ? "Zoom" : /meet\.google/i.test(link || "") ? "Google Meet" : "Other");

/** Team meetings use the same status/time helpers as client meetings. */
const asMeeting = (t: TeamMeeting): Meeting => ({
  _id: t._id,
  title: t.title,
  date: t.date,
  time: t.time,
  timezone: t.timezone,
  duration: t.duration || 30,
  status: "Confirmed",
  meetingLink: t.link,
  meetingPlatform: platformOf(t.link),
  notes: t.agenda,
  startsAt: t.startsAt,
  endsAt: t.endsAt,
});

async function send(path: string, method: string, body?: unknown) {
  try {
    const res = await fetch(apiPath(path), { method, headers: { "Content-Type": "application/json", ...authHeaders() }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: { message: "Couldn't reach the server — please try again." } };
  }
}

function DurationChips({ value, onChange }: { value: number; onChange: (d: number) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {DURATIONS.map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => onChange(d)}
          className={`rounded-full border px-3 py-1.5 text-xs transition ${value === d ? "border-emerald-400/60 bg-emerald-500/20 text-white" : "border-emerald-200/15 text-emerald-50/60 hover:border-emerald-300/40"}`}
        >
          {d < 60 ? `${d} min` : d === 60 ? "1 h" : `${d / 60} h`}
        </button>
      ))}
    </div>
  );
}

export default function TeamMeetingsPage() {
  const [meetings, setMeetings] = useState<TeamMeeting[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState<{ email: string; isAdmin: boolean }>({ email: "", isAdmin: false });
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAllPast, setShowAllPast] = useState(false);
  const [autoMeet, setAutoMeet] = useState(false);
  const [google, setGoogle] = useState<{ configured?: boolean; connected?: boolean; email?: string; error?: string | null }>({});
  const now = useNow(30000);
  const zone = useMemo(() => viewerZone(), []);

  const load = () => apiGet<TeamMeeting[]>("/api/team-meetings", []).then(setMeetings);
  useEffect(() => {
    Promise.all([
      load(),
      apiGet<Person[]>("/api/team-meetings/people", []).then(setPeople),
      apiGet<{ configured?: boolean; connected?: boolean; email?: string; error?: string | null }>("/api/meetings/google/status", {}).then((g) => {
        setGoogle(g);
        setAutoMeet(Boolean(g.connected && !g.error));
      }),
      apiGet<{ email?: string; isAdmin?: boolean }>("/api/auth/me", {}).then((u) => setMe({ email: (u.email || "").toLowerCase(), isAdmin: Boolean(u.isAdmin) })),
    ]).finally(() => setLoading(false));
  }, []);

  const nameOf = (email: string) => people.find((p) => p.email === email)?.name || email.split("@")[0];
  const others = people.filter((p) => p.email !== me.email);

  const schedule = async () => {
    if (!form.title.trim() || !form.date || !form.time) return setMsg({ text: "Add a title, a date and a time.", error: true });
    setSaving(true);
    setMsg(null);
    const { ok, data } = await send("/api/team-meetings", "POST", { ...form, timezone: zone });
    setSaving(false);
    if (!ok) return setMsg({ text: data.message || "Couldn't schedule — please try again.", error: true });
    setMeetings((prev) => [...prev, data.meeting]);
    setForm(emptyForm);
    setShowForm(false);
    setMsg({ text: `Scheduled. ${form.attendees.length ? "Everyone invited" : "The whole team"} has been emailed an invite.` });
  };

  const update = async (t: TeamMeeting, body: Record<string, unknown>) => {
    const { ok, data } = await send(`/api/team-meetings/${t._id}`, "PUT", body);
    if (ok) setMeetings((prev) => prev.map((x) => (x._id === t._id ? data.meeting : x)));
    return ok ? null : data.message || "Couldn't save — please try again.";
  };
  const makeMeet = async (t: TeamMeeting) => {
    const { ok, data } = await send(`/api/team-meetings/${t._id}/meet-link`, "POST", {});
    if (ok) setMeetings((prev) => prev.map((x) => (x._id === t._id ? data.meeting : x)));
    return ok ? null : data.message || "Couldn't make a Meet link — please try again.";
  };
  const remove = async (t: TeamMeeting) => {
    const { ok, data } = await send(`/api/team-meetings/${t._id}`, "DELETE");
    if (ok) setMeetings((prev) => prev.filter((x) => x._id !== t._id));
    return ok ? null : data.message || "Couldn't cancel — please try again.";
  };

  if (loading) {
    return (
      <DashboardShell type="admin">
        <DashboardSkeleton />
      </DashboardShell>
    );
  }

  const rows = meetings.map((t) => {
    const m = asMeeting(t);
    return { t, m, phase: phaseOf(m, now) };
  });
  const happening = rows.filter((r) => r.phase === "live" || r.phase === "soon").sort((a, b) => bySoonest(a.m, b.m));
  const upcoming = rows.filter((r) => r.phase === "upcoming").sort((a, b) => bySoonest(a.m, b.m));
  const past = rows.filter((r) => !isActive(r.phase)).sort((a, b) => byLatest(a.m, b.m));
  const card = (r: (typeof rows)[number]) => (
    <TeamMeetingCard
      key={r.t._id}
      t={r.t}
      m={r.m}
      phase={r.phase}
      now={now}
      canEdit={me.isAdmin || (r.t.createdBy?.email || "").toLowerCase() === me.email}
      who={r.t.attendees?.length ? r.t.attendees.map(nameOf).join(", ") : "Whole team"}
      onUpdate={update}
      onRemove={remove}
      onMakeMeet={autoMeet ? makeMeet : undefined}
    />
  );

  return (
    <DashboardShell type="admin">
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
        <SectionHeader
          icon="calendar-event"
          eyebrow="Team meetings"
          title="Team meetings"
          description="Internal calls for the Syntrix team. Everyone invited gets an email invite and a phone notification, plus a reminder 15 minutes before."
        />

        {/* ---------- Google Meet ---------- */}
        {google.configured && (autoMeet || me.isAdmin) && (
          <div className={`mb-4 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 ${autoMeet ? "border-emerald-300/20 bg-emerald-500/[0.06]" : "border-amber-300/30 bg-amber-400/[0.07]"}`}>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/90 text-lg text-[#1a73e8]">
              <i className="ti ti-brand-google-filled" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm text-white">{autoMeet ? "Google Meet links are made automatically" : "Automatic Google Meet links are off"}</p>
              <p className="text-xs leading-snug text-emerald-50/50">
                {autoMeet
                  ? "Leave the link empty when scheduling — everyone invited is added to the Meet and can join without waiting."
                  : google.error || "Connect Google Calendar on the Meetings page to turn them on."}
              </p>
            </div>
            {!autoMeet && me.isAdmin && (
              <a href="/admin/meetings" className={`${primary} w-full justify-center sm:w-auto`}>
                {google.error ? "Reconnect" : "Connect"}
              </a>
            )}
          </div>
        )}

        {/* ---------- schedule ---------- */}
        <div className="mb-8 rounded-3xl border border-emerald-300/20 bg-gradient-to-br from-emerald-500/10 to-emerald-950/30 p-5 backdrop-blur-sm md:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-light tracking-wide">Schedule a team meeting</h2>
              <p className="mt-0.5 text-sm text-emerald-50/50">Invite the whole team or just the people you need.</p>
            </div>
            {!showForm && (
              <button onClick={() => { setShowForm(true); setMsg(null); }} className={primary}>
                <i className="ti ti-calendar-plus" aria-hidden /> New meeting
              </button>
            )}
          </div>
          {msg && <p className={`mt-3 text-sm ${msg.error ? "text-red-300" : "text-emerald-200"}`}>{msg.text}</p>}

          {showForm && (
            <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Title (e.g. Sprint sync)" maxLength={120} className={`${field} md:col-span-2`} aria-label="Title" />
              <label className="block">
                <span className="mb-1 block px-1 text-[11px] uppercase tracking-wider text-emerald-100/45">Date</span>
                <input type="date" min={todayInput()} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={field} />
              </label>
              <label className="block">
                <span className="mb-1 block px-1 text-[11px] uppercase tracking-wider text-emerald-100/45">Start time ({zoneLabel(zone)})</span>
                <input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} className={field} />
              </label>
              <div className="md:col-span-2">
                <span className="mb-1.5 block px-1 text-[11px] uppercase tracking-wider text-emerald-100/45">Length</span>
                <DurationChips value={form.duration} onChange={(d) => setForm({ ...form, duration: d })} />
              </div>
              <input value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value })} placeholder={autoMeet ? "Leave empty — a Google Meet link is made for you" : "Meeting link — Google Meet / Zoom (optional)"} className={`${field} md:col-span-2`} aria-label="Meeting link" />
              <textarea value={form.agenda} onChange={(e) => setForm({ ...form, agenda: e.target.value })} placeholder="Agenda (optional)" rows={2} className={`${field} md:col-span-2`} />
              <div className="md:col-span-2">
                <span className="mb-1.5 block px-1 text-[11px] uppercase tracking-wider text-emerald-100/45">Who&apos;s invited</span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, attendees: [] })}
                    className={`rounded-full border px-3 py-1.5 text-xs transition ${!form.attendees.length ? "border-emerald-400/60 bg-emerald-500/20 text-white" : "border-emerald-200/15 text-emerald-50/55"}`}
                  >
                    {!form.attendees.length ? "✓ " : ""}Whole team
                  </button>
                  {others.map((p) => {
                    const on = form.attendees.includes(p.email);
                    return (
                      <button
                        key={p.email}
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, attendees: on ? f.attendees.filter((e) => e !== p.email) : [...f.attendees, p.email] }))}
                        className={`rounded-full border px-3 py-1.5 text-xs transition ${on ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-100" : "border-emerald-200/15 text-emerald-50/55 hover:border-emerald-300/40"}`}
                      >
                        {on ? "✓ " : ""}
                        {p.name}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex gap-2 md:col-span-2">
                <button onClick={schedule} disabled={saving} className={`${primary} flex-1 justify-center py-3 md:flex-none`}>
                  {saving ? "Scheduling…" : "Schedule meeting"}
                </button>
                <button onClick={() => { setShowForm(false); setForm(emptyForm); }} className={`${btn} text-emerald-50/60 hover:text-white`}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {rows.length === 0 ? (
          <EmptyState icon="calendar" title="No team meetings yet" hint="Schedule one above to keep the team in sync." />
        ) : (
          <div className="space-y-8">
            {happening.length > 0 && (
              <div>
                <SectionLabel count={happening.length} tone="live">Happening now</SectionLabel>
                <div className="space-y-4">{happening.map(card)}</div>
              </div>
            )}
            {upcoming.length > 0 && (
              <div>
                <SectionLabel count={upcoming.length}>Coming up</SectionLabel>
                <div className="space-y-4">{upcoming.map(card)}</div>
              </div>
            )}
            {past.length > 0 && (
              <div>
                <SectionLabel count={past.length}>Past</SectionLabel>
                <div className="space-y-4">{(showAllPast ? past : past.slice(0, 4)).map(card)}</div>
                {past.length > 4 && (
                  <button onClick={() => setShowAllPast((v) => !v)} className="mt-3 text-sm text-emerald-300 hover:text-emerald-200">
                    {showAllPast ? "Show less" : `Show all ${past.length}`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </motion.div>
    </DashboardShell>
  );
}

function TeamMeetingCard({
  t,
  m,
  phase,
  now,
  canEdit,
  who,
  onUpdate,
  onRemove,
  onMakeMeet,
}: {
  t: TeamMeeting;
  m: Meeting;
  phase: Phase;
  now: number;
  canEdit: boolean;
  who: string;
  onUpdate: (t: TeamMeeting, body: Record<string, unknown>) => Promise<string | null>;
  onRemove: (t: TeamMeeting) => Promise<string | null>;
  onMakeMeet?: (t: TeamMeeting) => Promise<string | null>;
}) {
  const start = startOf(m);
  const [panel, setPanel] = useState<"" | "time" | "link" | "cancel">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [when, setWhen] = useState(() => ({ ...localInputs(start), duration: t.duration || 30 }));
  const [link, setLink] = useState(t.link || "");
  const hot = phase === "live" || phase === "soon";
  const done = !isActive(phase);

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setError("");
    const err = await fn();
    setBusy(false);
    if (err) setError(err);
    else setPanel("");
  };

  return (
    <div
      className={`rounded-3xl border p-4 backdrop-blur-sm md:p-5 ${
        phase === "live" ? "border-red-400/35 bg-red-500/[0.07]" : hot ? "border-amber-300/30 bg-amber-400/[0.05]" : "border-emerald-200/12 bg-emerald-950/25"
      } ${done ? "opacity-75" : ""}`}
    >
      <div className="flex gap-4">
        <DateTile date={start} phase={phase} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3 className="text-lg font-light tracking-wide text-white md:text-xl">{t.title}</h3>
            <PhaseBadge meeting={m} phase={phase} now={now} size="md" />
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-emerald-50/65">
            <span>
              <i className="ti ti-clock" aria-hidden /> {start ? `${dayLabel(start, now)} · ` : ""}
              {timeRange(m)}
            </span>
            <span>{t.duration || 30} min</span>
          </p>
          <p className="mt-1 text-xs text-emerald-50/50">
            <i className="ti ti-users" aria-hidden /> {who}
            {t.createdBy?.name ? <span className="text-emerald-50/35"> · set up by {t.createdBy.name}</span> : null}
          </p>
          {t.agenda && <p className="mt-2 text-sm font-light text-emerald-50/55">{t.agenda}</p>}
        </div>
      </div>

      {!done && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-emerald-200/8 pt-4">
          <JoinButton meeting={m} phase={phase} />
          <AddToCalendar meeting={m} withWhom="Syntrix team" />
          {canEdit && (
            <>
              {onMakeMeet && !t.link && (
                <button disabled={busy} onClick={() => run(() => onMakeMeet(t))} className={primary}>
                  <i className="ti ti-brand-google-filled" aria-hidden /> {busy ? "Creating…" : "Create Meet link"}
                </button>
              )}
              <button onClick={() => setPanel(panel === "link" ? "" : "link")} className={ghost}>
                <i className="ti ti-link" aria-hidden /> {t.link ? "Change link" : "Add link"}
              </button>
              {phase !== "live" && (
                <button onClick={() => setPanel(panel === "time" ? "" : "time")} className={ghost}>
                  <i className="ti ti-calendar-time" aria-hidden /> Reschedule
                </button>
              )}
              <button onClick={() => setPanel(panel === "cancel" ? "" : "cancel")} className={`${btn} text-emerald-50/50 hover:text-red-200`}>
                Cancel
              </button>
            </>
          )}
        </div>
      )}

      {panel === "link" && (
        <div className="mt-3 flex flex-wrap gap-2 rounded-2xl border border-emerald-200/12 bg-emerald-950/40 p-3">
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://meet.google.com/… or Zoom link" className={`${field} min-w-0 flex-1 py-2`} autoFocus />
          <button disabled={busy} onClick={() => run(() => onUpdate(t, { link: link.trim() }))} className={primary}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      )}

      {panel === "time" && (
        <div className="mt-3 space-y-3 rounded-2xl border border-emerald-200/12 bg-emerald-950/40 p-3">
          <div className="grid grid-cols-2 gap-2">
            <input type="date" min={todayInput()} value={when.date} onChange={(e) => setWhen({ ...when, date: e.target.value })} className={`${field} py-2`} aria-label="New date" />
            <input type="time" value={when.time} onChange={(e) => setWhen({ ...when, time: e.target.value })} className={`${field} py-2`} aria-label="New time" />
          </div>
          <DurationChips value={when.duration} onChange={(d) => setWhen({ ...when, duration: d })} />
          <div className="flex flex-wrap gap-2">
            <button
              disabled={busy}
              onClick={() => {
                const at = new Date(`${when.date}T${when.time}`);
                if (!when.date || !when.time || Number.isNaN(at.getTime())) return setError("Pick a date and time.");
                const tz = t.timezone || "Asia/Kolkata";
                run(() => onUpdate(t, { ...inputsIn(at, tz), timezone: tz, duration: when.duration }));
              }}
              className={primary}
            >
              {busy ? "Saving…" : "Move & email everyone"}
            </button>
            <button onClick={() => setPanel("")} className={`${btn} text-emerald-50/60 hover:text-white`}>
              Close
            </button>
          </div>
        </div>
      )}

      {panel === "cancel" && (
        <div className="mt-3 space-y-2 rounded-2xl border border-red-400/25 bg-red-500/[0.06] p-3">
          <p className="text-sm text-red-100/85">Cancel this meeting? Everyone invited will get an email.</p>
          <div className="flex gap-2">
            <button disabled={busy} onClick={() => run(() => onRemove(t))} className={`${btn} bg-red-500/80 font-medium text-white hover:bg-red-500`}>
              {busy ? "Cancelling…" : "Cancel meeting"}
            </button>
            <button onClick={() => setPanel("")} className={`${btn} text-emerald-50/60 hover:text-white`}>
              Keep it
            </button>
          </div>
        </div>
      )}

      {done && canEdit && (
        <div className="mt-3">
          <button disabled={busy} onClick={() => run(() => onRemove(t))} className={`${btn} border border-emerald-200/15 py-2 text-xs text-emerald-50/60 hover:text-red-200`}>
            <i className="ti ti-trash" aria-hidden /> Remove
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </div>
  );
}
