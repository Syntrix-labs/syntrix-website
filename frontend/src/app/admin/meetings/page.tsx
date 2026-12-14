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
  PLATFORMS,
  PLATFORM_ICON,
  byLatest,
  bySoonest,
  dayLabel,
  inputsIn,
  isActive,
  isLink,
  localInputs,
  phaseOf,
  startOf,
  theirTime,
  timeRange,
  todayInput,
  useNow,
  viewerZone,
  zoneLabel,
} from "@/lib/meetings";
import { AddToCalendar, DateTile, JoinButton, PhaseBadge, SectionLabel } from "@/components/meetings/MeetingBits";

type TeamMember = { _id: string; name: string; email?: string; role?: string; isAdmin?: boolean };
type Client = { _id: string; name?: string; email?: string };
type GoogleStatus = { configured: boolean; connected: boolean; email?: string; error?: string | null };

const field =
  "w-full rounded-2xl border border-emerald-200/15 bg-emerald-950/50 px-4 py-3 text-sm text-emerald-50/85 outline-none transition placeholder:text-emerald-50/30 focus:border-emerald-400/60";
const btn = "inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm transition active:scale-[0.98] disabled:opacity-50";
const ghost = `${btn} border border-emerald-200/15 text-emerald-50/80 hover:border-emerald-300/50 hover:text-white`;
const primary = `${btn} bg-emerald-500/90 font-medium text-white hover:bg-emerald-400`;
const emptyForm = { client: "", title: "Project discussion", date: "", time: "", duration: 30, meetingPlatform: "Google Meet", meetingLink: "", notes: "", assignees: [] as string[], guests: [] as string[] };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Type an email, press Enter (or comma) → it becomes a chip. Paste several at once too. */
function GuestInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const add = () => {
    const parts = draft.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return;
    const bad = parts.find((p) => !EMAIL.test(p));
    if (bad) return setErr(`"${bad}" isn't an email address.`);
    onChange([...new Set([...value, ...parts])]);
    setDraft("");
    setErr("");
  };
  return (
    <div>
      <div className="flex gap-2">
        <input
          type="email"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add();
            }
          }}
          onBlur={() => draft.trim() && add()}
          placeholder="name@company.com"
          className={`${field} min-w-0 flex-1 py-2`}
          aria-label="Guest email"
        />
        <button type="button" onClick={add} className={ghost}>
          <i className="ti ti-plus" aria-hidden /> Add
        </button>
      </div>
      {value.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {value.map((g) => (
            <span key={g} className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/30 bg-emerald-500/12 py-1 pl-3 pr-1.5 text-xs text-emerald-50">
              {g}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== g))} aria-label={`Remove ${g}`} className="flex h-5 w-5 items-center justify-center rounded-full text-emerald-50/60 hover:bg-emerald-200/10 hover:text-white">
                <i className="ti ti-x text-[11px]" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}
      {err && <p className="mt-1.5 text-xs text-red-300">{err}</p>}
    </div>
  );
}

async function send(path: string, method: string, body: unknown) {
  try {
    const res = await fetch(apiPath(path), { method, headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify(body) });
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
          {d < 60 ? `${d} min` : `${d / 60 === 1 ? "1 h" : `${d / 60} h`}`}
        </button>
      ))}
    </div>
  );
}

