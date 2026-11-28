const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

let currentUser = null;
let allSubjects = [];
let browseMode = "browse";
let pendingReminderId = "";
let reminderNotes = [];
const notesById = new Map();

function toast(message, error = false) {
  const element = $("#toast");
  element.textContent = message;
  element.className = "toast show" + (error ? " error" : "");
  clearTimeout(window.toastTimer);
  window.toastTimer = setTimeout(() => element.className = "toast", 3200);
}

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
  })[character]);
}

function bytes(value) {
  const amount = Number(value || 0);
  return amount < 1024 ? `${amount} B` : amount < 1048576
    ? `${(amount / 1024).toFixed(1)} KB` : `${(amount / 1048576).toFixed(1)} MB`;
}

function date(value) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleDateString();
}

function dateTime(value) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleString();
}

function icon(mimeType) {
  if (mimeType?.includes("pdf")) return "📕";
  if (mimeType?.startsWith("image/")) return "🖼️";
  if (mimeType?.includes("presentation")) return "📙";
  if (mimeType?.includes("word")) return "📘";
  return "📄";
}

function showAuth() {
  $("#authView").classList.remove("hidden");
  $("#studentView").classList.add("hidden");
  $("#adminView").classList.add("hidden");
}

function showStudent() {
  $("#authView").classList.add("hidden");
  $("#studentView").classList.remove("hidden");
  $("#adminView").classList.add("hidden");
  updateUI();
  if ([...$("#noteBranch").options].some((option) => option.value === currentUser.branch)) {
    $("#noteBranch").value = currentUser.branch;
  }
  loadDashboard();
  loadSubjects();
}

function showAdmin() {
  $("#authView").classList.add("hidden");
  $("#studentView").classList.add("hidden");
  $("#adminView").classList.remove("hidden");
  loadAdminStats();
}

function updateUI() {
  const name = currentUser.name || "Student";
  $("#welcomeName").textContent = name.split(" ")[0];
  $("#topUserName").textContent = name;
  $("#topUserMeta").textContent = `${currentUser.branch || "Branch"} • ${currentUser.semester || "Semester"}`;
  $("#avatar").textContent = name[0].toUpperCase();
  $("#profileAvatar").textContent = name[0].toUpperCase();
  $("#profileName").textContent = name;
  $("#profileEmail").textContent = currentUser.email;
  $("#profileRoll").textContent = currentUser.rollNo || "—";
  $("#profileBranch").textContent = currentUser.branch || "—";
  $("#profileSemester").textContent = currentUser.semester || "—";
  $("#profileCreated").textContent = currentUser.createdAt ? date(currentUser.createdAt) : "—";
}

const pageTitles = {
  dashboard: "Dashboard", browse: "All Notes", favorites: "Favorites", shared: "Shared with me",
  archived: "Archived Notes", reminders: "Reminders", subjects: "Subjects",
  semesters: "Semester Library", upload: "Upload Notes", profile: "My Profile"
};

function page(name) {
  const pageName = ["favorites", "shared", "archived"].includes(name) ? "browse" : name;
  if (pageName === "browse") browseMode = name;
  $$(".page").forEach((section) => section.classList.add("hidden"));
  $(`#page-${pageName}`).classList.remove("hidden");
  $$(".nav-btn[data-page]").forEach((button) => button.classList.toggle("active", button.dataset.page === name));
  $("#pageTitle").textContent = pageTitles[name] || "Dashboard";
  if (pageName === "browse") {
    $("#notesHeading").textContent = pageTitles[name] || "All Notes";
    loadNotes();
  }
  if (name === "subjects") renderSubjects();
  if (name === "semesters") renderSemesters();
  if (name === "reminders") {
    loadReminderNotes();
    loadReminders();
  }
}

$$(".nav-btn[data-page]").forEach((button) => button.addEventListener("click", () => page(button.dataset.page)));
$$("[data-go]").forEach((button) => button.addEventListener("click", () => page(button.dataset.go)));
$(".icon-btn").addEventListener("click", () => page("browse"));

