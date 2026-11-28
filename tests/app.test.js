const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { spawn } = require("node:child_process");
const Database = require("better-sqlite3");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sliet-notes-test-"));
const dbPath = path.join(tempDir, "notes.db");
const uploadName = `integration-${Date.now()}.txt`;
const uploadPath = path.join(__dirname, "..", "uploads", uploadName);
let server;
let baseUrl;
let serverOutput = "";
let sessionUploadPath;

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function request(url, options = {}, cookie) {
  return fetch(`${baseUrl}${url}`, {
    ...options,
    headers: {
      "X-Forwarded-Proto": "https",
      ...(options.headers || {}),
      ...(cookie ? { Cookie: cookie } : {})
    }
  });
}

async function expectStatus(response, expected) {
  if (response.status !== expected) {
    throw new Error(`Expected HTTP ${expected}, received ${response.status}: ${await response.text()}`);
  }
  return response;
}

function sessionCookie(response) {
  const value = response.headers.get("set-cookie");
  assert.ok(value, "login should create a session cookie");
  return value.split(";")[0];
}

before(async () => {
  const legacyDb = new Database(dbPath);
  legacyDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      roll_no TEXT,
      branch TEXT,
      semester TEXT,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      role TEXT NOT NULL DEFAULT 'student'
    );
    CREATE TABLE otp_codes (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      purpose TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    INSERT INTO users(name,email,branch,semester,verified,role)
    VALUES('Legacy account','legacy@test.example','CSE','3rd Semester',1,'faculty');
    INSERT INTO otp_codes(id,email,code_hash,purpose,expires_at)
    VALUES(1,'legacy@test.example','preserved-hash','register',9999999999);
  `);
  legacyDb.close();

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(port),
      SQLITE_PATH: dbPath,
      DATABASE_URL: "",
      NODE_ENV: "production",
      ADMIN_EMAIL: "admin@test.example",
      ADMIN_PASSWORD: "test-admin-password",
      SESSION_SECRET: "integration-test-secret"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  server.stdout.on("data", (chunk) => serverOutput += chunk.toString());
  server.stderr.on("data", (chunk) => serverOutput += chunk.toString());

  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw new Error(`Server exited during startup: ${serverOutput}`);
    try {
      await expectStatus(await request("/api/config"), 200);
      return;
    } catch (error) {
      if (error.message.startsWith("Expected HTTP")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(`Server did not start: ${serverOutput}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      server.once("exit", resolve);
      server.kill();
    });
  }
  if (fs.existsSync(uploadPath)) fs.unlinkSync(uploadPath);
  if (sessionUploadPath && fs.existsSync(sessionUploadPath)) fs.unlinkSync(sessionUploadPath);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("student and administrator workflows enforce the portal requirements", { timeout: 30000 }, async () => {
  const html = await (await request("/")).text();
  assert.match(html, /data-auth-tab="register"/);
  assert.match(html, /id="registerForm" class="auth-form"/);
  assert.doesNotMatch(html, /Faculty|faculty/i);
  assert.doesNotMatch(html, /OTP|SMTP|verification code/i);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8"), /otp|faculty/i);

  const database = new Database(dbPath);
  assert.equal(database.prepare("PRAGMA table_info(users)").all().some((column) => column.name === "role"), true);
  assert.equal(database.prepare("SELECT role FROM users WHERE email='legacy@test.example'").get().role, "faculty");
  assert.equal(database.prepare("SELECT code_hash FROM otp_codes WHERE email='legacy@test.example'").get().code_hash, "preserved-hash");
  assert.equal(database.prepare("SELECT name FROM users WHERE email='legacy@test.example'").get().name, "Legacy account");

  const register = await expectStatus(await request("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Viewer Student", email: "student@test.example", password: "student-password-123",
      rollNo: "S123", branch: "CSE", semester: "3rd Semester"
    })
  }), 200);
  const registered = await register.json();
  assert.equal(registered.user.email, "student@test.example");
  assert.equal(Object.hasOwn(registered, "devOtp"), false);
  const registrationCookie = sessionCookie(register);
  const duplicate = await request("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Duplicate", email: "student@test.example", password: "student-password-123" })
  });
  assert.equal(duplicate.status, 409);
  const wrongPassword = await request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "student@test.example", password: "incorrect-password" })
  });
  assert.equal(wrongPassword.status, 401);
  const studentLogin = await expectStatus(await request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "student@test.example", password: "student-password-123" })
  }), 200);
  const studentCookie = sessionCookie(studentLogin);
  await expectStatus(await request("/api/notes"), 401);

  const insertUser = database.prepare("INSERT INTO users(name,email,branch,semester,verified) VALUES(?,?,?,?,1)");
  const ownerId = insertUser.run("Owner Student", "owner@test.example", "CSE", "3rd Semester").lastInsertRowid;
  const viewerId = registered.user.id;
  const otherId = insertUser.run("Other Student", "other@test.example", "ECE", "4th Semester").lastInsertRowid;
  const insertNote = database.prepare(`INSERT INTO notes(
    user_id,title,subject,semester,branch,description,original_name,storage_path,mime_type,file_size,category,tags,visibility
  ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const ids = {};
  ids.own = insertNote.run(viewerId, "Own private", "DBMS", "3rd Semester", "CSE", "mine", "own.txt", "missing-own.txt", "text/plain", 4, "study-material", "unit-1", "private").lastInsertRowid;
  ids.class = insertNote.run(ownerId, "Class note", "DBMS", "3rd Semester", "CSE", "class", "class.txt", "missing-class.txt", "text/plain", 5, "class", "unit-2", "class").lastInsertRowid;
  ids.otherClass = insertNote.run(otherId, "Other class", "Math", "4th Semester", "ECE", "private class", "other.txt", "missing-other.txt", "text/plain", 6, "class", "exam", "class").lastInsertRowid;
  ids.public = insertNote.run(otherId, "Public note", "Math", "4th Semester", "ECE", "public", "public.txt", "missing-public.txt", "text/plain", 7, "reference", "exam", "public").lastInsertRowid;
  ids.shared = insertNote.run(otherId, "Shared note", "Physics", "4th Semester", "ECE", "shared", "shared.txt", "missing-shared.txt", "text/plain", 8, "study-material", "unit-3", "private").lastInsertRowid;
  database.prepare("INSERT INTO note_shares(note_id,shared_by,shared_with,permission) VALUES(?,?,?,?)")
    .run(ids.shared, otherId, "student@test.example", "edit");
  ids.file = insertNote.run(ownerId, "File test", "DBMS", "3rd Semester", "CSE", "attachment", uploadName, uploadName, "text/plain", 16, "study-material", "", "class").lastInsertRowid;
  fs.writeFileSync(uploadPath, "portal attachment");
  const storedPasswordHash = database.prepare("SELECT password_hash FROM users WHERE id=?").get(viewerId).password_hash;
  assert.notEqual(storedPasswordHash, "student-password-123");
  database.close();

  const noteList = (await (await request("/api/notes", {}, studentCookie)).json()).notes;
  const titles = noteList.map((note) => note.title);
  for (const title of ["Own private", "Class note", "Public note", "Shared note"]) assert.ok(titles.includes(title));
  assert.ok(!titles.includes("Other class"), "classmates outside the branch and semester cannot see class notes");
  assert.equal(noteList.find((note) => note.title === "Shared note").can_edit, true);

  await expectStatus(await request(`/api/notes/${ids.otherClass}/favorite`, { method: "POST" }, studentCookie), 404);
  await expectStatus(await request(`/api/notes/${ids.otherClass}/file`, {}, studentCookie), 404);
  await expectStatus(await request(`/api/notes/${ids.class}/favorite`, { method: "POST" }, studentCookie), 200);
  const favorites = await (await request("/api/notes?favorites=1", {}, studentCookie)).json();
  assert.ok(favorites.notes.some((note) => note.id === ids.class));
  const shared = await (await request("/api/notes?shared=1", {}, studentCookie)).json();
  assert.deepEqual(shared.notes.map((note) => note.id), [ids.shared]);

  await expectStatus(await request(`/api/notes/${ids.shared}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Edited shared note" })
  }, studentCookie), 200);
  const versions = await (await request(`/api/notes/${ids.shared}/versions`, {}, studentCookie)).json();
  assert.equal(versions.versions[0].title, "Shared note");
  await expectStatus(await request(`/api/notes/${ids.shared}/versions/${versions.versions[0].id}/restore`, { method: "POST" }, studentCookie), 200);
  assert.ok((await (await request("/api/notes", {}, studentCookie)).json()).notes.some((note) => note.title === "Shared note"));

  const reminder = await expectStatus(await request("/api/reminders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Test reminder", remindAt: new Date(Date.now() + 3600000).toISOString(), noteId: String(ids.class) })
  }, studentCookie), 200);
  const reminderId = (await reminder.json()).id;
  await expectStatus(await request(`/api/reminders/${reminderId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ completed: true })
  }, studentCookie), 200);
  assert.equal((await (await request("/api/reminders", {}, studentCookie)).json()).reminders[0].completed, 1);

  await expectStatus(await request(`/api/notes/${ids.file}/download`, {}, studentCookie), 200);
  const readDatabase = new Database(dbPath, { readonly: true });
  assert.equal(readDatabase.prepare("SELECT downloads FROM notes WHERE id=?").get(ids.file).downloads, 1);
  readDatabase.close();
  await expectStatus(await request(`/api/notes/${ids.own}/archive`, { method: "POST" }, studentCookie), 200);
  const archived = await (await request("/api/notes?archived=1", {}, studentCookie)).json();
  assert.ok(archived.notes.some((note) => note.id === ids.own));

  const adminLogin = await expectStatus(await request("/api/auth/admin-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@test.example", password: "test-admin-password" })
  }), 200);
  const adminCookie = sessionCookie(adminLogin);
  const stats = await (await request("/api/admin/stats", {}, adminCookie)).json();
  assert.equal(stats.users, 4);
  assert.equal(stats.notes, 6);
  assert.equal(stats.storageBytes, 46);
  assert.equal((await (await request("/api/admin/users", {}, adminCookie)).json()).users.length, 4);

  const upload = new FormData();
  upload.set("title", "Session upload test");
  upload.set("subject", "DBMS");
  upload.set("semester", "3rd Semester");
  upload.set("branch", "CSE");
  upload.set("visibility", "private");
  upload.set("file", new Blob(["session-authenticated upload"], { type: "text/plain" }), "session-upload.txt");
  await expectStatus(await request("/api/notes", {
    method: "POST",
    body: upload
  }), 401);
  const uploaded = await expectStatus(await request("/api/notes", {
    method: "POST",
    body: upload
  }, registrationCookie), 200);
  const uploadedNote = await uploaded.json();
  assert.ok(uploadedNote.id, "authenticated student session should authorize multipart uploads");
  const uploadedDb = new Database(dbPath, { readonly: true });
  const storedPath = uploadedDb.prepare("SELECT storage_path FROM notes WHERE id=?").get(uploadedNote.id).storage_path;
  uploadedDb.close();
  sessionUploadPath = path.join(__dirname, "..", "uploads", storedPath);
});