function TeamChips({ team, selected, onToggle }: { team: TeamMember[]; selected: string[]; onToggle: (email: string) => void }) {
  if (!team.length) return <p className="text-xs text-emerald-50/40">Add team members on the Team page to invite them.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {team.map((member) => {
        const email = (member.email || "").toLowerCase();
        const on = selected.includes(email);
        return (
          <button
            key={member._id}
            type="button"
            onClick={() => onToggle(email)}
            className={`rounded-full border px-3 py-1.5 text-xs transition ${on ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-100" : "border-emerald-200/15 text-emerald-50/55 hover:border-emerald-300/40"}`}
          >
            {on ? "✓ " : ""}
            {member.name}
            {member.role ? <span className="text-emerald-50/40"> · {member.role}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export default function AdminMeetingsPage() {
  const [role, setRole] = useState<"admin" | "team" | null>(null);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [formMsg, setFormMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAllPast, setShowAllPast] = useState(false);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const now = useNow(30000);
  const zone = useMemo(() => viewerZone(), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const me = await apiGet<{ isAdmin?: boolean; isTeam?: boolean }>("/api/auth/me", {});
      if (cancelled) return;
      const isTeamOnly = !me.isAdmin && Boolean(me.isTeam);
      setRole(isTeamOnly ? "team" : "admin");
      if (isTeamOnly) {
        // Team members see the client meetings they were invited to join.
        await apiGet<Meeting[]>("/api/meetings/assigned", []).then((m) => !cancelled && setMeetings(m));
        return;
      }
      await Promise.all([
        apiGet<Meeting[]>("/api/meetings/admin/all", []).then((m) => !cancelled && setMeetings(m)),
        apiGet<TeamMember[]>("/api/team", []).then((t) => !cancelled && setTeam(t.filter((x) => x.email && !x.isAdmin))),
        apiGet<Client[]>("/api/admin/clients", []).then((c) => !cancelled && setClients(c)),
        apiGet<GoogleStatus | null>("/api/meetings/google/status", null).then((g) => !cancelled && setGoogle(g)),
      ]);
      // Opened from a client's "Schedule meeting" button: /admin/meetings?schedule=<clientId>
      const params = new URLSearchParams(window.location.search);
      const preset = params.get("schedule");
      if (preset && !cancelled) {
        setForm((f) => ({ ...f, client: preset }));
        setShowForm(true);
      }
      // Back from Google's consent screen.
      const g = params.get("google");
      if (g && !cancelled) {
        setFormMsg(
          g === "connected"
            ? { text: "Google Calendar connected — new meetings now get a Google Meet link automatically." }
            : { text: "Google Calendar wasn't connected. Please try again (and tick the Calendar permission).", error: true }
        );
        window.history.replaceState(null, "", "/admin/meetings");
      }
    })().finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const replace = (m?: Meeting) => m && setMeetings((prev) => prev.map((x) => (x._id === m._id ? { ...x, ...m } : x)));

  const update = async (m: Meeting, body: Record<string, unknown>) => {
    const { ok, data } = await send(`/api/meetings/${m._id}`, "PUT", body);
    if (ok) replace(data.meeting);
    return ok ? null : data.message || "Couldn't save — please try again.";
  };

  const connectGoogle = async () => {
    setGoogleBusy(true);
    const { ok, data } = await send("/api/meetings/google/connect", "POST", {});
    if (ok && data.url) window.location.href = data.url;
    else {
      setGoogleBusy(false);
      setFormMsg({ text: data.message || "Couldn't start the Google connection.", error: true });
    }
  };
  const disconnectGoogle = async () => {
    setGoogleBusy(true);
    await send("/api/meetings/google", "DELETE", {});
    setGoogle((g) => (g ? { ...g, connected: false, email: undefined, error: null } : g));
    setGoogleBusy(false);
  };
  const makeMeet = async (m: Meeting) => {
    const { ok, data } = await send(`/api/meetings/${m._id}/meet-link`, "POST", {});
    if (ok) replace(data.meeting);
    return ok ? null : data.message || "Couldn't make a Meet link — please try again.";
  };
  const autoMeet = Boolean(google?.connected && !google.error);

  const schedule = async () => {
    if (!form.date || !form.time) return setFormMsg({ text: "Pick a date and a time.", error: true });
    if (!form.client && !form.guests.length) return setFormMsg({ text: "Choose a client, or add at least one guest.", error: true });
    setSaving(true);
    setFormMsg(null);
    const { ok, data } = await send("/api/meetings", "POST", { ...form, timezone: zone, title: form.title.trim() || "Project discussion" });
    setSaving(false);
    if (!ok) return setFormMsg({ text: data.message || "Couldn't schedule the meeting — please try again.", error: true });
    const who = clients.find((c) => c._id === form.client)?.name || "The client";
    setMeetings((prev) => [data.meeting, ...prev]);
    setForm(emptyForm);
    setShowForm(false);
    const guestNote = form.guests.length ? ` ${form.guests.length === 1 ? "Your guest has" : `${form.guests.length} guests have`} been emailed an invite.` : "";
    setFormMsg({
      text: form.client ? `Meeting booked. ${who} has been notified in Chat${data.emailed ? " and by email" : ""}.${guestNote}` : `Meeting booked.${guestNote}`,
    });
  };

  if (loading || role === null) {
    return (
      <DashboardShell type="admin">
        <DashboardSkeleton />
      </DashboardShell>
    );
  }

  const withPhase = meetings.map((m) => ({ m, phase: phaseOf(m, now) }));
  const sorted = (list: typeof withPhase, latest = false) => list.sort((a, b) => (latest ? byLatest(a.m, b.m) : bySoonest(a.m, b.m)));
  const isToday = (m: Meeting) => {
    const s = startOf(m);
    return !!s && s.toDateString() === new Date(now).toDateString();
  };
  const happening = sorted(withPhase.filter((x) => x.phase === "live" || x.phase === "soon"));
  const requests = sorted(withPhase.filter((x) => x.phase === "requested" || x.phase === "expired"));
  const today = sorted(withPhase.filter((x) => x.phase === "upcoming" && isToday(x.m)));
  const later = sorted(withPhase.filter((x) => x.phase === "upcoming" && !isToday(x.m)));
  const past = sorted(withPhase.filter((x) => ["ended", "completed", "cancelled"].includes(x.phase)), true);
  const week = withPhase.filter((x) => isActive(x.phase) && (startOf(x.m)?.getTime() || 0) - now < 7 * 86400000).length;

  // -------- Team member: read-only "meetings I'm invited to" --------
  if (role === "team") {
    const mine = [...happening, ...today, ...later];
    return (
      <DashboardShell type="admin">
        <SectionHeader
          icon="calendar"
          eyebrow="Client meetings"
          title="Meetings you're invited to"
          description="Client meetings an admin asked you to join. Join from here when the meeting starts."
        />
        {mine.length === 0 && past.length === 0 ? (
          <EmptyState icon="calendar" title="No meetings assigned" hint="When an admin invites you to a client meeting, it shows up here and you get a notification." />
        ) : (
          <div className="space-y-7">
            {mine.length > 0 && (
              <div>
                <SectionLabel count={mine.length}>Coming up</SectionLabel>
                <div className="space-y-3">
                  {mine.map(({ m, phase }) => (
                    <MeetingCard key={m._id} meeting={m} phase={phase} now={now} readOnly />
                  ))}
                </div>
              </div>
            )}
            {past.length > 0 && (
              <div>
                <SectionLabel count={past.length}>Past</SectionLabel>
                <div className="space-y-3">
                  {past.slice(0, 6).map(({ m, phase }) => (
                    <MeetingCard key={m._id} meeting={m} phase={phase} now={now} readOnly />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </DashboardShell>
    );
  }

  // -------- Admin --------
  const card = (x: { m: Meeting; phase: Phase }) => (
    <MeetingCard key={x.m._id} meeting={x.m} phase={x.phase} now={now} team={team} onUpdate={update} onMakeMeet={autoMeet ? makeMeet : undefined} />
  );

  return (
    <DashboardShell type="admin">
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
        <SectionHeader
          icon="calendar"
          eyebrow="Meetings"
          title="Client meetings"
          description="Book calls with clients, confirm their requests, and join with one tap. Clients are notified automatically and reminded before each meeting."
        />

        {/* ---------- at a glance ---------- */}
        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { label: "Live now", value: withPhase.filter((x) => x.phase === "live").length, icon: "ti-broadcast", hot: "text-red-200" },
            { label: "Today", value: happening.length + today.length, icon: "ti-calendar-event", hot: "text-emerald-200" },
            { label: "Need approval", value: requests.filter((x) => x.phase === "requested").length, icon: "ti-hourglass", hot: "text-amber-200" },
            { label: "Next 7 days", value: week, icon: "ti-calendar-week", hot: "text-emerald-200" },
          ].map((s) => (
            <div key={s.label} className="rounded-2xl border border-emerald-200/10 bg-emerald-950/35 px-4 py-3">
              <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-emerald-100/45">
                <i className={`ti ${s.icon}`} aria-hidden /> {s.label}
              </p>
              <p className={`mt-1 text-2xl font-light ${s.value ? s.hot : "text-emerald-50/40"}`}>{s.value}</p>
            </div>
          ))}
        </div>

        {/* ---------- Google Meet connection ---------- */}
        {google?.configured && (
          <div
            className={`mb-4 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 ${
              google.error ? "border-amber-300/30 bg-amber-400/[0.07]" : autoMeet ? "border-emerald-300/20 bg-emerald-500/[0.06]" : "border-emerald-200/12 bg-emerald-950/35"
            }`}
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/90 text-lg text-[#1a73e8]">
              <i className="ti ti-brand-google-filled" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm text-white">{autoMeet ? "Google Meet links are made automatically" : "Automatic Google Meet links"}</p>
              <p className="text-xs leading-snug text-emerald-50/50">
                {google.error
                  ? google.error
                  : autoMeet
                  ? `Connected as ${google.email || "your Google account"} · meetings also appear in that Google Calendar`
                  : "Connect your Google Calendar once — every new meeting then gets its own Meet link."}
              </p>
            </div>
            {autoMeet ? (
              <button onClick={disconnectGoogle} disabled={googleBusy} className={`${btn} py-2 text-xs text-emerald-50/50 hover:text-red-200`}>
                Disconnect
              </button>
            ) : (
              <button onClick={connectGoogle} disabled={googleBusy} className={`${primary} w-full justify-center sm:w-auto`}>
                {googleBusy ? "Opening Google…" : google.error ? "Reconnect" : "Connect Google Calendar"}
              </button>
            )}
          </div>
        )}

        {/* ---------- arrange a meeting ---------- */}
        <div className="mb-8 rounded-3xl border border-emerald-300/20 bg-gradient-to-br from-emerald-500/10 to-emerald-950/30 p-5 backdrop-blur-sm md:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-light tracking-wide">Arrange a meeting</h2>
              <p className="mt-0.5 text-sm text-emerald-50/50">With a client, a guest, or both — everyone gets an invite with an &quot;Add to calendar&quot; link.</p>
            </div>
            {!showForm && (
              <button onClick={() => { setShowForm(true); setFormMsg(null); }} className={primary}>
                <i className="ti ti-calendar-plus" aria-hidden /> Schedule a meeting
              </button>
            )}
          </div>
          {formMsg && <p className={`mt-3 text-sm ${formMsg.error ? "text-red-300" : "text-emerald-200"}`}>{formMsg.text}</p>}

          {showForm && (
            <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
              <select value={form.client} onChange={(e) => setForm({ ...form, client: e.target.value })} className={field} aria-label="Client">
                <option value="">No client — guests only</option>
                {clients.map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.name}
                    {c.email ? ` — ${c.email}` : ""}
                  </option>
                ))}
              </select>
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Meeting title" className={field} aria-label="Meeting title" />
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
              <select value={form.meetingPlatform} onChange={(e) => setForm({ ...form, meetingPlatform: e.target.value })} className={field} aria-label="Platform">
                {PLATFORMS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <input
                value={form.meetingLink}
                onChange={(e) => setForm({ ...form, meetingLink: e.target.value })}
                placeholder={
                  form.meetingPlatform === "Phone"
                    ? "Phone number (optional)"
                    : autoMeet && form.meetingPlatform === "Google Meet"
                    ? "Leave empty — a Google Meet link is made for you"
                    : "Meeting link — Google Meet / Zoom (optional)"
                }
                className={field}
                aria-label="Meeting link"
              />
              <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Agenda / note for the client (optional)" rows={2} className={`${field} md:col-span-2`} />
              <div className="md:col-span-2">
                <span className="mb-1.5 block px-1 text-[11px] uppercase tracking-wider text-emerald-100/45">Who joins from the team</span>
                <TeamChips
                  team={team}
                  selected={form.assignees}
                  onToggle={(email) => setForm((f) => ({ ...f, assignees: f.assignees.includes(email) ? f.assignees.filter((e) => e !== email) : [...f.assignees, email] }))}
                />
              </div>
              <div className="md:col-span-2">
                <span className="mb-1.5 block px-1 text-[11px] uppercase tracking-wider text-emerald-100/45">
                  {form.client ? "Guests — anyone else, by email (optional)" : "Guests — who's joining, by email (add at least one)"}
                </span>
                <GuestInput value={form.guests} onChange={(guests) => setForm((f) => ({ ...f, guests }))} />
                <p className="mt-1.5 px-1 text-[11px] text-emerald-50/40">Each guest gets an email invite with the link and a calendar file.</p>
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

        {meetings.length === 0 ? (
          <EmptyState icon="calendar" title="No meetings yet" hint="Schedule one above, or wait for a client to request a time." />
        ) : (
          <div className="space-y-8">
            {happening.length > 0 && (
              <div>
                <SectionLabel count={happening.length} tone="live">Happening now</SectionLabel>
                <div className="space-y-4">{happening.map(card)}</div>
              </div>
            )}
            {requests.length > 0 && (
              <div>
                <SectionLabel count={requests.length} tone="amber">Needs your approval</SectionLabel>
                <div className="space-y-4">{requests.map(card)}</div>
              </div>
            )}
            {today.length > 0 && (
              <div>
                <SectionLabel count={today.length}>Later today</SectionLabel>
                <div className="space-y-4">{today.map(card)}</div>
              </div>
            )}
            {later.length > 0 && (
              <div>
                <SectionLabel count={later.length}>Coming up</SectionLabel>
                <div className="space-y-4">{later.map(card)}</div>
              </div>
            )}
            {past.length > 0 && (
              <div>
                <SectionLabel count={past.length}>Past</SectionLabel>
                <div className="space-y-4">{(showAllPast ? past : past.slice(0, 5)).map(card)}</div>
                {past.length > 5 && (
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

type UpdateFn = (m: Meeting, body: Record<string, unknown>) => Promise<string | null>;
type Panel = "" | "time" | "link" | "team" | "guests" | "cancel";

function MeetingCard({
  meeting,
  phase,
  now,
  team = [],
  onUpdate,
  onMakeMeet,
  readOnly,
}: {
  meeting: Meeting;
  phase: Phase;
  now: number;
  team?: TeamMember[];
  onUpdate?: UpdateFn;
  onMakeMeet?: (m: Meeting) => Promise<string | null>;
  readOnly?: boolean;
}) {
  const start = startOf(meeting);
  const other = theirTime(meeting);
  const [panel, setPanel] = useState<Panel>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState(meeting.meetingLink && isLink(meeting.meetingLink) ? meeting.meetingLink : "");
  const [reason, setReason] = useState("");
  const [guestDraft, setGuestDraft] = useState<string[]>(meeting.guests || []);
  const [when, setWhen] = useState(() => ({ ...localInputs(start), duration: meeting.duration || 45 }));
  const hot = phase === "live" || phase === "soon";
  const dim = phase === "ended" || phase === "completed" || phase === "cancelled";
  const invited = (meeting.assignees || []).map((e) => team.find((t) => (t.email || "").toLowerCase() === e)?.name || e.split("@")[0]);

  const run = async (body: Record<string, unknown>, after?: () => void) => {
    if (!onUpdate) return;
    setBusy(true);
    setError("");
    const err = await onUpdate(meeting, body);
    setBusy(false);
    if (err) setError(err);
    else {
      setPanel("");
      after?.();
    }
  };

  /** New date/time typed in the admin's own time → keep the meeting in its booked timezone. */
  const moveBody = () => {
    const at = new Date(`${when.date}T${when.time}`);
    if (!when.date || !when.time || Number.isNaN(at.getTime())) return null;
    const tz = meeting.timezone || "Asia/Kolkata";
    return { ...inputsIn(at, tz), timezone: tz, duration: when.duration };
  };

  return (
    <div
      className={`rounded-3xl border p-4 backdrop-blur-sm md:p-5 ${
        phase === "live" ? "border-red-400/35 bg-red-500/[0.07]" : hot ? "border-amber-300/30 bg-amber-400/[0.05]" : "border-emerald-200/12 bg-emerald-950/25"
      } ${dim ? "opacity-80" : ""}`}
    >
      <div className="flex gap-4">
        <DateTile date={start} phase={phase} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-emerald-300">
                {meeting.client ? (
                  <>
                    {meeting.client.name || "Client"}
                    {meeting.client.email ? <span className="font-normal text-emerald-50/40"> · {meeting.client.email}</span> : null}
                  </>
                ) : (
                  <>
                    <i className="ti ti-user-plus" aria-hidden /> Guest meeting
                  </>
                )}
              </p>
              <h3 className="mt-0.5 text-lg font-light tracking-wide text-white md:text-xl">{meeting.title}</h3>
            </div>
            <PhaseBadge meeting={meeting} phase={phase} now={now} size="md" />
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-emerald-50/65">
            <span>
              <i className="ti ti-clock" aria-hidden /> {start ? `${dayLabel(start, now)} · ` : ""}
              {timeRange(meeting)}
            </span>
            <span>{meeting.duration || 45} min</span>
            <span>
              <i className={`ti ${PLATFORM_ICON[meeting.meetingPlatform || "Google Meet"] || "ti-video"}`} aria-hidden /> {meeting.meetingPlatform || "Google Meet"}
            </span>
          </p>
          {other && <p className="mt-0.5 text-xs text-emerald-50/40">Client&apos;s time: {other}</p>}
          {meeting.notes && <p className="mt-2 text-sm font-light text-emerald-50/50">{meeting.notes}</p>}
          {readOnly ? (
            <p className="mt-2 text-xs text-emerald-50/50">
              <i className="ti ti-user-check" aria-hidden /> You&apos;re invited to this meeting
            </p>
          ) : (
            invited.length > 0 && (
              <p className="mt-2 text-xs text-emerald-50/50">
                <i className="ti ti-users" aria-hidden /> With {invited.join(", ")}
              </p>
            )
          )}
          {!!meeting.guests?.length && (
            <p className="mt-1 text-xs text-emerald-50/50">
              <i className="ti ti-user-plus" aria-hidden /> Guests: {meeting.guests.join(", ")}
            </p>
          )}
          {phase === "cancelled" && meeting.cancelReason && <p className="mt-2 text-xs text-red-200/70">Reason: {meeting.cancelReason}</p>}
          {phase === "expired" && <p className="mt-2 text-xs text-amber-100/70">This request&apos;s time passed before it was confirmed. Pick a new time to confirm it, or dismiss it.</p>}
        </div>
      </div>

      {/* ---------- actions ---------- */}
      {!dim && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-emerald-200/8 pt-4">
          <JoinButton meeting={meeting} phase={phase} />
          {!readOnly && phase === "requested" && (
            <>
              <button disabled={busy} onClick={() => run({ status: "Confirmed", ...(link ? { meetingLink: link } : {}) })} className={primary}>
                <i className="ti ti-check" aria-hidden /> Confirm
              </button>
              <button onClick={() => setPanel(panel === "link" ? "" : "link")} className={ghost}>
                <i className="ti ti-link" aria-hidden /> {link ? "Link added" : "Add link"}
              </button>
              <button onClick={() => setPanel(panel === "time" ? "" : "time")} className={ghost}>
                <i className="ti ti-calendar-time" aria-hidden /> Other time
              </button>
              <button onClick={() => { setGuestDraft(meeting.guests || []); setPanel(panel === "guests" ? "" : "guests"); }} className={ghost}>
                <i className="ti ti-user-plus" aria-hidden /> Guests{meeting.guests?.length ? ` (${meeting.guests.length})` : ""}
              </button>
              <button onClick={() => setPanel(panel === "cancel" ? "" : "cancel")} className={`${btn} text-emerald-50/50 hover:text-red-200`}>
                Decline
              </button>
            </>
          )}
          {!readOnly && phase === "expired" && (
            <>
              <button onClick={() => setPanel(panel === "time" ? "" : "time")} className={primary}>
                <i className="ti ti-calendar-time" aria-hidden /> Pick a new time
              </button>
              <button disabled={busy} onClick={() => run({ status: "Cancelled" })} className={`${btn} text-emerald-50/50 hover:text-red-200`}>
                Dismiss
              </button>
            </>
          )}
          {!readOnly && isActive(phase) && (
            <>
              {onMakeMeet && !isLink(meeting.meetingLink) && meeting.meetingPlatform !== "Phone" && (
                <button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError("");
                    const err = await onMakeMeet(meeting);
                    setBusy(false);
                    if (err) setError(err);
                  }}
                  className={primary}
                >
                  <i className="ti ti-brand-google-filled" aria-hidden /> {busy ? "Creating…" : "Create Meet link"}
                </button>
              )}
              <button onClick={() => setPanel(panel === "link" ? "" : "link")} className={ghost}>
                <i className="ti ti-link" aria-hidden /> {isLink(meeting.meetingLink) ? "Change link" : "Add link"}
              </button>
              {phase !== "live" && (
                <button onClick={() => setPanel(panel === "time" ? "" : "time")} className={ghost}>
                  <i className="ti ti-calendar-time" aria-hidden /> Reschedule
                </button>
              )}
              <button onClick={() => { setGuestDraft(meeting.guests || []); setPanel(panel === "guests" ? "" : "guests"); }} className={ghost}>
                <i className="ti ti-user-plus" aria-hidden /> Guests{meeting.guests?.length ? ` (${meeting.guests.length})` : ""}
              </button>
              <button onClick={() => setPanel(panel === "team" ? "" : "team")} className={ghost}>
                <i className="ti ti-users" aria-hidden /> Team{meeting.assignees?.length ? ` (${meeting.assignees.length})` : ""}
              </button>
              {phase === "live" && (
                <button disabled={busy} onClick={() => run({ status: "Completed" })} className={ghost}>
                  <i className="ti ti-circle-check" aria-hidden /> Finish
                </button>
              )}
              {phase !== "live" && (
                <button onClick={() => setPanel(panel === "cancel" ? "" : "cancel")} className={`${btn} text-emerald-50/50 hover:text-red-200`}>
                  Cancel
                </button>
              )}
            </>
          )}
          {readOnly && isActive(phase) && <AddToCalendar meeting={meeting} withWhom={meeting.client?.name || "client"} />}
        </div>
      )}

      {/* ---------- inline editors ---------- */}
      {panel === "link" && (
        <div className="mt-3 flex flex-wrap gap-2 rounded-2xl border border-emerald-200/12 bg-emerald-950/40 p-3">
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://meet.google.com/… or Zoom link" className={`${field} min-w-0 flex-1 py-2`} autoFocus />
          {phase === "requested" ? (
            <button onClick={() => setPanel("")} className={primary}>
              Done
            </button>
          ) : (
            <button disabled={busy} onClick={() => run({ meetingLink: link.trim() })} className={primary}>
              {busy ? "Saving…" : "Save & tell client"}
            </button>
          )}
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
                const body = moveBody();
                if (!body) return setError("Pick a date and time.");
                run(phase === "requested" || phase === "expired" ? { ...body, status: "Confirmed", ...(link ? { meetingLink: link } : {}) } : body);
              }}
              className={primary}
            >
              {busy ? "Saving…" : phase === "requested" || phase === "expired" ? "Confirm at this time" : "Move & tell client"}
            </button>
            <button onClick={() => setPanel("")} className={`${btn} text-emerald-50/60 hover:text-white`}>
              Close
            </button>
          </div>
          <p className="text-[11px] text-emerald-50/40">Times are in your timezone ({zoneLabel(viewerZone())}). The client sees them in theirs.</p>
        </div>
      )}

      {panel === "guests" && (
        <div className="mt-3 space-y-2 rounded-2xl border border-emerald-200/12 bg-emerald-950/40 p-3">
          <GuestInput value={guestDraft} onChange={setGuestDraft} />
          <div className="flex flex-wrap gap-2">
            <button disabled={busy} onClick={() => run({ guests: guestDraft })} className={primary}>
              {busy ? "Saving…" : phase === "requested" ? "Save guests" : "Save & email guests"}
            </button>
            <button onClick={() => setPanel("")} className={`${btn} text-emerald-50/60 hover:text-white`}>
              Close
            </button>
          </div>
          <p className="text-[11px] text-emerald-50/40">
            {phase === "requested"
              ? "Guests get their invite when you confirm the meeting."
              : "New guests get an invite; anyone you remove is told it's cancelled for them."}
          </p>
        </div>
      )}

      {panel === "team" && (
        <div className="mt-3 rounded-2xl border border-emerald-200/12 bg-emerald-950/40 p-3">
          <TeamChips
            team={team}
            selected={meeting.assignees || []}
            onToggle={(email) => {
              const cur = meeting.assignees || [];
              run({ assignees: cur.includes(email) ? cur.filter((e) => e !== email) : [...cur, email] }, () => setPanel("team"));
            }}
          />
          <p className="mt-2 text-[11px] text-emerald-50/40">Invited members see this meeting (and the join link) in their dashboard.</p>
        </div>
      )}

      {panel === "cancel" && (
        <div className="mt-3 space-y-2 rounded-2xl border border-red-400/25 bg-red-500/[0.06] p-3">
          <p className="text-sm text-red-100/85">{phase === "requested" ? "Decline this request? The client will be asked to pick another time." : "Cancel this meeting? The client will be told."}</p>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for the client (optional)" className={`${field} py-2`} />
          <div className="flex gap-2">
            <button disabled={busy} onClick={() => run({ status: "Cancelled", cancelReason: reason.trim() })} className={`${btn} bg-red-500/80 font-medium text-white hover:bg-red-500`}>
              {busy ? "Saving…" : phase === "requested" ? "Decline" : "Cancel meeting"}
            </button>
            <button onClick={() => setPanel("")} className={`${btn} text-emerald-50/60 hover:text-white`}>
              Keep it
            </button>
          </div>
        </div>
      )}

      {phase === "ended" && !readOnly && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button disabled={busy} onClick={() => run({ status: "Completed" })} className={`${btn} border border-emerald-200/15 py-2 text-xs text-emerald-50/70 hover:text-white`}>
            <i className="ti ti-circle-check" aria-hidden /> Mark as completed
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </div>
  );
}