$$("[data-auth-tab]").forEach((tab) => tab.addEventListener("click", () => {
  $$(".tab").forEach((button) => button.classList.toggle("active", button === tab));
  const selected = tab.dataset.authTab;
  $("#loginForm").classList.toggle("hidden", selected !== "login");
  $("#registerForm").classList.toggle("hidden", selected !== "register");
  $("#adminForm").classList.toggle("hidden", selected !== "admin");
}));

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const result = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: $("#loginEmail").value.trim().toLowerCase(),
        password: $("#loginPassword").value
      })
    });
    currentUser = result.user;
    showStudent();
    toast("Welcome back.");
  } catch (error) { toast(error.message, true); }
});

$("#registerForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("#regPassword").value !== $("#regPasswordConfirm").value) {
    $("#regPasswordConfirm").setCustomValidity("Passwords do not match.");
    $("#regPasswordConfirm").reportValidity();
    return;
  }
  $("#regPasswordConfirm").setCustomValidity("");
  try {
    const result = await api("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: $("#regName").value.trim(),
        email: $("#regEmail").value.trim().toLowerCase(),
        password: $("#regPassword").value,
        rollNo: $("#regRoll").value.trim(),
        branch: $("#regBranch").value,
        semester: $("#regSemester").value
      })
    });
    currentUser = result.user;
    showStudent();
    toast("Your student account is ready.");
  } catch (error) { toast(error.message, true); }
});

const validatePasswordConfirmation = () => {
  const mismatch = $("#regPasswordConfirm").value &&
    $("#regPasswordConfirm").value !== $("#regPassword").value;
  $("#regPasswordConfirm").setCustomValidity(mismatch ? "Passwords do not match." : "");
};
$("#regPassword").addEventListener("input", validatePasswordConfirmation);
$("#regPasswordConfirm").addEventListener("input", validatePasswordConfirmation);

$("#adminForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/auth/admin-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: $("#adminEmail").value, password: $("#adminPassword").value })
    });
    showAdmin();
  } catch (error) { toast(error.message, true); }
});

async function logout() {
  await api("/api/auth/logout", { method: "POST" }).catch(() => {});
  currentUser = null;
  showAuth();
  toast("Signed out.");
}

$("#logoutBtn").addEventListener("click", logout);
$("#adminLogoutBtn").addEventListener("click", logout);

async function loadDashboard() {
  try {
    const result = await api("/api/dashboard");
    $("#statNotes").textContent = result.totalNotes;
    $("#statDownloads").textContent = result.myDownloads;
    $("#statStudents").textContent = result.totalStudents;
    $("#statAllNotes").textContent = result.totalAllNotes;
    renderNotes(result.recent, $("#recentNotes"));
  } catch (error) { toast(error.message, true); }
}

async function loadSubjects() {
  try {
    const result = await api(`/api/subjects?branch=${encodeURIComponent(currentUser.branch || "")}`);
    allSubjects = result.subjects;
    renderSubjects();
    $("#subjectFilter").innerHTML = '<option value="">All subjects</option>' +
      allSubjects.map((subject) => `<option value="${esc(subject.name)}">${esc(subject.name)}</option>`).join("");
    const semesters = [...new Set(allSubjects.map((subject) => subject.semester).filter(Boolean))];
    $("#semesterFilter").innerHTML = '<option value="">All semesters</option>' +
      semesters.map((semester) => `<option value="${esc(semester)}">${esc(semester)}</option>`).join("");
  } catch (error) { toast(error.message, true); }
}

function renderSubjects() {
  $("#subjectsGrid").innerHTML = allSubjects.length ? allSubjects.map((subject) =>
    `<button class="subject-card" data-action="browse-subject" data-subject="${esc(subject.name)}" data-semester="${esc(subject.semester || "")}"><strong>${esc(subject.name)}</strong><span>${esc(subject.code || "SLIET")} • ${esc(subject.semester || "All semesters")}</span></button>`
  ).join("") : '<div class="subject-card"><strong>No subjects yet</strong><span>Subject catalogue is empty.</span></div>';
}

function renderSemesters() {
  const semesters = ["1st Semester", "2nd Semester", "3rd Semester", "4th Semester", "5th Semester", "6th Semester", "7th Semester", "8th Semester"];
  $("#semesterGrid").innerHTML = semesters.map((semester, index) =>
    `<button class="semester-card" data-action="browse-semester" data-semester="${semester}"><div class="semester-num">SEMESTER ${index + 1}</div><strong>${semester}</strong><span>Browse notes →</span></button>`
  ).join("");
}

