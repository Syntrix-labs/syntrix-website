const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const Integration = require('../models/Integration');

/**
 * Google Calendar → automatic Google Meet links.
 *
 * An admin connects a Google account once (Meetings page → "Connect Google
 * Calendar"). We keep its refresh token (encrypted) and, for each meeting
 * without a link, create a calendar event with a Meet conference. Invitees
 * are added as guests so they can join without knocking; Google sends them
 * nothing (we send our own emails).
 *
 * Uses the same Google OAuth client as "Sign in with Google" and the same
 * redirect URI (/api/auth/oauth/google/callback), told apart by `state`.
 */

const KEY = 'google-calendar';
const SCOPE = 'openid email https://www.googleapis.com/auth/calendar.events';
const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

// Swappable so tests don't call Google.
const http = { fetch: (...args) => fetch(...args) };

const envKey = (name) => (process.env[name] || '').trim() || undefined;
const clientId = () => envKey('GOOGLE_CLIENT_ID');
const clientSecret = () => envKey('GOOGLE_CLIENT_SECRET');
const configured = () => Boolean(clientId() && clientSecret());

function appBaseUrl() {
  return (process.env.PUBLIC_APP_URL || process.env.CLIENT_URL || 'http://localhost:3000').split(',')[0].trim().replace(/\/$/, '');
}
const redirectUri = () => `${appBaseUrl()}/api/auth/oauth/google/callback`;

// ---- refresh token at rest: AES-256-GCM with a key derived from JWT_SECRET ----
const cipherKey = () => crypto.createHash('sha256').update(`${process.env.JWT_SECRET}:google-calendar`).digest();
function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
}
function open(sealed) {
  const [iv, tag, body] = String(sealed || '').split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', cipherKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

/** Google's consent page for connecting Calendar (admin only; state ties it back to them). */
function connectUrl(adminId) {
  const state = jwt.sign({ p: 'google', purpose: 'calendar', uid: adminId }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId(),
    redirect_uri: redirectUri(),
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent', // always return a refresh token
    include_granted_scopes: 'true',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/** OAuth callback for purpose=calendar: store the refresh token. Returns the connected email. */
async function finishConnect({ code, connectedBy }) {
  const res = await http.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code), redirect_uri: redirectUri(), client_id: clientId(), client_secret: clientSecret() }),
  });
  const json = await res.json();
  if (!json.refresh_token) throw new Error(json.error_description || json.error || 'Google did not return a refresh token');
  if (!String(json.scope || '').includes('calendar')) throw new Error('Calendar access was not granted');
  let email;
  try {
    const u = await http.fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${json.access_token}` } });
    email = (await u.json()).email;
  } catch {
    /* email is just for display */
  }
  await Integration.findOneAndUpdate(
    { key: KEY },
    { key: KEY, email, secret: seal(json.refresh_token), connectedBy, connectedAt: new Date(), lastError: null },
    { upsert: true }
  );
  cached = null;
  return email;
}

let cached = null; // { token, until }
async function accessToken() {
  if (cached && cached.until > Date.now() + 60000) return cached.token;
  const row = await Integration.findOne({ key: KEY });
  if (!row || !row.secret || !configured()) return null;
  const res = await http.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: open(row.secret), client_id: clientId(), client_secret: clientSecret() }),
  });
  const json = await res.json();
  if (!json.access_token) {
    // invalid_grant = access was revoked/expired: show "Reconnect" in the admin.
    await Integration.updateOne({ key: KEY }, { lastError: json.error === 'invalid_grant' ? 'Google access expired — reconnect.' : json.error || 'Token refresh failed' });
    return null;
  }
  if (row.lastError) await Integration.updateOne({ key: KEY }, { lastError: null });
  cached = { token: json.access_token, until: Date.now() + (json.expires_in || 3600) * 1000 };
  return cached.token;
}

async function status() {
  const row = await Integration.findOne({ key: KEY });
  return { configured: configured(), connected: Boolean(row && row.secret), email: row && row.email, error: (row && row.lastError) || null };
}

async function disconnect() {
  const row = await Integration.findOne({ key: KEY });
  if (row && row.secret) {
    try {
      await http.fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(open(row.secret))}`, { method: 'POST' });
    } catch {
      /* best effort */
    }
  }
  await Integration.deleteOne({ key: KEY });
  cached = null;
}

const eventBody = ({ title, start, end, description, attendees }) => ({
  summary: title,
  description: description || '',
  start: { dateTime: start.toISOString() },
  end: { dateTime: end.toISOString() },
  attendees: [...new Set((attendees || []).filter(Boolean))].map((email) => ({ email })),
  guestsCanSeeOtherGuests: false,
  reminders: { useDefault: true },
});

/**
 * Create a calendar event with a Google Meet link.
 * Returns { link, eventId } or null when not connected / it failed.
 */
async function createMeet({ title, start, end, description, attendees }) {
  const token = await accessToken();
  if (!token || !start || !end) return null;
  try {
    const body = { ...eventBody({ title, start, end, description, attendees }), conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } };
    const res = await http.fetch(`${API}?conferenceDataVersion=1&sendUpdates=none`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let event = await res.json();
    if (!res.ok) throw new Error((event.error && event.error.message) || `Calendar ${res.status}`);
    // The Meet link is occasionally still being made — ask again briefly.
    for (let i = 0; i < 3 && !event.hangoutLink; i++) {
      await new Promise((r) => setTimeout(r, 800));
      const again = await http.fetch(`${API}/${encodeURIComponent(event.id)}`, { headers: { Authorization: `Bearer ${token}` } });
      event = await again.json();
    }
    return event.hangoutLink ? { link: event.hangoutLink, eventId: event.id } : null;
  } catch (error) {
    console.error('Google Meet link failed:', error.message);
    return null;
  }
}

/** Move an event (best effort). */
async function moveEvent(eventId, { start, end, title, attendees }) {
  const token = eventId && (await accessToken());
  if (!token || !start || !end) return false;
  try {
    const patch = { start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() } };
    if (title) patch.summary = title;
    if (attendees) patch.attendees = [...new Set(attendees.filter(Boolean))].map((email) => ({ email }));
    const res = await http.fetch(`${API}/${encodeURIComponent(eventId)}?sendUpdates=none`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return res.ok;
  } catch (error) {
    console.error('Google event move failed:', error.message);
    return false;
  }
}

/** Remove an event (best effort). */
async function deleteEvent(eventId) {
  const token = eventId && (await accessToken());
  if (!token) return false;
  try {
    const res = await http.fetch(`${API}/${encodeURIComponent(eventId)}?sendUpdates=none`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    return res.ok || res.status === 404 || res.status === 410;
  } catch (error) {
    console.error('Google event delete failed:', error.message);
    return false;
  }
}

module.exports = { http, configured, connectUrl, finishConnect, status, disconnect, createMeet, moveEvent, deleteEvent, _reset: () => (cached = null) };
