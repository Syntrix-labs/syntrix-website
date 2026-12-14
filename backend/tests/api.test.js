/**
 * End-to-end API tests against an in-memory MongoDB.
 * Run with: npm test  (from the backend folder)
 *
 * Covers auth, admin gating, projects, tasks, meetings, payments,
 * consultations, team, advertisements, notifications, uploads, and the
 * admin summary/clients endpoints.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

// Configure env BEFORE requiring the app (dotenv won't override existing vars).
process.env.JWT_SECRET = "test-secret-key";
process.env.ADMIN_EMAILS = "admin@syntrix.test";
process.env.NODE_ENV = "test";
// Neutralize email so tests never send real mail. dotenv won't override these
// already-set (empty) vars, so the mailer treats no provider as configured.
process.env.RESEND_API_KEY = "";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";

let mongod;
let app;
let request;

// shared state across the ordered tests
const client = { email: "client@syntrix.test", password: "password123", token: "", id: "" };
const admin = { email: "admin@syntrix.test", password: "password123", token: "" };
let projectId = "";
let meetingId = "";
let paymentId = "";
let teamId = "";
let teamToken = "";

test.before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  request = require("supertest");
  app = require("../server").app;
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

// ---------- health ----------
test("GET /api/health returns ok", async () => {
  const res = await request(app).get("/api/health");
  assert.equal(res.status, 200);
  assert.match(res.body.message, /API is running/);
});

// ---------- signup ----------
test("signup rejects short password", async () => {
  const res = await request(app).post("/api/auth/signup").send({ name: "X", email: "bad@e.com", password: "123" });
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
});

test("signup creates a client account", async () => {
  const res = await request(app).post("/api/auth/signup").send({ name: "Test Client", email: client.email, password: client.password });
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.ok(res.body.token);
  assert.equal(res.body.isAdmin, false);
});

test("signup rejects a duplicate email", async () => {
  const res = await request(app).post("/api/auth/signup").send({ name: "Dup", email: client.email, password: client.password });
  assert.equal(res.status, 400);
});

test("signup creates an admin account (email in ADMIN_EMAILS)", async () => {
  const res = await request(app).post("/api/auth/signup").send({ name: "Admin", email: admin.email, password: admin.password });
  assert.equal(res.status, 201);
  assert.equal(res.body.isAdmin, true);
});

// ---------- login ----------
test("login rejects wrong password", async () => {
  const res = await request(app).post("/api/auth/login").send({ email: client.email, password: "wrongpass" });
  assert.equal(res.status, 400);
});

test("login succeeds for client and admin", async () => {
  const c = await request(app).post("/api/auth/login").send({ email: client.email, password: client.password });
  assert.equal(c.status, 200);
  assert.ok(c.body.token);
  client.token = c.body.token;

  const a = await request(app).post("/api/auth/login").send({ email: admin.email, password: admin.password });
  assert.equal(a.status, 200);
  assert.equal(a.body.isAdmin, true);
  admin.token = a.body.token;
});

// ---------- me / auth guard ----------
test("GET /api/auth/me requires a token", async () => {
  const res = await request(app).get("/api/auth/me");
  assert.equal(res.status, 401);
});

test("GET /api/auth/me returns the logged-in user", async () => {
  const res = await request(app).get("/api/auth/me").set("x-auth-token", client.token);
  assert.equal(res.status, 200);
  assert.equal(res.body.email, client.email);
  assert.equal(res.body.isAdmin, false);
  client.id = res.body._id;
});

// ---------- admin gating ----------
test("admin summary is forbidden for clients, allowed for admins", async () => {
  const forbidden = await request(app).get("/api/admin/summary").set("x-auth-token", client.token);
  assert.equal(forbidden.status, 403);

  const ok = await request(app).get("/api/admin/summary").set("x-auth-token", admin.token);
  assert.equal(ok.status, 200);
  assert.equal(typeof ok.body.totalClients, "number");
});

test("GET /api/admin/clients lists clients for admin", async () => {
  const res = await request(app).get("/api/admin/clients").set("x-auth-token", admin.token);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body));
  assert.ok(res.body.some((u) => u.email === client.email));
});

test("admin can edit a client's details", async () => {
  const res = await request(app).put(`/api/admin/clients/${client.id}`).set("x-auth-token", admin.token).send({ phone: "9990001234" });
  assert.equal(res.status, 200);
  assert.equal(res.body.client.phone, "9990001234");
});

test("admin can delete a client and cascade their data", async () => {
  const su = await request(app).post("/api/auth/signup").send({ name: "Temp", email: "temp-del@syntrix.test", password: "password123" });
  const me = await request(app).get("/api/auth/me").set("x-auth-token", su.body.token);
  const del = await request(app).delete(`/api/admin/clients/${me.body._id}`).set("x-auth-token", admin.token);
  assert.equal(del.status, 200);
  assert.equal(del.body.success, true);
  const list = await request(app).get("/api/admin/clients").set("x-auth-token", admin.token);
  assert.ok(!list.body.some((u) => u.email === "temp-del@syntrix.test"));
});

test("non-admin cannot delete a client", async () => {
  const res = await request(app).delete(`/api/admin/clients/${client.id}`).set("x-auth-token", client.token);
  assert.equal(res.status, 403);
});

// ---------- projects ----------
test("client cannot create a project (admin only)", async () => {
  const res = await request(app).post("/api/projects").set("x-auth-token", client.token).send({ title: "Nope" });
  assert.equal(res.status, 403);
});

test("admin assigns a project to a client by email", async () => {
  const res = await request(app).post("/api/projects").set("x-auth-token", admin.token)
    .send({ title: "Client Website", clientEmail: client.email, description: "Build it" });
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  projectId = res.body.project._id;
});

test("client sees their assigned project", async () => {
  const res = await request(app).get("/api/projects").set("x-auth-token", client.token);
  assert.equal(res.status, 200);
  assert.ok(res.body.some((p) => p._id === projectId));
});

test("project update changes status and creates a notification", async () => {
  const res = await request(app).put(`/api/projects/${projectId}`).set("x-auth-token", admin.token).send({ status: "In Progress" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "In Progress");

  const notes = await request(app).get("/api/notifications").set("x-auth-token", client.token);
  assert.equal(notes.status, 200);
  assert.ok(notes.body.some((n) => /In Progress/.test(n.message)));
});

test("admin can delete a project", async () => {
  const created = await request(app).post("/api/projects").set("x-auth-token", admin.token)
    .send({ title: "Temp", clientEmail: client.email, description: "temp" });
  const delRes = await request(app).delete(`/api/projects/${created.body.project._id}`).set("x-auth-token", admin.token);
  assert.equal(delRes.status, 200);
});

// ---------- tasks ----------
test("client can add and list tasks on their project", async () => {
  const add = await request(app).post(`/api/tasks/${projectId}`).set("x-auth-token", client.token).send({ title: "Wireframes" });
  assert.equal(add.status, 201);
  const list = await request(app).get(`/api/tasks/${projectId}`).set("x-auth-token", client.token);
  assert.equal(list.status, 200);
  assert.ok(list.body.some((t) => t.title === "Wireframes"));
});

// ---------- meetings ----------
test("client books a meeting; admin confirms it", async () => {
  const book = await request(app).post("/api/meetings/book").set("x-auth-token", client.token)
    .send({ date: "2031-07-01", time: "15:00", notes: "Kickoff" });
  assert.equal(book.status, 201);
  meetingId = book.body.meeting._id;

  const mine = await request(app).get("/api/meetings").set("x-auth-token", client.token);
  assert.ok(mine.body.some((m) => m._id === meetingId));

  const confirm = await request(app).put(`/api/meetings/${meetingId}`).set("x-auth-token", admin.token).send({ status: "Confirmed" });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.body.meeting.status, "Confirmed");
  assert.ok(confirm.body.meeting.confirmedAt);
  assert.equal(confirm.body.meeting.startsAt, "2031-07-01T09:30:00.000Z"); // 15:00 IST
});

// ---------- payments ----------
test("admin creates a payment; client sees it; admin marks paid", async () => {
  const create = await request(app).post("/api/payments").set("x-auth-token", admin.token)
    .send({ title: "Milestone 1", amount: 5000, clientEmail: client.email, dueDate: "2026-07-15" });
  assert.equal(create.status, 201);
  paymentId = create.body.payment._id;
  assert.equal(create.body.payment.currency, "INR");

  const mine = await request(app).get("/api/payments").set("x-auth-token", client.token);
  assert.ok(mine.body.some((p) => p._id === paymentId));

  const paid = await request(app).put(`/api/payments/${paymentId}`).set("x-auth-token", admin.token).send({ status: "Paid" });
  assert.equal(paid.body.payment.status, "Paid");
});

// ---------- consultations ----------
test("admin sends a consultation message; client reads it", async () => {
  const send = await request(app).post("/api/consultations").set("x-auth-token", admin.token)
    .send({ client: client.id, senderRole: "Admin", message: "Welcome aboard" });
  assert.equal(send.status, 201);

  const mine = await request(app).get("/api/consultations").set("x-auth-token", client.token);
  assert.ok(mine.body.some((m) => m.message === "Welcome aboard"));

  const all = await request(app).get("/api/consultations/admin/all").set("x-auth-token", admin.token);
  assert.equal(all.status, 200);
});

test("client can post a consultation reply to their own thread", async () => {
  const send = await request(app).post("/api/consultations").set("x-auth-token", client.token)
    .send({ message: "Thanks! A question about the timeline." });
  assert.equal(send.status, 201);
  assert.equal(send.body.message.senderRole, "Client");

  const mine = await request(app).get("/api/consultations").set("x-auth-token", client.token);
  assert.ok(mine.body.some((m) => m.message.includes("timeline")));
});

test("consultation rejects an empty message", async () => {
  const res = await request(app).post("/api/consultations").set("x-auth-token", client.token).send({ message: "   " });
  assert.equal(res.status, 400);
});

// ---------- team ----------
test("admin can create, list, update, and delete team members", async () => {
  const create = await request(app).post("/api/team").set("x-auth-token", admin.token).send({ name: "Soham", role: "Backend" });
  assert.equal(create.status, 201);
  teamId = create.body.member._id;

  const list = await request(app).get("/api/team").set("x-auth-token", admin.token);
  assert.ok(list.body.some((m) => m._id === teamId));

  const upd = await request(app).put(`/api/team/${teamId}`).set("x-auth-token", admin.token).send({ status: "Online" });
  assert.equal(upd.body.member.status, "Online");

  const del = await request(app).delete(`/api/team/${teamId}`).set("x-auth-token", admin.token);
  assert.equal(del.body.success, true);
});

// ---------- team meetings (internal) ----------
test("admin can create, list, and delete a team meeting", async () => {
  const create = await request(app).post("/api/team-meetings").set("x-auth-token", admin.token)
    .send({ title: "Sprint sync", date: "2031-10-05", time: "10:00", agenda: "planning" });
  assert.equal(create.status, 201);
  const id = create.body.meeting._id;

  const list = await request(app).get("/api/team-meetings").set("x-auth-token", admin.token);
  assert.ok(list.body.some((m) => m._id === id));

  const del = await request(app).delete(`/api/team-meetings/${id}`).set("x-auth-token", admin.token);
  assert.equal(del.body.success, true);
});

test("team meeting requires title, date, time", async () => {
  const res = await request(app).post("/api/team-meetings").set("x-auth-token", admin.token).send({ title: "x" });
  assert.equal(res.status, 400);
});

test("non-admin cannot list team meetings", async () => {
  const res = await request(app).get("/api/team-meetings").set("x-auth-token", client.token);
  assert.equal(res.status, 403);
});

// ---------- team member accounts (role: team) ----------
test("adding a team member with email provisions a team account (temp pw 123456)", async () => {
  const add = await request(app).post("/api/team").set("x-auth-token", admin.token)
    .send({ name: "Mate Dev", role: "Developer", email: "mate@syntrix.test" });
  assert.equal(add.status, 201);
  assert.equal(add.body.accountCreated, true);

  const login = await request(app).post("/api/auth/login").send({ email: "mate@syntrix.test", password: "123456" });
  assert.equal(login.status, 200);
  assert.equal(login.body.isTeam, true);
  assert.equal(login.body.isAdmin, false);
  teamToken = login.body.token;
});

test("team member only sees client meetings they are assigned to", async () => {
  // Admin schedules a client meeting and invites the team member to join.
  const assigned = await request(app).post("/api/meetings").set("x-auth-token", admin.token)
    .send({ client: client.id, title: "Kickoff", date: "2031-07-01", time: "15:00", assignees: ["MATE@syntrix.test"] });
  assert.equal(assigned.status, 201);
  assert.deepEqual(assigned.body.meeting.assignees, ["mate@syntrix.test"]); // normalized

  // A second meeting the team member is NOT invited to.
  await request(app).post("/api/meetings").set("x-auth-token", admin.token)
    .send({ client: client.id, title: "Private", date: "2031-07-02", time: "16:00" });

  const mine = await request(app).get("/api/meetings/assigned").set("x-auth-token", teamToken);
  assert.equal(mine.status, 200);
  const titles = mine.body.map((m) => m.title);
  assert.ok(titles.includes("Kickoff"));
  assert.ok(!titles.includes("Private"));

  // Admin sees all meetings on the same endpoint.
  const adminView = await request(app).get("/api/meetings/assigned").set("x-auth-token", admin.token);
  assert.ok(adminView.body.length >= 2);
});

test("clients list excludes admins and team members", async () => {
  const res = await request(app).get("/api/admin/clients").set("x-auth-token", admin.token);
  assert.equal(res.status, 200);
  const emails = res.body.map((u) => u.email);
  assert.ok(emails.includes(client.email)); // real client stays
  assert.ok(!emails.includes("admin@syntrix.test")); // admin excluded
  assert.ok(!emails.includes("mate@syntrix.test")); // team member excluded
});

test("dashboard client count matches the clients list (no admins or team)", async () => {
  const list = await request(app).get("/api/admin/clients").set("x-auth-token", admin.token);
  const summary = await request(app).get("/api/admin/summary").set("x-auth-token", admin.token);
  assert.equal(summary.body.totalClients, list.body.length);
});

test("team member can use staff endpoints", async () => {
  assert.equal((await request(app).get("/api/consultations/admin/all").set("x-auth-token", teamToken)).status, 200);
  assert.equal((await request(app).get("/api/meetings/admin/all").set("x-auth-token", teamToken)).status, 200);
  assert.equal((await request(app).get("/api/team-meetings").set("x-auth-token", teamToken)).status, 200);
  assert.equal((await request(app).get("/api/admin/clients").set("x-auth-token", teamToken)).status, 200);
});

test("team member is blocked from admin-only endpoints", async () => {
  assert.equal((await request(app).get("/api/admin/summary").set("x-auth-token", teamToken)).status, 403);
  assert.equal((await request(app).post("/api/projects").set("x-auth-token", teamToken).send({ title: "x" })).status, 403);
  assert.equal((await request(app).post("/api/payments").set("x-auth-token", teamToken).send({ title: "x", amount: 1 })).status, 403);
  assert.equal((await request(app).post("/api/team").set("x-auth-token", teamToken).send({ name: "x", role: "y" })).status, 403);
  assert.equal((await request(app).post("/api/advertisements").set("x-auth-token", teamToken).send({ title: "x", imageUrl: "x", projectUrl: "x" })).status, 403);
});

// ---------- advertisements ----------
test("admin publishes an ad; it appears on the public endpoint", async () => {
  const create = await request(app).post("/api/advertisements").set("x-auth-token", admin.token)
    .send({ title: "Demo Site", imageUrl: "http://x/i.png", projectUrl: "http://x" });
  assert.equal(create.status, 201);

  const pub = await request(app).get("/api/advertisements"); // no token — public
  assert.equal(pub.status, 200);
  assert.ok(pub.body.some((a) => a.title === "Demo Site"));
});

// ---------- uploads ----------
test("client uploads a document", async () => {
  const res = await request(app).post("/api/uploads")
    .set("x-auth-token", client.token)
    .attach("clientFile", Buffer.from("hello world"), "note.txt");
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.document.storage, "local");

  const mine = await request(app).get("/api/uploads").set("x-auth-token", client.token);
  assert.ok(mine.body.some((d) => d.originalName === "note.txt"));
});

// ---------- contracts ----------
let contractId = "";

test("non-admin cannot list contracts", async () => {
  const res = await request(app).get("/api/contracts").set("x-auth-token", client.token);
  assert.equal(res.status, 403);
});

test("contract generation rejects an unknown type", async () => {
  const res = await request(app).post("/api/contracts/generate").set("x-auth-token", admin.token)
    .send({ type: "nonsense", name: "X" });
  assert.equal(res.status, 400);
});

test("admin generates a client contract (PDF stored, no email configured)", async () => {
  const res = await request(app).post("/api/contracts/generate").set("x-auth-token", admin.token)
    .send({ type: "client", name: "Acme Pvt Ltd", email: "ops@acme.test", scope: "a marketing website", fee: 150000, timeline: "6 weeks" });
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.contract.type, "client");
  assert.equal(res.body.contract.status, "Draft"); // no RESEND/SMTP in tests
  assert.equal(res.body.emailed, false);
  assert.ok(res.body.contract.fileName.endsWith(".pdf"));
});

test("admin generates a member contract linked to an existing user by email", async () => {
  const res = await request(app).post("/api/contracts/generate").set("x-auth-token", admin.token)
    .send({ type: "member-contractor", email: client.email, role: "Frontend Developer", fee: 40000, sendEmail: false });
  assert.equal(res.status, 201);
  assert.equal(res.body.contract.type, "member-contractor");
  assert.equal(res.body.contract.partyName, "Test Client"); // resolved from the user
  contractId = res.body.contract._id;
});

test("admin generates a member contract with a per-deal share", async () => {
  const res = await request(app).post("/api/contracts/generate").set("x-auth-token", admin.token)
    .send({ type: "member-employee", name: "Share Hire", role: "Engineer", compType: "both", fee: 50000, share: "20% of each deal's value", sendEmail: false });
  assert.equal(res.status, 201);
  assert.equal(res.body.contract.details.compType, "both");
  assert.equal(res.body.contract.details.share, "20% of each deal's value");
});

test("admin lists contracts", async () => {
  const res = await request(app).get("/api/contracts").set("x-auth-token", admin.token);
  assert.equal(res.status, 200);
  assert.ok(res.body.length >= 2);
});

test("the linked user sees their own contract via /mine", async () => {
  const res = await request(app).get("/api/contracts/mine").set("x-auth-token", client.token);
  assert.equal(res.status, 200);
  assert.ok(res.body.some((c) => c._id === contractId));
});

test("admin can download the generated PDF", async () => {
  const res = await request(app).get(`/api/contracts/${contractId}/download`).set("x-auth-token", admin.token);
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /application\/pdf/);
});

test("admin can mark a contract signed, then delete it", async () => {
  const signed = await request(app).put(`/api/contracts/${contractId}/status`).set("x-auth-token", admin.token).send({ status: "Signed" });
  assert.equal(signed.status, 200);
  assert.equal(signed.body.contract.status, "Signed");

  const del = await request(app).delete(`/api/contracts/${contractId}`).set("x-auth-token", admin.token);
  assert.equal(del.status, 200);
  assert.equal(del.body.success, true);
});

// ---------- social sign-in ----------
test("OAuth: google stays off without keys, and padded keys are trimmed", async () => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  let res = await request(app).get("/api/auth/oauth/providers");
  assert.deepEqual(res.body.enabled, []);
  res = await request(app).get("/api/auth/oauth/google");
  assert.equal(res.status, 302);
  assert.match(res.headers.location, /\/login\?error=google_unavailable$/);

  // A stray space pasted into the hosting dashboard must not break the client id.
  process.env.GOOGLE_CLIENT_ID = "  1234-abc.apps.googleusercontent.com \n";
  process.env.GOOGLE_CLIENT_SECRET = " secret ";
  process.env.PUBLIC_APP_URL = "https://syntrixlabs.in";
  res = await request(app).get("/api/auth/oauth/providers");
  assert.deepEqual(res.body.enabled, ["google"]);
  res = await request(app).get("/api/auth/oauth/google");
  assert.equal(res.status, 302);
  const url = new URL(res.headers.location);
  assert.equal(url.host, "accounts.google.com");
  assert.equal(url.searchParams.get("client_id"), "1234-abc.apps.googleusercontent.com");
  assert.equal(url.searchParams.get("redirect_uri"), "https://syntrixlabs.in/api/auth/oauth/google/callback");
  assert.ok(url.searchParams.get("state"));

  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.PUBLIC_APP_URL;
});

// ---------- consultation file sharing ----------
const binary = (res, cb) => { const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); };
let chatFileId = "";

test("client sends a file in consultation; it lasts 30 days", async () => {
  const png = Buffer.from("89504e470d0a1a0a-fake-logo", "utf8");
  const res = await request(app).post("/api/consultations/attachment").set("x-auth-token", client.token)
    .field("message", "Here is our old logo")
    .attach("file", png, { filename: "old-logo.png", contentType: "image/png" });
  assert.equal(res.status, 201);
  const m = res.body.message;
  assert.equal(m.senderRole, "Client");
  assert.equal(m.message, "Here is our old logo");
  assert.equal(m.attachment.name, "old-logo.png");
  assert.equal(m.attachment.size, png.length);
  const days = (new Date(m.attachment.expiresAt) - Date.now()) / 86400000;
  assert.ok(days > 29.9 && days <= 30, `expires in ${days} days`);
  chatFileId = m.attachment.fileId;

  const thread = await request(app).get("/api/consultations").set("x-auth-token", client.token);
  assert.ok(thread.body.some((x) => x.attachment && x.attachment.fileId === chatFileId));
});

test("chat file: owner and staff can download, other clients cannot", async () => {
  const own = await request(app).get(`/api/consultations/files/${chatFileId}`).set("x-auth-token", client.token).buffer(true).parse(binary);
  assert.equal(own.status, 200);
  assert.equal(own.body.toString("utf8"), "89504e470d0a1a0a-fake-logo");
  assert.match(own.headers["content-disposition"], /^attachment; filename\*=UTF-8''old-logo\.png$/);
  assert.equal(own.headers["x-content-type-options"], "nosniff");

  const staff = await request(app).get(`/api/consultations/files/${chatFileId}`).set("x-auth-token", admin.token).buffer(true).parse(binary);
  assert.equal(staff.status, 200);

  const other = await request(app).post("/api/auth/signup").send({ name: "Other Client", email: "other-client@syntrix.test", password: "password123" });
  const denied = await request(app).get(`/api/consultations/files/${chatFileId}`).set("x-auth-token", other.body.token);
  assert.equal(denied.status, 403);

  const anon = await request(app).get(`/api/consultations/files/${chatFileId}`);
  assert.equal(anon.status, 401);
});

test("staff sends a design file into a chosen client's thread", async () => {
  const res = await request(app).post("/api/consultations/attachment").set("x-auth-token", admin.token)
    .field("client", client.id).field("message", "New logo concept v1")
    .attach("file", Buffer.from("<svg/>"), { filename: "logo-v1.svg", contentType: "image/svg+xml" });
  assert.equal(res.status, 201);
  assert.equal(res.body.message.senderRole, "Admin");
  assert.equal(res.body.message.senderName, "Admin");
  assert.equal(String(res.body.message.client), client.id);

  const noClient = await request(app).post("/api/consultations/attachment").set("x-auth-token", admin.token)
    .attach("file", Buffer.from("x"), "a.png");
  assert.equal(noClient.status, 400);
});

test("chat file: blocks programs, empty uploads and files over 10 MB", async () => {
  const exe = await request(app).post("/api/consultations/attachment").set("x-auth-token", client.token)
    .attach("file", Buffer.from("MZ"), "setup.exe");
  assert.equal(exe.status, 400);

  const none = await request(app).post("/api/consultations/attachment").set("x-auth-token", client.token).field("message", "hi");
  assert.equal(none.status, 400);

  const big = await request(app).post("/api/consultations/attachment").set("x-auth-token", client.token)
    .attach("file", Buffer.alloc(10 * 1024 * 1024 + 1), "huge.zip");
  assert.equal(big.status, 413);
});

test("chat file: after 30 days it can't be downloaded but the message stays", async () => {
  const ChatFile = require("../models/ChatFile");
  await ChatFile.updateOne({ _id: chatFileId }, { expiresAt: new Date(Date.now() - 1000) });

  const res = await request(app).get(`/api/consultations/files/${chatFileId}`).set("x-auth-token", client.token);
  assert.equal(res.status, 410);
  assert.equal(res.body.expired, true);

  // Simulate MongoDB's TTL monitor having removed the bytes entirely.
  await ChatFile.deleteOne({ _id: chatFileId });
  const gone = await request(app).get(`/api/consultations/files/${chatFileId}`).set("x-auth-token", client.token);
  assert.equal(gone.status, 410);

  const thread = await request(app).get("/api/consultations").set("x-auth-token", client.token);
  const msg = thread.body.find((x) => x.attachment && x.attachment.fileId === chatFileId);
  assert.ok(msg, "message with the expired file is still in the thread");
  assert.equal(msg.attachment.name, "old-logo.png");

  // The TTL index exists so MongoDB deletes expired files on its own.
  const indexes = await ChatFile.collection.indexes();
  assert.ok(indexes.some((i) => i.key.expiresAt === 1 && i.expireAfterSeconds === 0), JSON.stringify(indexes));
});

// ---------- chat notifications ----------
const webpush = require("web-push");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const resetThread = async () => {
  await request(app).post("/api/consultations/read").set("x-auth-token", client.token);
  await request(app).post("/api/consultations/read").set("x-auth-token", admin.token).send({ client: client.id });
};

test("unread badges: both sides see unread counts and can mark read", async () => {
  await resetThread();
  await request(app).post("/api/consultations").set("x-auth-token", admin.token).send({ client: client.id, message: "Logo v2 is ready" });
  let u = await request(app).get("/api/consultations/unread").set("x-auth-token", client.token);
  assert.equal(u.body.total, 1);
  let s = await request(app).get("/api/consultations/unread").set("x-auth-token", admin.token);
  assert.equal(s.body.byClient[client.id] || 0, 0, "staff's own message isn't unread for staff");

  await request(app).post("/api/consultations").set("x-auth-token", client.token).send({ message: "Love it!" });
  s = await request(app).get("/api/consultations/unread").set("x-auth-token", admin.token);
  assert.equal(s.body.byClient[client.id], 1);
  assert.ok(s.body.total >= 1);

  assert.equal((await request(app).post("/api/consultations/read").set("x-auth-token", client.token)).body.marked, 1);
  u = await request(app).get("/api/consultations/unread").set("x-auth-token", client.token);
  assert.equal(u.body.total, 0);

  assert.equal((await request(app).post("/api/consultations/read").set("x-auth-token", admin.token).send({ client: client.id })).body.marked, 1);
  s = await request(app).get("/api/consultations/unread").set("x-auth-token", admin.token);
  assert.equal(s.body.byClient[client.id] || 0, 0);

  assert.equal((await request(app).post("/api/consultations/read").set("x-auth-token", admin.token).send({})).status, 400);
});

test("push: key, subscribe, and new messages push to the other side only", async () => {
  const PushSubscription = require("../models/PushSubscription");
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  assert.deepEqual((await request(app).get("/api/notifications/push/key")).body, { enabled: false });

  const vapid = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
  process.env.VAPID_SUBJECT = "https://syntrixlabs.in";
  const key = await request(app).get("/api/notifications/push/key");
  assert.equal(key.body.enabled, true);
  assert.equal(key.body.publicKey, vapid.publicKey);

  const bad = await request(app).post("/api/notifications/push/subscribe").set("x-auth-token", client.token).send({ subscription: { endpoint: "http://insecure" } });
  assert.equal(bad.status, 400);
  const clientSub = { endpoint: "https://push.example.com/client-phone", keys: { p256dh: "p1", auth: "a1" } };
  const adminSub = { endpoint: "https://push.example.com/admin-laptop", keys: { p256dh: "p2", auth: "a2" } };
  assert.equal((await request(app).post("/api/notifications/push/subscribe").set("x-auth-token", client.token).send({ subscription: clientSub })).status, 201);
  assert.equal((await request(app).post("/api/notifications/push/subscribe").set("x-auth-token", admin.token).send({ subscription: adminSub })).status, 201);

  const calls = [];
  const original = webpush.sendNotification;
  const waitFor = async (n) => { for (let i = 0; i < 60 && calls.length < n; i++) await sleep(20); await sleep(60); };
  try {
    webpush.sendNotification = async (target, payload) => { calls.push({ endpoint: target.endpoint, payload: JSON.parse(payload) }); };

    await request(app).post("/api/consultations").set("x-auth-token", admin.token).send({ client: client.id, message: "Can we hop on a call?" });
    await waitFor(1);
    assert.equal(calls.length, 1, JSON.stringify(calls));
    assert.equal(calls[0].endpoint, clientSub.endpoint);
    assert.equal(calls[0].payload.url, "/dashboard/consultation");
    assert.equal(calls[0].payload.title, "Admin · Syntrix");
    assert.match(calls[0].payload.body, /hop on a call/);

    calls.length = 0;
    await request(app).post("/api/consultations").set("x-auth-token", client.token).send({ message: "Sure, 5pm?" });
    await waitFor(1);
    assert.equal(calls.length, 1, "only staff devices, not the client's own");
    assert.equal(calls[0].endpoint, adminSub.endpoint);
    assert.equal(calls[0].payload.url, `/admin/consultation?client=${client.id}`);
    assert.match(calls[0].payload.title, /^New message from /);

    // A device that was uninstalled/unsubscribed (410) gets removed.
    webpush.sendNotification = async () => { const e = new Error("gone"); e.statusCode = 410; throw e; };
    await request(app).post("/api/consultations").set("x-auth-token", admin.token).send({ client: client.id, message: "ping" });
    for (let i = 0; i < 60 && (await PushSubscription.exists({ endpoint: clientSub.endpoint })); i++) await sleep(20);
    assert.equal(await PushSubscription.exists({ endpoint: clientSub.endpoint }), null);
  } finally {
    webpush.sendNotification = original;
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
  }

  assert.equal((await request(app).post("/api/notifications/push/unsubscribe").set("x-auth-token", admin.token).send({ endpoint: adminSub.endpoint })).status, 200);
  assert.equal(await PushSubscription.exists({ endpoint: adminSub.endpoint }), null);
});

test("email reminders: only after 10 min unread, one per streak, reset after reading, daily cap", async () => {
  const Consultation = require("../models/Consultation");
  const { runEmailSweep } = require("../utils/chatNotifier");
  await resetThread();
  await Consultation.updateMany({}, { $set: { emailedAt: new Date() } }); // earlier tests' messages are out of scope

  const sent = [];
  const send = async (mail) => { sent.push(mail); return true; };
  const age = (id, min) => Consultation.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { createdAt: new Date(Date.now() - min * 60000) } });
  const staffSays = async (text) => (await request(app).post("/api/consultations").set("x-auth-token", admin.token).send({ client: client.id, message: text })).body.message;
  const clientSays = async (text) => (await request(app).post("/api/consultations").set("x-auth-token", client.token).send({ message: text })).body.message;

  const m1 = await staffSays("Please review the <b>logo</b>");
  await runEmailSweep({ send });
  assert.equal(sent.length, 0, "fresh message: no email yet");

  await age(m1._id, 11);
  await runEmailSweep({ send });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, client.email);
  assert.equal(sent[0].subject, "New message from Admin");
  assert.match(sent[0].html, /&lt;b&gt;logo&lt;\/b&gt;/, "message text is HTML-escaped");
  assert.match(sent[0].text, /\/dashboard\/consultation/);

  const m2 = await staffSays("One more thing");
  await age(m2._id, 11);
  await runEmailSweep({ send });
  assert.equal(sent.length, 1, "same unread streak: no second email");

  await request(app).post("/api/consultations/read").set("x-auth-token", client.token);
  const m3 = await staffSays("New version uploaded");
  await age(m3._id, 11);
  await runEmailSweep({ send });
  assert.equal(sent.length, 2, "client read it, so a new streak emails again");

  const c1 = await clientSays("Thanks, looks great");
  await age(c1._id, 11);
  await runEmailSweep({ send });
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].to, ["admin@syntrix.test"], "client messages remind the admins");
  assert.match(sent[2].text, new RegExp(`/admin/consultation\\?client=${client.id}`));

  process.env.CHAT_EMAIL_DAILY_CAP = "0";
  try {
    await request(app).post("/api/consultations/read").set("x-auth-token", admin.token).send({ client: client.id });
    const c2 = await clientSays("Another question");
    await age(c2._id, 11);
    await runEmailSweep({ send });
    assert.equal(sent.length, 3, "daily cap stops further emails");
  } finally {
    delete process.env.CHAT_EMAIL_DAILY_CAP;
  }
});

test("messages from before notifications launched count as already read", async () => {
  const Consultation = require("../models/Consultation");
  const { backfillReadState } = require("../utils/chatNotifier");
  const created = new Date("2026-01-01T10:00:00Z");
  const { insertedId } = await Consultation.collection.insertOne({ client: new mongoose.Types.ObjectId(client.id), senderRole: "Admin", message: "old", createdAt: created, updatedAt: created });
  await backfillReadState();
  const doc = await Consultation.collection.findOne({ _id: insertedId });
  assert.equal(doc.readAt.toISOString(), created.toISOString());
  assert.equal(doc.emailedAt.toISOString(), created.toISOString());
  await Consultation.collection.deleteOne({ _id: insertedId });
});

// ---------- project assignment, deadline countdown & hand-over ----------
const work = { designer: null, dev: null, designerToken: "", devToken: "", projectId: "", sent: [] };
const waitFor = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
};

test("admin assigns a project + deadline to a team member, who gets an email", async () => {
  const projectWork = require("../utils/projectWork");
  projectWork.mailer.send = async (mail) => {
    work.sent.push(mail);
    return true;
  };
  const addMember = async (name, role, email) => {
    const added = await request(app).post("/api/team").set("x-auth-token", admin.token).send({ name, role, email });
    const login = await request(app).post("/api/auth/login").send({ email, password: "123456" });
    return { member: added.body.member, token: login.body.token };
  };
  const designer = await addMember("Riya Sen", "Designer", "riya@syntrix.test");
  const dev = await addMember("Arun Roy", "Developer", "arun@syntrix.test");
  Object.assign(work, { designer: designer.member, designerToken: designer.token, dev: dev.member, devToken: dev.token });

  const due = new Date(Date.now() + 3 * 86400000).toISOString();
  const res = await request(app).post("/api/projects").set("x-auth-token", admin.token)
    .send({ title: "Brand refresh", clientEmail: client.email, dueDate: due, memberId: work.designer._id });
  assert.equal(res.status, 201);
  assert.equal(res.body.project.assignee.email, "riya@syntrix.test");
  assert.equal(res.body.project.assignee.role, "Designer");
  assert.equal(new Date(res.body.project.dueDate).toISOString(), due);
  work.projectId = res.body.project._id;

  await waitFor(() => work.sent.length === 1);
  assert.equal(work.sent.length, 1);
  assert.equal(work.sent[0].to, "riya@syntrix.test");
  assert.match(work.sent[0].subject, /Brand refresh/);
});

test("only the assignee sees the project in My projects; clients never see team emails", async () => {
  const mine = await request(app).get("/api/projects/assigned").set("x-auth-token", work.designerToken);
  assert.equal(mine.status, 200);
  assert.ok(mine.body.some((p) => p._id === work.projectId));
  const other = await request(app).get("/api/projects/assigned").set("x-auth-token", work.devToken);
  assert.ok(!other.body.some((p) => p._id === work.projectId));
  assert.equal((await request(app).get("/api/projects/assigned").set("x-auth-token", client.token)).status, 403);

  const clientView = await request(app).get("/api/projects").set("x-auth-token", client.token);
  const p = clientView.body.find((x) => x._id === work.projectId);
  assert.equal(p.assignee.name, "Riya Sen");
  assert.equal(p.assignee.email, undefined);
  assert.equal(p.assignmentHistory, undefined);
});

test("changing the deadline emails the assignee", async () => {
  work.sent.length = 0;
  const newDue = new Date(Date.now() + 5 * 86400000).toISOString();
  const res = await request(app).put(`/api/projects/${work.projectId}`).set("x-auth-token", admin.token).send({ dueDate: newDue });
  assert.equal(res.status, 200);
  assert.equal(new Date(res.body.dueDate).toISOString(), newDue);
  await waitFor(() => work.sent.length === 1);
  assert.match(work.sent[0].subject, /Deadline changed/);
  // the generic update can't touch the assignee
  await request(app).put(`/api/projects/${work.projectId}`).set("x-auth-token", admin.token).send({ assignee: { email: "x@y.z" } });
  const after = await request(app).get(`/api/projects/${work.projectId}`).set("x-auth-token", admin.token);
  assert.equal(after.body.assignee.email, "riya@syntrix.test");
});

test("only the assignee (or an admin) can finish the job", async () => {
  const notMine = await request(app).post(`/api/projects/${work.projectId}/handover`).set("x-auth-token", work.devToken);
  assert.equal(notMine.status, 403);
  const clientTry = await request(app).post(`/api/projects/${work.projectId}/handover`).set("x-auth-token", client.token);
  assert.equal(clientTry.status, 403);
});

test("finishing the job posts a hand-over card in the client's chat", async () => {
  const res = await request(app).post(`/api/projects/${work.projectId}/handover`).set("x-auth-token", work.designerToken)
    .send({ note: "Logo + colours are in the shared folder." });
  assert.equal(res.status, 200);
  assert.equal(res.body.project.status, "In Review");
  assert.equal(res.body.project.handover.status, "submitted");

  const thread = await request(app).get("/api/consultations").set("x-auth-token", client.token);
  const card = thread.body.find((m) => m.kind === "handover" && m.project === work.projectId);
  assert.ok(card, "client sees the hand-over card");
  assert.equal(card.handoverState, "pending");
  assert.equal(card.senderName, "Riya Sen");
  assert.match(card.message, /Brand refresh/);

  const again = await request(app).post(`/api/projects/${work.projectId}/handover`).set("x-auth-token", work.designerToken);
  assert.equal(again.status, 409);
});

test("disapproving the assignee reassigns, records why, and withdraws their hand-over", async () => {
  work.sent.length = 0;
  const res = await request(app).post(`/api/projects/${work.projectId}/disapprove`).set("x-auth-token", admin.token)
    .send({ reason: "Work was incomplete", memberId: work.dev._id });
  assert.equal(res.status, 200);
  assert.equal(res.body.project.assignee.email, "arun@syntrix.test");
  assert.equal(res.body.project.status, "In Progress");
  assert.equal(res.body.project.handover.status, "none");
  const last = res.body.project.assignmentHistory.at(-1);
  assert.equal(last.email, "riya@syntrix.test");
  assert.equal(last.outcome, "disapproved");
  assert.equal(last.reason, "Work was incomplete");
  await waitFor(() => work.sent.length === 1);
  assert.equal(work.sent[0].to, "arun@syntrix.test", "the new assignee is emailed");

  const thread = await request(app).get("/api/consultations").set("x-auth-token", client.token);
  const card = thread.body.find((m) => m.kind === "handover" && m.project === work.projectId);
  assert.equal(card.handoverState, "cancelled");
  const respond = await request(app).post(`/api/projects/${work.projectId}/handover/respond`).set("x-auth-token", client.token).send({ approve: true });
  assert.equal(respond.status, 409, "nothing to approve after the hand-over was withdrawn");

  const oldMine = await request(app).get("/api/projects/assigned").set("x-auth-token", work.designerToken);
  assert.ok(!oldMine.body.some((p) => p._id === work.projectId), "removed member no longer sees it");
  const teamView = await request(app).get("/api/projects/assigned").set("x-auth-token", work.devToken);
  assert.equal(teamView.body.find((p) => p._id === work.projectId).assignmentHistory, undefined, "team never sees disapprovals");
});

test("a disapproved member can't see the client's chat, so never learns who replaced them", async () => {
  assert.ok(!work.sent.some((m) => m.to === "riya@syntrix.test"), "no email to the removed member");

  // Riya (removed): the client and their conversation are gone for her.
  const list = await request(app).get("/api/admin/clients").set("x-auth-token", work.designerToken);
  assert.ok(!list.body.some((c) => c.email === client.email));
  const all = await request(app).get("/api/consultations/admin/all").set("x-auth-token", work.designerToken);
  assert.ok(!all.body.some((m) => String(m.client?._id || m.client) === client.id));
  assert.equal((await request(app).get(`/api/consultations/admin/${client.id}`).set("x-auth-token", work.designerToken)).status, 403);
  assert.equal((await request(app).post("/api/consultations").set("x-auth-token", work.designerToken).send({ client: client.id, message: "hi" })).status, 403);
  assert.equal((await request(app).post("/api/consultations/read").set("x-auth-token", work.designerToken).send({ client: client.id })).status, 403);
  const unread = await request(app).get("/api/consultations/unread").set("x-auth-token", work.designerToken);
  assert.equal(unread.body.byClient[client.id], undefined);

  // Arun (now assigned) can work with the client.
  const arunList = await request(app).get("/api/admin/clients").set("x-auth-token", work.devToken);
  assert.ok(arunList.body.some((c) => c.email === client.email));
  assert.equal((await request(app).get(`/api/consultations/admin/${client.id}`).set("x-auth-token", work.devToken)).status, 200);
});

test("client can ask for changes, then approve the work", async () => {
  await request(app).post(`/api/projects/${work.projectId}/handover`).set("x-auth-token", work.devToken).send({ note: "v1" });
  assert.equal((await request(app).post(`/api/projects/${work.projectId}/handover/respond`).set("x-auth-token", admin.token).send({ approve: true })).status, 403);

  work.sent.length = 0;
  const changes = await request(app).post(`/api/projects/${work.projectId}/handover/respond`).set("x-auth-token", client.token)
    .send({ approve: false, note: "Make the logo bigger" });
  assert.equal(changes.status, 200);
  assert.equal(changes.body.project.status, "In Progress");
  assert.equal(changes.body.project.handover.status, "changes");
  assert.match(changes.body.message.message, /Make the logo bigger/);
  await waitFor(() => work.sent.length === 1);
  assert.match(work.sent[0].subject, /Changes requested/);

  await request(app).post(`/api/projects/${work.projectId}/handover`).set("x-auth-token", work.devToken).send({ note: "v2" });
  const ok = await request(app).post(`/api/projects/${work.projectId}/handover/respond`).set("x-auth-token", client.token).send({ approve: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.project.status, "Completed");
  assert.equal(ok.body.project.handover.status, "approved");
  assert.ok(ok.body.project.completedAt);

  const thread = await request(app).get("/api/consultations").set("x-auth-token", client.token);
  const cards = thread.body.filter((m) => m.kind === "handover" && m.project === work.projectId).map((m) => m.handoverState);
  assert.deepEqual(cards, ["cancelled", "changes", "approved"]);
  assert.ok(thread.body.some((m) => m.senderRole === "Client" && /I'm satisfied/.test(m.message)));

  assert.equal((await request(app).post(`/api/projects/${work.projectId}/handover/respond`).set("x-auth-token", client.token).send({ approve: true })).status, 409);
  assert.equal((await request(app).post(`/api/projects/${work.projectId}/handover`).set("x-auth-token", work.devToken)).status, 409);
});

test("assignees get one reminder when under 24 hours are left", async () => {
  const { runDeadlineReminders } = require("../utils/projectWork");
  const soon = new Date(Date.now() + 2 * 3600000).toISOString();
  const later = new Date(Date.now() + 4 * 86400000).toISOString();
  const mk = (title, dueDate) => request(app).post("/api/projects").set("x-auth-token", admin.token)
    .send({ title, clientEmail: client.email, dueDate, memberId: work.dev._id });
  await mk("Landing page", soon);
  await mk("Admin panel", later);
  await new Promise((r) => setTimeout(r, 100));
  work.sent.length = 0;

  assert.equal(await runDeadlineReminders(), 1);
  assert.match(work.sent[0].subject, /24 hours left: Landing page/);
  assert.equal(await runDeadlineReminders(), 0, "only once per deadline");
});

// ---------- sessions ----------
test("logins last 30 days, and active users get a renewed token once a day", async () => {
  const jwt = require("jsonwebtoken");
  const login = await request(app).post("/api/auth/login").send({ email: client.email, password: client.password });
  const fresh = jwt.decode(login.body.token);
  assert.equal(fresh.exp - fresh.iat, 30 * 24 * 3600);

  const me = await request(app).get("/api/auth/me").set("x-auth-token", login.body.token);
  assert.equal(me.headers["x-refresh-token"], undefined, "a new token isn't renewed");

  const twoDaysAgo = Math.floor(Date.now() / 1000) - 2 * 86400;
  const old = jwt.sign({ user: { id: client.id }, iat: twoDaysAgo }, process.env.JWT_SECRET, { expiresIn: "30d" });
  const res = await request(app).get("/api/auth/me").set("x-auth-token", old);
  assert.equal(res.status, 200);
  const renewed = res.headers["x-refresh-token"];
  assert.ok(renewed, "a day-old token comes back renewed");
  assert.equal(jwt.decode(renewed).user.id, client.id);
  assert.ok(jwt.decode(renewed).exp > jwt.decode(old).exp);
  assert.match(res.headers["access-control-expose-headers"] || "", /X-Refresh-Token/);

  const expired = jwt.sign({ user: { id: client.id } }, process.env.JWT_SECRET, { expiresIn: -10 });
  assert.equal((await request(app).get("/api/auth/me").set("x-auth-token", expired)).status, 401);
});

// ---------- admin arranges a meeting with a client ----------
test("admin schedules a meeting: client sees it, gets a chat message and one email", async () => {
  const notice = require("../utils/meetingNotice");
  const sent = [];
  notice.mailer.send = async (mail) => {
    sent.push(mail);
    return true;
  };
  const res = await request(app).post("/api/meetings").set("x-auth-token", admin.token).send({
    client: client.id,
    title: "Design review",
    date: "2031-11-05",
    time: "18:30",
    meetingPlatform: "Google Meet",
    meetingLink: "https://meet.google.com/abc-defg-hij",
    notes: "We'll walk through the homepage.",
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.meeting.status, "Confirmed");
  assert.equal(res.body.meeting.client.email, client.email);
  assert.equal(res.body.emailed, true);

  const mine = await request(app).get("/api/meetings").set("x-auth-token", client.token);
  assert.ok(mine.body.some((m) => m.title === "Design review" && m.status === "Confirmed"));

  const chat = await request(app).get("/api/consultations").set("x-auth-token", client.token);
  const msg = chat.body.find((m) => /Meeting scheduled: "Design review"/.test(m.message));
  assert.ok(msg, "client gets a chat message");
  assert.match(msg.message, /https:\/\/meet\.google\.com\/abc-defg-hij/);
  assert.match(msg.message, /5 Nov 2031/);
  assert.ok(msg.emailedAt, "no second (reminder) email for it");

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, client.email);
  assert.match(sent[0].subject, /Design review/);
  assert.match(sent[0].html, /calendar\.google\.com/);
  // 18:30 IST = 13:00 UTC
  assert.match(decodeURIComponent(sent[0].text), /20311105T130000Z\/20311105T134500Z/);
});

test("scheduling validates the client, the date/time, and team access", async () => {
  const bad = (body, token = admin.token) => request(app).post("/api/meetings").set("x-auth-token", token).send(body);
  assert.equal((await bad({ title: "x", date: "2026-11-05", time: "10:00" })).status, 400);
  assert.equal((await bad({ client: client.id, title: "x", date: "5/11/2026", time: "10:00" })).status, 400);
  const adminMe = await request(app).get("/api/auth/me").set("x-auth-token", admin.token);
  assert.equal((await bad({ client: adminMe.body._id, title: "x", date: "2026-11-05", time: "10:00" })).status, 404);
  // a team member with no project for this client can't arrange meetings with them
  assert.equal((await bad({ client: client.id, title: "x", date: "2026-11-05", time: "10:00" }, work.designerToken)).status, 403);
  assert.equal((await bad({ client: client.id, title: "x", date: "2026-11-05", time: "10:00" }, client.token)).status, 403);
});

// ---------- meeting times, status changes, cancellations & reminders ----------
const meet = { sent: [] };
// date + time strings in IST for an instant `ms` from now
const istIn = (ms) => {
  const d = new Date(Date.now() + ms + 330 * 60000);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
};
const DAY = 86400000;
const meetingMsgs = async () =>
  (await request(app).get("/api/consultations").set("x-auth-token", client.token)).body.map((m) => m.message);

test("meetings carry real start/end times, in the timezone they were booked in", async () => {
  require("../utils/meetingNotice").mailer.send = async (mail) => {
    meet.sent.push(mail);
    return true;
  };
  const ny = await request(app).post("/api/meetings/book").set("x-auth-token", client.token)
    .send({ title: "Scope chat", date: "2031-12-01", time: "10:00", timezone: "America/New_York", duration: 30 });
  assert.equal(ny.status, 201);
  assert.equal(ny.body.meeting.startsAt, "2031-12-01T15:00:00.000Z"); // 10:00 EST
  assert.equal(ny.body.meeting.endsAt, "2031-12-01T15:30:00.000Z");
  meet.requestId = ny.body.meeting._id;

  const past = await request(app).post("/api/meetings/book").set("x-auth-token", client.token).send({ ...istIn(-3600000) });
  assert.equal(past.status, 400);
  assert.match(past.body.message, /already passed/);
  assert.equal((await request(app).post("/api/meetings/book").set("x-auth-token", client.token).send({ ...istIn(DAY), timezone: "Mars/Base" })).status, 400);
  assert.equal((await request(app).post("/api/meetings/book").set("x-auth-token", client.token).send({ ...istIn(DAY), duration: 7 })).status, 400);
});

test("confirming a request tells the client (chat + one email); team can't change meetings", async () => {
  assert.equal((await request(app).put(`/api/meetings/${meet.requestId}`).set("x-auth-token", teamToken).send({ status: "Confirmed" })).status, 403);
  meet.sent.length = 0;
  const res = await request(app).put(`/api/meetings/${meet.requestId}`).set("x-auth-token", admin.token)
    .send({ status: "Confirmed", meetingLink: "https://meet.google.com/xyz-abcd-efg" });
  assert.equal(res.status, 200);
  await waitFor(() => meet.sent.length === 1);
  assert.match(meet.sent[0].subject, /Confirmed: Scope chat/);
  assert.match(meet.sent[0].subject, /EST/, "time shown in the client's own timezone");
  assert.ok((await meetingMsgs()).some((m) => /✅ Your meeting is confirmed: "Scope chat"/.test(m)));
});

test("moving a confirmed meeting sends the new time; adding a link later is chat-only", async () => {
  meet.sent.length = 0;
  const moved = await request(app).put(`/api/meetings/${meet.requestId}`).set("x-auth-token", admin.token).send({ date: "2031-12-02", duration: 60 });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.meeting.endsAt, "2031-12-02T16:00:00.000Z");
  await waitFor(() => meet.sent.length === 1);
  assert.match(meet.sent[0].subject, /New time: Scope chat/);
  assert.ok((await meetingMsgs()).some((m) => /🔁 Meeting moved: "Scope chat"/.test(m)));
  assert.equal((await request(app).put(`/api/meetings/${meet.requestId}`).set("x-auth-token", admin.token).send({ date: "2020-01-01" })).status, 400);

  meet.sent.length = 0;
  await request(app).put(`/api/meetings/${meet.requestId}`).set("x-auth-token", admin.token).send({ meetingLink: "https://zoom.us/j/123" });
  await waitFor(() => false, 200);
  assert.equal(meet.sent.length, 0, "no email for a link change");
  assert.ok((await meetingMsgs()).some((m) => /🔗 Joining link for "Scope chat".*zoom\.us\/j\/123/.test(m)));
});

test("admin cancels: confirmed → chat + email; declined request → chat only", async () => {
  meet.sent.length = 0;
  const cancel = await request(app).put(`/api/meetings/${meet.requestId}`).set("x-auth-token", admin.token)
    .send({ status: "Cancelled", cancelReason: "Team offsite" });
  assert.equal(cancel.body.meeting.cancelledBy, "staff");
  await waitFor(() => meet.sent.length === 1);
  assert.match(meet.sent[0].subject, /Cancelled: Scope chat/);
  assert.ok((await meetingMsgs()).some((m) => /❌ Meeting cancelled: "Scope chat".*Team offsite/.test(m)));

  const req2 = await request(app).post("/api/meetings/book").set("x-auth-token", client.token).send({ title: "Quick question", ...istIn(2 * DAY) });
  meet.sent.length = 0;
  await request(app).put(`/api/meetings/${req2.body.meeting._id}`).set("x-auth-token", admin.token).send({ status: "Cancelled" });
  await waitFor(() => false, 200);
  assert.equal(meet.sent.length, 0);
  assert.ok((await meetingMsgs()).some((m) => /can't make "Quick question"/.test(m)));
});

test("clients can cancel their own upcoming meeting, not others' or one that started", async () => {
  const mk = await request(app).post("/api/meetings").set("x-auth-token", admin.token).send({ client: client.id, title: "Review", ...istIn(3 * DAY) });
  const id = mk.body.meeting._id;
  const other = await request(app).post("/api/auth/signup").send({ name: "Other", email: "other-meet@syntrix.test", password: "password123" });
  assert.equal((await request(app).post(`/api/meetings/${id}/cancel`).set("x-auth-token", other.body.token)).status, 404);

  const res = await request(app).post(`/api/meetings/${id}/cancel`).set("x-auth-token", client.token).send({ reason: "Travelling" });
  assert.equal(res.status, 200);
  assert.equal(res.body.meeting.status, "Cancelled");
  assert.equal(res.body.meeting.cancelledBy, "client");
  assert.ok((await meetingMsgs()).some((m) => /I cancelled our meeting "Review".*Travelling/.test(m)));
  assert.equal((await request(app).post(`/api/meetings/${id}/cancel`).set("x-auth-token", client.token)).status, 409);

  const Meeting = require("../models/Meeting");
  const live = await Meeting.create({ client: client.id, title: "Live one", status: "Confirmed", ...istIn(-5 * 60000), duration: 45 });
  const r = await request(app).post(`/api/meetings/${live._id}/cancel`).set("x-auth-token", client.token);
  assert.equal(r.status, 409);
  assert.match(r.body.message, /already started/);
  await live.deleteOne();
});

test("reminders: one email an hour before (if booked well ahead), one push at 15 min", async () => {
  const { runMeetingReminders } = require("../utils/meetingNotice");
  const Meeting = require("../models/Meeting");
  const mk = await request(app).post("/api/meetings").set("x-auth-token", admin.token)
    .send({ client: client.id, title: "Kickoff call", ...istIn(50 * 60000), meetingLink: "https://meet.google.com/kik-koff" });
  const id = mk.body.meeting._id;
  // booked just now → no hour-before email (the booking email is fresh)
  meet.sent.length = 0;
  assert.equal((await runMeetingReminders()).emails, 0);
  // pretend it was booked yesterday
  await Meeting.updateOne({ _id: id }, { $set: { confirmedAt: new Date(Date.now() - DAY) } });
  const r1 = await runMeetingReminders();
  assert.equal(r1.emails, 1);
  assert.match(meet.sent.at(-1).subject, /Starting in an hour: Kickoff call/);
  assert.equal((await runMeetingReminders()).emails, 0, "only once");

  const in10 = new Date(Date.now() + 40 * 60000);
  assert.equal((await runMeetingReminders({ now: in10 })).pushes, 1);
  assert.equal((await runMeetingReminders({ now: in10 })).pushes, 0, "push only once");

  // moving it re-arms the reminders
  await request(app).put(`/api/meetings/${id}`).set("x-auth-token", admin.token).send({ ...istIn(2 * DAY) });
  const after = await Meeting.findById(id);
  assert.equal(after.reminders?.pushAt, undefined);
  assert.equal(after.reminders?.emailAt, undefined);
});

test("team members only see meetings of their own clients", async () => {
  const designerView = await request(app).get("/api/meetings/admin/all").set("x-auth-token", work.designerToken);
  assert.equal(designerView.status, 200);
  assert.ok(!designerView.body.some((m) => String(m.client?._id) === client.id));
  const adminView = await request(app).get("/api/meetings/admin/all").set("x-auth-token", admin.token);
  assert.ok(adminView.body.some((m) => String(m.client?._id) === client.id));
});

// ---------- team meetings: times, invitees, permissions, reminders ----------
test("team meetings: real times, invite-only visibility, who can change them, reminders", async () => {
  const tm = (token) => request(app).get("/api/team-meetings").set("x-auth-token", token);
  const create = await request(app).post("/api/team-meetings").set("x-auth-token", admin.token)
    .send({ title: "Design crit", date: "2031-11-05", time: "18:30", duration: 60, attendees: ["Riya@syntrix.test"], link: "https://meet.google.com/des-ign" });
  assert.equal(create.status, 201);
  assert.equal(create.body.meeting.startsAt, "2031-11-05T13:00:00.000Z");
  assert.equal(create.body.meeting.endsAt, "2031-11-05T14:00:00.000Z");
  assert.deepEqual(create.body.meeting.attendees, ["riya@syntrix.test"]);
  const id = create.body.meeting._id;

  // only invitees (and admins) see an invite-only meeting
  assert.ok((await tm(work.designerToken)).body.some((m) => m._id === id));
  assert.ok(!(await tm(work.devToken)).body.some((m) => m._id === id));
  const people = await request(app).get("/api/team-meetings/people").set("x-auth-token", work.devToken);
  assert.ok(people.body.some((p) => p.email === "riya@syntrix.test"));

  // past times are refused
  assert.equal((await request(app).post("/api/team-meetings").set("x-auth-token", admin.token).send({ title: "Old", date: "2020-01-01", time: "10:00" })).status, 400);

  // only the organiser or an admin can change / cancel
  assert.equal((await request(app).put(`/api/team-meetings/${id}`).set("x-auth-token", work.designerToken).send({ time: "19:00" })).status, 403);
  const own = await request(app).post("/api/team-meetings").set("x-auth-token", work.designerToken).send({ title: "Moodboard pass", date: "2031-11-06", time: "11:00" });
  assert.equal(own.body.meeting.createdBy.email, "riya@syntrix.test");
  const moved = await request(app).put(`/api/team-meetings/${own.body.meeting._id}`).set("x-auth-token", work.designerToken).send({ time: "12:00", duration: 45 });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.meeting.endsAt, "2031-11-06T07:15:00.000Z");
  assert.equal((await request(app).delete(`/api/team-meetings/${own.body.meeting._id}`).set("x-auth-token", work.devToken)).status, 403);
  assert.equal((await request(app).delete(`/api/team-meetings/${own.body.meeting._id}`).set("x-auth-token", work.designerToken)).status, 200);

  // 15-minute reminder, once
  const { runTeamMeetingReminders } = require("../routes/teamMeetings");
  const soon = new Date(Date.now() + 10 * 60000 + 330 * 60000);
  const s = await request(app).post("/api/team-meetings").set("x-auth-token", admin.token)
    .send({ title: "Standup", date: soon.toISOString().slice(0, 10), time: soon.toISOString().slice(11, 16), duration: 15 });
  assert.equal(s.status, 201);
  assert.equal(await runTeamMeetingReminders(), 1);
  assert.equal(await runTeamMeetingReminders(), 0);
  await request(app).delete(`/api/team-meetings/${id}`).set("x-auth-token", admin.token);
});

test("team meetings email everyone invited (invite, new time, cancelled) with a calendar file", async () => {
  const sent = [];
  require("../utils/teamMeetingEmail").mailer.send = async (mail) => {
    sent.push(mail);
    return true;
  };
  const settle = () => new Promise((r) => setTimeout(r, 150));
  await settle(); // let the previous test's cancellation email land first
  sent.length = 0;
  const create = await request(app).post("/api/team-meetings").set("x-auth-token", admin.token)
    .send({ title: "Launch review", date: "2031-11-10", time: "17:00", duration: 45, attendees: ["riya@syntrix.test", "arun@syntrix.test"], link: "https://meet.google.com/lau-nchr-evw", agenda: "Go / no-go" });
  const id = create.body.meeting._id;
  await settle();
  assert.equal(sent.length, 1, "one email for the invite");
  assert.deepEqual([...sent[0].to].sort(), ["arun@syntrix.test", "riya@syntrix.test"], "invitees only, not the organiser");
  assert.match(sent[0].subject, /Team meeting: Launch review — Mon 10 Nov 2031, 5:00 pm IST/);
  assert.match(sent[0].html, /Join meeting/);
  assert.match(sent[0].html, /Riya Sen, Arun Roy|Arun Roy, Riya Sen/);
  const ics = sent[0].attachments[0];
  assert.equal(ics.filename, "invite.ics");
  assert.match(ics.content.toString(), /DTSTART:20311110T113000Z[\s\S]*DTEND:20311110T121500Z/);

  await request(app).put(`/api/team-meetings/${id}`).set("x-auth-token", admin.token).send({ time: "18:00" });
  await settle();
  assert.equal(sent.length, 2);
  assert.match(sent[1].subject, /New time: Launch review — .*6:00 pm IST/);

  await request(app).put(`/api/team-meetings/${id}`).set("x-auth-token", admin.token).send({ agenda: "Go / no-go + pricing" });
  await settle();
  assert.equal(sent.length, 2, "no email when only the agenda changes");

  await request(app).delete(`/api/team-meetings/${id}`).set("x-auth-token", admin.token);
  await settle();
  assert.equal(sent.length, 3);
  assert.match(sent[2].subject, /Cancelled: Launch review/);
  assert.match(sent[2].attachments[0].content.toString(), /METHOD:CANCEL[\s\S]*STATUS:CANCELLED/);
});

// ---------- Google Calendar → automatic Google Meet links ----------
test("connecting Google Calendar makes Meet links for client and team meetings", async () => {
  const gcal = require("../utils/googleCalendar");
  const Integration = require("../models/Integration");
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-secret";
  const calls = [];
  let refreshFails = false;
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  gcal.http.fetch = async (url, opts = {}) => {
    const body = opts.body instanceof URLSearchParams ? Object.fromEntries(opts.body) : opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ url: String(url), method: opts.method || "GET", body });
    if (url.includes("oauth2.googleapis.com/token")) {
      if (body.grant_type === "authorization_code") return reply(200, { access_token: "at1", refresh_token: "rt-secret", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/calendar.events" });
      return refreshFails ? reply(400, { error: "invalid_grant" }) : reply(200, { access_token: "at2", expires_in: 3600 });
    }
    if (url.includes("userinfo")) return reply(200, { email: "owner@gmail.com" });
    if (url.includes("/events") && opts.method === "POST") return reply(200, { id: `evt${calls.length}`, hangoutLink: "https://meet.google.com/aaa-bbbb-ccc" });
    if (url.includes("/events/")) return reply(opts.method === "DELETE" ? 204 : 200, {});
    if (url.includes("revoke")) return reply(200, {});
    return reply(404, {});
  };

  // only admins can start the connection; the URL asks for calendar access
  assert.equal((await request(app).post("/api/meetings/google/connect").set("x-auth-token", teamToken)).status, 403);
  const start = await request(app).post("/api/meetings/google/connect").set("x-auth-token", admin.token);
  const authUrl = new URL(start.body.url);
  assert.match(authUrl.searchParams.get("scope"), /calendar\.events/);
  assert.match(authUrl.searchParams.get("redirect_uri"), /\/api\/auth\/oauth\/google\/callback$/);

  // Google sends the admin back to the same callback used for sign-in
  const cb = await request(app).get(`/api/auth/oauth/google/callback?code=abc&state=${encodeURIComponent(authUrl.searchParams.get("state"))}`);
  assert.equal(cb.status, 302);
  assert.match(cb.headers.location, /\/admin\/meetings\?google=connected$/);
  const row = await Integration.findOne({ key: "google-calendar" });
  assert.ok(row.secret && !row.secret.includes("rt-secret"), "refresh token stored encrypted");
  const st = await request(app).get("/api/meetings/google/status").set("x-auth-token", admin.token);
  assert.deepEqual([st.body.connected, st.body.email], [true, "owner@gmail.com"]);

  // a forged state for a non-admin can't connect
  const jwt = require("jsonwebtoken");
  const forged = jwt.sign({ p: "google", purpose: "calendar", uid: client.id }, process.env.JWT_SECRET);
  const bad = await request(app).get(`/api/auth/oauth/google/callback?code=abc&state=${forged}`);
  assert.match(bad.headers.location, /google=error/);

  // client meeting without a link → Meet link made, client + team invited as guests, in the chat message
  const mk = await request(app).post("/api/meetings").set("x-auth-token", admin.token)
    .send({ client: client.id, title: "Auto link call", date: "2031-12-10", time: "11:00", assignees: ["arun@syntrix.test"] });
  assert.equal(mk.body.meeting.meetingLink, "https://meet.google.com/aaa-bbbb-ccc");
  assert.ok(mk.body.meeting.googleEventId);
  const created = calls.find((c) => c.method === "POST" && c.url.includes("/events"));
  assert.match(created.url, /conferenceDataVersion=1/);
  assert.match(created.url, /sendUpdates=none/);
  assert.deepEqual(created.body.attendees.map((a) => a.email).sort(), ["arun@syntrix.test", client.email].sort());
  assert.ok((await meetingMsgs()).some((m) => /Auto link call.*meet\.google\.com\/aaa-bbbb-ccc/.test(m)));

  // moving / cancelling keeps the calendar event in step
  await request(app).put(`/api/meetings/${mk.body.meeting._id}`).set("x-auth-token", admin.token).send({ time: "12:00" });
  await waitFor(() => calls.some((c) => c.method === "PATCH"));
  assert.ok(calls.some((c) => c.method === "PATCH" && c.body.start.dateTime === "2031-12-10T06:30:00.000Z"));
  await request(app).put(`/api/meetings/${mk.body.meeting._id}`).set("x-auth-token", admin.token).send({ status: "Cancelled" });
  await waitFor(() => calls.some((c) => c.method === "DELETE"));

  // confirming a client's request makes the link too; a meeting with a link is left alone
  const req = await request(app).post("/api/meetings/book").set("x-auth-token", client.token).send({ title: "Need a call", date: "2031-12-11", time: "15:00" });
  assert.ok(!req.body.meeting.meetingLink);
  const conf = await request(app).put(`/api/meetings/${req.body.meeting._id}`).set("x-auth-token", admin.token).send({ status: "Confirmed" });
  assert.equal(conf.body.meeting.meetingLink, "https://meet.google.com/aaa-bbbb-ccc");
  const posts = calls.filter((c) => c.method === "POST" && c.url.includes("/events")).length;
  await request(app).post("/api/meetings").set("x-auth-token", admin.token).send({ client: client.id, title: "Own link", date: "2031-12-12", time: "10:00", meetingLink: "https://zoom.us/j/1" });
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.includes("/events")).length, posts, "no Meet link when one was given");

  // team meetings too
  const team = await request(app).post("/api/team-meetings").set("x-auth-token", admin.token)
    .send({ title: "Auto team sync", date: "2031-12-13", time: "10:00", attendees: ["riya@syntrix.test"] });
  assert.equal(team.body.meeting.link, "https://meet.google.com/aaa-bbbb-ccc");
  await request(app).delete(`/api/team-meetings/${team.body.meeting._id}`).set("x-auth-token", admin.token);

  // revoked access shows up as an error to reconnect; nothing breaks
  refreshFails = true;
  gcal._reset();
  const noLink = await request(app).post("/api/meetings").set("x-auth-token", admin.token).send({ client: client.id, title: "After revoke", date: "2031-12-14", time: "10:00" });
  assert.equal(noLink.status, 201);
  assert.ok(!noLink.body.meeting.meetingLink);
  assert.match((await request(app).get("/api/meetings/google/status").set("x-auth-token", admin.token)).body.error, /reconnect/);

  await request(app).delete("/api/meetings/google").set("x-auth-token", admin.token);
  assert.equal((await request(app).get("/api/meetings/google/status").set("x-auth-token", admin.token)).body.connected, false);
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

// ---------- outside guests on client meetings ----------
test("admin can add guests by email: they get invite / new time / cancelled emails", async () => {
  const sent = [];
  require("../utils/guestEmail").mailer.send = async (mail) => {
    sent.push(mail);
    return true;
  };
  const settle = () => new Promise((r) => setTimeout(r, 150));
  await settle();
  sent.length = 0;

  const bad = await request(app).post("/api/meetings").set("x-auth-token", admin.token)
    .send({ client: client.id, title: "x", date: "2031-12-20", time: "10:00", guests: ["not-an-email"] });
  assert.equal(bad.status, 400);
  assert.match(bad.body.message, /doesn't look like an email/);

  const mk = await request(app).post("/api/meetings").set("x-auth-token", admin.token).send({
    client: client.id,
    title: "Partner intro",
    date: "2031-12-20",
    time: "10:00",
    meetingLink: "https://meet.google.com/par-tner-int",
    guests: ["Designer@Studio.com", "designer@studio.com", "cto@partner.io", client.email],
  });
  assert.equal(mk.status, 201);
  assert.deepEqual(mk.body.meeting.guests, ["designer@studio.com", "cto@partner.io"], "trimmed, lower-case, no duplicates, not the client");
  const id = mk.body.meeting._id;
  await settle();
  assert.deepEqual(sent.map((m) => m.to).sort(), ["cto@partner.io", "designer@studio.com"], "each guest gets their own email");
  assert.match(sent[0].subject, /Invitation: Partner intro/);
  assert.match(sent[0].html, /Join meeting/);
  assert.match(sent[0].html, /Test Client/, "says who the meeting is with");
  assert.match(sent[0].attachments[0].content.toString(), /DTSTART:20311220T043000Z/);
  assert.ok((await meetingMsgs()).some((m) => /Partner intro.*Also joining: designer@studio\.com, cto@partner\.io/.test(m)));

  // add one, remove one
  sent.length = 0;
  await request(app).put(`/api/meetings/${id}`).set("x-auth-token", admin.token).send({ guests: ["cto@partner.io", "pm@partner.io"] });
  await settle();
  assert.deepEqual(sent.map((m) => `${m.to} ${m.subject.split(":")[0]}`).sort(), ["designer@studio.com Cancelled", "pm@partner.io Invitation"]);

  // move → the guests who stayed get the new time
  sent.length = 0;
  await request(app).put(`/api/meetings/${id}`).set("x-auth-token", admin.token).send({ time: "11:30" });
  await settle();
  assert.deepEqual(sent.map((m) => m.to).sort(), ["cto@partner.io", "pm@partner.io"]);
  assert.ok(sent.every((m) => /^New time: Partner intro/.test(m.subject)));

  // client cancels → guests are told
  sent.length = 0;
  await request(app).post(`/api/meetings/${id}/cancel`).set("x-auth-token", client.token).send({ reason: "Postponed" });
  await settle();
  assert.deepEqual(sent.map((m) => m.to).sort(), ["cto@partner.io", "pm@partner.io"]);
  assert.match(sent[0].attachments[0].content.toString(), /METHOD:CANCEL/);

  // guests on a request are only emailed once it's confirmed
  const reqd = await request(app).post("/api/meetings/book").set("x-auth-token", client.token).send({ title: "Ask", date: "2031-12-21", time: "10:00" });
  sent.length = 0;
  await request(app).put(`/api/meetings/${reqd.body.meeting._id}`).set("x-auth-token", admin.token).send({ guests: ["lawyer@firm.com"] });
  await settle();
  assert.equal(sent.length, 0);
  await request(app).put(`/api/meetings/${reqd.body.meeting._id}`).set("x-auth-token", admin.token).send({ status: "Confirmed" });
  await settle();
  assert.deepEqual(sent.map((m) => m.to), ["lawyer@firm.com"]);
});

test("admins can book a meeting with only guests (no client)", async () => {
  const sent = [];
  require("../utils/guestEmail").mailer.send = async (mail) => {
    sent.push(mail);
    return true;
  };
  const settle = () => new Promise((r) => setTimeout(r, 150));
  await settle();
  sent.length = 0;
  const Consultation = require("../models/Consultation");
  const chatBefore = await Consultation.countDocuments();

  const none = await request(app).post("/api/meetings").set("x-auth-token", admin.token).send({ title: "x", date: "2031-12-22", time: "10:00" });
  assert.equal(none.status, 400);
  assert.match(none.body.message, /client, or add at least one guest/);
  assert.equal((await request(app).post("/api/meetings").set("x-auth-token", teamToken).send({ title: "x", date: "2031-12-22", time: "10:00", guests: ["a@b.co"] })).status, 403);

  const mk = await request(app).post("/api/meetings").set("x-auth-token", admin.token)
    .send({ title: "Partnership call", date: "2031-12-22", time: "15:00", guests: ["founder@partner.io"] });
  assert.equal(mk.status, 201);
  assert.equal(mk.body.meeting.client, null);
  assert.equal(mk.body.meeting.status, "Confirmed");
  const id = mk.body.meeting._id;
  await settle();
  assert.deepEqual(sent.map((m) => m.to), ["founder@partner.io"]);
  assert.match(sent[0].html, /invited you to join <strong>Partnership call<\/strong>\./, "no 'with <client>'");
  assert.equal(await Consultation.countDocuments(), chatBefore, "no client chat message");

  const all = await request(app).get("/api/meetings/admin/all").set("x-auth-token", admin.token);
  assert.ok(all.body.some((m) => m._id === id && m.client === null));

  // adding the link later emails the guest; can't remove the last guest
  sent.length = 0;
  await request(app).put(`/api/meetings/${id}`).set("x-auth-token", admin.token).send({ meetingLink: "https://zoom.us/j/777" });
  await settle();
  assert.match(sent[0].subject, /^Joining link: Partnership call/);
  assert.equal((await request(app).put(`/api/meetings/${id}`).set("x-auth-token", admin.token).send({ guests: [] })).status, 400);

  // move + cancel still work without a client
  sent.length = 0;
  await request(app).put(`/api/meetings/${id}`).set("x-auth-token", admin.token).send({ time: "16:00" });
  await request(app).put(`/api/meetings/${id}`).set("x-auth-token", admin.token).send({ status: "Cancelled" });
  await settle();
  assert.deepEqual(sent.map((m) => m.subject.split(":")[0]), ["New time", "Cancelled"]);

  // reminders don't trip over a meeting with no client
  const { runMeetingReminders } = require("../utils/meetingNotice");
  const soon = new Date(Date.now() + 10 * 60000 + 330 * 60000);
  await request(app).post("/api/meetings").set("x-auth-token", admin.token)
    .send({ title: "Quick sync", date: soon.toISOString().slice(0, 10), time: soon.toISOString().slice(11, 16), guests: ["a@b.co"] });
  assert.ok((await runMeetingReminders()).pushes >= 1);
});