async function loadNotes() {
  try {
    const params = new URLSearchParams();
    for (const [key, selector] of [
      ["q", "#searchInput"], ["subject", "#subjectFilter"], ["category", "#categoryFilter"],
      ["semester", "#semesterFilter"], ["branch", "#branchFilter"]
    ]) {
      if ($(selector).value) params.set(key, $(selector).value);
    }
    if (browseMode === "favorites") params.set("favorites", "1");
    if (browseMode === "shared") params.set("shared", "1");
    if (browseMode === "archived") params.set("archived", "1");
    const result = await api(`/api/notes?${params}`);
    renderNotes(result.notes, $("#notesGrid"));
  } catch (error) { toast(error.message, true); }
}

function renderNotes(notes, container) {
  if (!notes.length) {
    container.innerHTML = '<div class="note-card"><h3>No notes found</h3><p class="desc">Try a different search or filter.</p></div>';
    return;
  }
  notes.forEach((note) => notesById.set(String(note.id), note));
  container.innerHTML = notes.map((note) => {
    const actions = [
      `<button class="view" data-action="preview" data-note-id="${note.id}" data-mime-type="${esc(note.mime_type)}" data-title="${esc(note.title)}">View</button>`,
      `<button data-action="download" data-note-id="${note.id}">Download</button>`,
      `<button data-action="favorite" data-note-id="${note.id}" aria-label="Toggle favorite">${note.is_favorite ? "★" : "☆"}</button>`,
      `<button data-action="remind" data-note-id="${note.id}" data-title="${esc(note.title)}">Remind</button>`
    ];
    if (note.can_edit) {
      actions.push(`<button data-action="edit" data-note-id="${note.id}" data-title="${esc(note.title)}">Edit</button>`);
      actions.push(`<button data-action="history" data-note-id="${note.id}" data-title="${esc(note.title)}" data-can-restore="true">History</button>`);
    }
    if (note.is_mine) {
      actions.push(`<button data-action="share" data-note-id="${note.id}">Share</button>`);
      actions.push(`<button data-action="archive" data-note-id="${note.id}" data-archived="${note.archived}">${note.archived ? "Restore" : "Archive"}</button>`);
    }
    return `<article class="note-card">
      <div class="note-icon">${icon(note.mime_type)}</div>
      <h3>${esc(note.title)}</h3>
      <div class="badges"><span class="badge">${esc(note.subject)}</span><span class="badge">${esc(note.category)}</span>
      ${note.semester ? `<span class="badge">${esc(note.semester)}</span>` : ""}
      ${note.branch ? `<span class="badge">${esc(note.branch)}</span>` : ""}
      ${note.tags ? `<span class="badge">${esc(note.tags)}</span>` : ""}
      ${note.is_mine ? '<span class="badge">YOUR UPLOAD</span>' : ""}
      </div>
      <p class="desc">${esc(note.description || "No description provided.")}</p>
      <div class="note-meta">${esc(note.uploader_name)} • ${bytes(note.file_size)} • ${note.downloads} downloads</div>
      <div class="note-actions">${actions.join("")}</div>
    </article>`;
  }).join("");
}

async function favoriteNote(id) {
  try { await api(`/api/notes/${id}/favorite`, { method: "POST" }); await loadNotes(); }
  catch (error) { toast(error.message, true); }
}

async function archiveNote(id) {
  try {
    const result = await api(`/api/notes/${id}/archive`, { method: "POST" });
    toast(result.archived ? "Note archived." : "Note restored.");
    await loadDashboard();
    await loadNotes();
  } catch (error) { toast(error.message, true); }
}

function previewNote(id, mimeType, title) {
  $("#previewTitle").textContent = title;
  $("#previewBody").innerHTML = mimeType.startsWith("image/")
    ? `<img src="/api/notes/${id}/file" alt="${esc(title)}">`
    : mimeType === "application/pdf"
      ? `<iframe title="${esc(title)}" src="/api/notes/${id}/file"></iframe>`
      : `<div class="unavailable-preview"><h3>Preview unavailable</h3><p>Download this document to open it.</p><button class="primary" data-action="download" data-note-id="${id}">Download</button></div>`;
  $("#previewModal").classList.remove("hidden");
}

async function openHistory(id, title, canRestore) {
  try {
    const result = await api(`/api/notes/${id}/versions`);
    $("#previewTitle").textContent = `Version history — ${title}`;
    $("#previewBody").innerHTML = result.versions.length ? `<div class="version-list">${result.versions.map((version) =>
      `<article class="version-card"><strong>${esc(version.title)}</strong><span>${dateTime(version.created_at)}</span>
      <p>${esc(version.subject || "")} · ${esc(version.category || "")}</p>
      ${canRestore ? `<button class="secondary" data-action="restore-version" data-note-id="${id}" data-version-id="${version.id}">Restore this version</button>` : ""}
      </article>`
    ).join("")}</div>` : '<p class="muted">No earlier versions have been saved.</p>';
    $("#previewModal").classList.remove("hidden");
  } catch (error) { toast(error.message, true); }
}

function editNote(id) {
  const note = notesById.get(String(id));
  if (!note) return toast("Reload the notes list and try again.", true);
  const categories = ["personal", "class", "study-material", "assignment", "project", "reference"];
  const semesters = ["", "1st Semester", "2nd Semester", "3rd Semester", "4th Semester", "5th Semester", "6th Semester", "7th Semester", "8th Semester"];
  $("#previewTitle").textContent = "Edit note details";
  $("#previewBody").innerHTML = `<form id="editNoteForm" class="note-edit-form">
    <label for="editTitle">Title</label><input id="editTitle" name="title" required value="${esc(note.title)}">
    <label for="editSubject">Subject</label><input id="editSubject" name="subject" required value="${esc(note.subject)}">
    <label for="editDescription">Description</label><textarea id="editDescription" name="description" rows="4">${esc(note.description || "")}</textarea>
    <label for="editCategory">Category</label><select id="editCategory" name="category">${categories.map((category) =>
      `<option value="${category}" ${note.category === category ? "selected" : ""}>${category.replaceAll("-", " ")}</option>`
    ).join("")}</select>
    <label for="editTags">Tags</label><input id="editTags" name="tags" value="${esc(note.tags || "")}">
    <label for="editSemester">Semester</label><select id="editSemester" name="semester">${semesters.map((semester) =>
      `<option value="${esc(semester)}" ${note.semester === semester ? "selected" : ""}>${esc(semester || "Not set")}</option>`
    ).join("")}</select>
    <label for="editVisibility">Visibility</label><select id="editVisibility" name="visibility">
      <option value="private" ${note.visibility === "private" ? "selected" : ""}>Only me</option>
      <option value="class" ${note.visibility === "class" ? "selected" : ""}>Classmates</option>
      <option value="public" ${note.visibility === "public" ? "selected" : ""}>All students</option>
    </select>
    <button class="primary" type="submit">Save note details</button>
  </form>`;
  $("#previewModal").classList.remove("hidden");
  $("#editNoteForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await api(`/api/notes/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values)
      });
      $("#previewModal").classList.add("hidden");
      toast("Note updated. The previous details are in version history.");
      await loadNotes();
      await loadDashboard();
    } catch (error) {
      button.disabled = false;
      toast(error.message, true);
    }
  });
}

async function shareNote(id) {
  const email = window.prompt("Share this note with the student's email address:");
  if (email === null) return;
  const permission = window.prompt("Permission: enter view or edit.", "view");
  if (permission === null) return;
  if (!["view", "edit"].includes(permission.trim().toLowerCase())) return toast("Choose view or edit permission.", true);
  try {
    await api(`/api/notes/${id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, permission: permission.trim().toLowerCase() })
    });
    toast("Note shared.");
  } catch (error) { toast(error.message, true); }
}

function createNoteReminder(id, title) {
  pendingReminderId = id;
  page("reminders");
  $("#reminderTitle").value = `Study: ${title}`;
}

async function loadReminderNotes() {
  try {
    const result = await api("/api/notes");
    reminderNotes = result.notes;
    $("#reminderNote").innerHTML = '<option value="">No linked note</option>' + reminderNotes.map((note) =>
      `<option value="${note.id}">${esc(note.title)}</option>`
    ).join("");
    $("#reminderNote").value = pendingReminderId;
    pendingReminderId = "";
  } catch (error) { toast(error.message, true); }
}

async function loadReminders() {
  try {
    const result = await api("/api/reminders");
    $("#remindersList").innerHTML = result.reminders.length ? result.reminders.map((reminder) =>
      `<article class="reminder-card ${reminder.completed ? "completed" : ""}">
        <div><strong>${esc(reminder.title)}</strong><span>${dateTime(reminder.remind_at)}</span></div>
        <button class="secondary" data-action="complete-reminder" data-reminder-id="${reminder.id}" data-completed="${reminder.completed}">
          ${reminder.completed ? "Reopen" : "Mark complete"}
        </button>
      </article>`
    ).join("") : '<div class="subject-card"><strong>No reminders yet</strong><span>Add a deadline or study session above.</span></div>';
  } catch (error) { toast(error.message, true); }
}

$("#reminderForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: $("#reminderTitle").value.trim(),
        remindAt: $("#reminderAt").value,
        noteId: $("#reminderNote").value
      })
    });
    event.target.reset();
    toast("Reminder added.");
    await loadReminders();
  } catch (error) { toast(error.message, true); }
});

$("#closeModal").addEventListener("click", () => $("#previewModal").classList.add("hidden"));
$("#previewModal").addEventListener("click", (event) => {
  if (event.target.id === "previewModal") $("#previewModal").classList.add("hidden");
});

$("#noteFile").addEventListener("change", () => {
  const file = $("#noteFile").files[0];
  $("#selectedFile").classList.toggle("hidden", !file);
  if (file) $("#selectedFile").textContent = `${file.name} • ${bytes(file.size)}`;
});

const dropZone = $("#dropZone");
dropZone.addEventListener("dragover", (event) => {
  event.preventDefault();
  dropZone.classList.add("dragging");
});
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragging"));
dropZone.addEventListener("drop", (event) => {
  event.preventDefault();
  dropZone.classList.remove("dragging");
  const [file] = event.dataTransfer.files;
  if (!file) return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  $("#noteFile").files = transfer.files;
  $("#noteFile").dispatchEvent(new Event("change"));
});

$("#uploadForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = $("#noteFile").files[0];
  if (!file) return toast("Select a file.", true);
  try {
    const formData = new FormData();
    for (const [name, selector] of [
      ["title", "#noteTitle"], ["subject", "#noteSubject"], ["semester", "#noteSemester"],
      ["branch", "#noteBranch"], ["description", "#noteDescription"], ["category", "#noteCategory"],
      ["tags", "#noteTags"], ["visibility", "#noteVisibility"]
    ]) formData.append(name, $(selector).value.trim());
    formData.append("file", file);
    await api("/api/notes", { method: "POST", body: formData });
    event.target.reset();
    $("#selectedFile").classList.add("hidden");
    toast("Published to the notes library.");
    page("browse");
    await loadDashboard();
  } catch (error) { toast(error.message, true); }
});

let filterTimer;
["searchInput", "subjectFilter", "categoryFilter", "semesterFilter", "branchFilter"].forEach((id) => {
  document.getElementById(id).addEventListener("input", () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(loadNotes, 220);
  });
});
$("#clearFilters").addEventListener("click", () => {
  ["searchInput", "subjectFilter", "categoryFilter", "semesterFilter", "branchFilter"]
    .forEach((id) => document.getElementById(id).value = "");
  loadNotes();
});

document.addEventListener("click", async (event) => {
  const subjectCard = event.target.closest('[data-action="browse-subject"]');
  if (subjectCard) {
    $("#subjectFilter").value = subjectCard.dataset.subject;
    $("#semesterFilter").value = subjectCard.dataset.semester;
    return page("browse");
  }
  const semesterCard = event.target.closest('[data-action="browse-semester"]');
  if (semesterCard) {
    $("#semesterFilter").value = semesterCard.dataset.semester;
    return page("browse");
  }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, noteId, title } = button.dataset;
  try {
    switch (action) {
      case "preview": previewNote(noteId, button.dataset.mimeType, title); break;
      case "download": window.location.href = `/api/notes/${noteId}/download`; break;
      case "favorite": await favoriteNote(noteId); break;
      case "archive": await archiveNote(noteId); break;
      case "edit": editNote(noteId); break;
      case "share": await shareNote(noteId); break;
      case "history": await openHistory(noteId, title, button.dataset.canRestore === "true"); break;
      case "remind": createNoteReminder(noteId, title); break;
      case "restore-version": {
        await api(`/api/notes/${noteId}/versions/${button.dataset.versionId}/restore`, { method: "POST" });
        $("#previewModal").classList.add("hidden");
        toast("Version restored.");
        await loadNotes();
        await loadDashboard();
        break;
      }
      case "complete-reminder": {
        await api(`/api/reminders/${button.dataset.reminderId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ completed: button.dataset.completed !== "true" })
        });
        await loadReminders();
        break;
      }
      case "delete-user":
        if (window.confirm("Delete this student and their notes?")) {
          await api(`/api/admin/users/${button.dataset.userId}`, { method: "DELETE" });
          toast("Student deleted.");
          await loadAdminUsers();
          await loadAdminStats();
        }
        break;
      case "delete-admin-note":
        if (window.confirm("Delete this note permanently?")) {
          await api(`/api/admin/notes/${button.dataset.noteId}`, { method: "DELETE" });
          toast("Note deleted.");
          await loadAdminNotes();
          await loadAdminStats();
        }
        break;
    }
  } catch (error) { toast(error.message, true); }
});

$$(".admin-nav").forEach((button) => button.addEventListener("click", () => adminPage(button.dataset.adminPage)));

function adminPage(name) {
  $$(".admin-page").forEach((section) => section.classList.add("hidden"));
  $(`#admin-${name}`).classList.remove("hidden");
  $$(".admin-nav").forEach((button) => button.classList.toggle("active", button.dataset.adminPage === name));
  $("#adminPageTitle").textContent = name[0].toUpperCase() + name.slice(1);
  if (name === "users") loadAdminUsers();
  if (name === "notes") loadAdminNotes();
}

async function loadAdminStats() {
  try {
    const result = await api("/api/admin/stats");
    $("#adminUsers").textContent = result.users;
    $("#adminNotes").textContent = result.notes;
    $("#adminDownloads").textContent = result.downloads;
    $("#adminStorage").textContent = bytes(result.storageBytes);
    $("#adminCategories").innerHTML = result.categories.length ? result.categories.map((item) =>
      `<div class="subject-card"><strong>${esc(item.category)}</strong><span>${item.count} notes</span></div>`
    ).join("") : '<div class="subject-card"><strong>No notes yet</strong></div>';
    $("#adminActivity").innerHTML = result.activity.length ? result.activity.map((item) =>
      `<div class="subject-card"><strong>${esc(item.action.replaceAll("_", " "))}</strong><span>${item.count} events</span></div>`
    ).join("") : '<div class="subject-card"><strong>No activity recorded</strong></div>';
  } catch (error) { toast(error.message, true); }
}

async function loadAdminUsers() {
  try {
    const result = await api("/api/admin/users");
    $("#usersTable").innerHTML = result.users.map((user) =>
      `<tr><td><b>${esc(user.name)}</b></td><td>${esc(user.email)}</td><td>${esc(user.branch || "—")}</td>
      <td>${esc(user.semester || "—")}</td><td>${user.notes_count}</td><td>${date(user.created_at)}</td>
      <td><button data-action="delete-user" data-user-id="${user.id}">Delete</button></td></tr>`
    ).join("");
  } catch (error) { toast(error.message, true); }
}

async function loadAdminNotes() {
  try {
    const result = await api("/api/admin/notes");
    $("#adminNotesTable").innerHTML = result.notes.map((note) =>
      `<tr><td><b>${esc(note.title)}</b></td><td>${esc(note.subject)}</td>
      <td>${esc(note.uploader_name)}<br>${esc(note.uploader_email)}</td><td>${esc(note.original_name)}</td>
      <td>${note.downloads}</td><td><button data-action="delete-admin-note" data-note-id="${note.id}">Delete</button></td></tr>`
    ).join("");
  } catch (error) { toast(error.message, true); }
}

async function boot() {
  try {
    const result = await api("/api/auth/me");
    if (result.authenticated && result.admin) return showAdmin();
    if (result.authenticated && result.user) {
      currentUser = result.user;
      return showStudent();
    }
  } catch (error) { toast(error.message, true); }
  showAuth();
}

boot();
