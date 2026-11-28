require("dotenv").config();

const express = require("express");
const session = require("express-session");
const Database = require("better-sqlite3");
const { Pool } = require("pg");
const { createClient } = require("@supabase/supabase-js");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const MAX_FILE_SIZE_MB = Number(process.env.MAX_FILE_SIZE_MB || 25);
const MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024;

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const UPLOAD_DIR = path.join(ROOT, "uploads");
const SQLITE_PATH = process.env.SQLITE_PATH ? path.resolve(process.env.SQLITE_PATH) : path.join(DATA_DIR, "notes.db");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const productionDb = Boolean(process.env.DATABASE_URL);
let sqlite = null;
let pgPool = null;

if (productionDb) {
  pgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined
  });
} else {
  sqlite = new Database(SQLITE_PATH);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      roll_no TEXT, branch TEXT, semester TEXT,
      password_hash TEXT,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS subjects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL, code TEXT, branch TEXT, semester TEXT,
      UNIQUE(name, branch, semester)
    );
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      subject_id INTEGER,
      title TEXT NOT NULL, subject TEXT NOT NULL, semester TEXT, branch TEXT,
      description TEXT, original_name TEXT NOT NULL, storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL, file_size INTEGER NOT NULL, downloads INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(subject_id) REFERENCES subjects(id) ON DELETE SET NULL
    );
    CREATE TABLE IF NOT EXISTS favorites (
      user_id INTEGER NOT NULL, note_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(user_id, note_id)
    );
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, note_id INTEGER,
      title TEXT NOT NULL, remind_at TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS note_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, note_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      title TEXT NOT NULL, description TEXT, category TEXT, tags TEXT, subject TEXT, semester TEXT, visibility TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS note_shares (
      note_id INTEGER NOT NULL, shared_by INTEGER NOT NULL, shared_with TEXT NOT NULL,
      permission TEXT NOT NULL DEFAULT 'view', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(note_id, shared_with)
    );
    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT NOT NULL,
      note_id INTEGER, metadata TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  for (const statement of [
    "ALTER TABLE users ADD COLUMN password_hash TEXT",
    "ALTER TABLE notes ADD COLUMN category TEXT NOT NULL DEFAULT 'study-material'",
    "ALTER TABLE notes ADD COLUMN branch TEXT",
    "ALTER TABLE notes ADD COLUMN tags TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE notes ADD COLUMN visibility TEXT NOT NULL DEFAULT 'class'",
    "ALTER TABLE notes ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE note_versions ADD COLUMN subject TEXT",
    "ALTER TABLE note_versions ADD COLUMN semester TEXT",
    "ALTER TABLE note_versions ADD COLUMN visibility TEXT"
  ]) {
    try { sqlite.exec(statement); } catch (e) {
      if (!String(e.message).includes("duplicate column")) throw e;
    }
  }
  const seed = [
    ["Data Structures & Algorithms","CSE-301","CSE","3rd Semester"],
    ["Object Oriented Programming","CSE-302","CSE","3rd Semester"],
    ["Database Management Systems","CSE-401","CSE","4th Semester"],
    ["Computer Networks","CSE-402","CSE","4th Semester"],
    ["Operating Systems","CSE-403","CSE","4th Semester"],
    ["Microprocessors","CSE-304","CSE","3rd Semester"],
    ["Cyber Security","CSE-405","CSE","5th Semester"],
    ["Engineering Mathematics","MATH-101","All","1st Semester"],
    ["Engineering Physics","PHY-101","All","1st Semester"],
    ["Engineering Chemistry","CHEM-101","All","1st Semester"]
  ];
  for (const s of seed) sqlite.prepare(
    "INSERT OR IGNORE INTO subjects(name,code,branch,semester) VALUES(?,?,?,?)"
  ).run(...s);
}

function configured(value, placeholders = []) {
  const text = String(value || "").trim();
  return Boolean(text) && !placeholders.includes(text) && !placeholders.some((placeholder) => text.includes(placeholder));
}

const supabase = configured(process.env.SUPABASE_URL, ["YOUR_PROJECT.supabase.co"]) &&
  configured(process.env.SUPABASE_SERVICE_ROLE_KEY, ["YOUR_SERVER_ONLY_SERVICE_ROLE_KEY"])
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
  : null;

async function all(sql, params = []) {
  if (productionDb) {
    const r = await pgPool.query(sql.replace(/\?/g, () => `$${params._i = (params._i || 0) + 1}`), params);
    delete params._i;
    return r.rows;
  }
  return sqlite.prepare(sql).all(...params);
}

async function get(sql, params = []) {
  if (productionDb) {
    const r = await pgPool.query(sql.replace(/\?/g, () => `$${params._i = (params._i || 0) + 1}`), params);
    delete params._i;
    return r.rows[0];
  }
  return sqlite.prepare(sql).get(...params);
}

async function run(sql, params = []) {
  if (productionDb) {
    const r = await pgPool.query(sql.replace(/\?/g, () => `$${params._i = (params._i || 0) + 1}`), params);
    delete params._i;
    return { rowCount: r.rowCount, rows: r.rows };
  }
  const info = sqlite.prepare(sql).run(...params);
  return { rowCount: info.changes, lastInsertRowid: info.lastInsertRowid, rows: [] };
}

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
app.use(session({
  secret: process.env.SESSION_SECRET || "dev-only-change-me",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));
app.use(express.static(path.join(ROOT, "public")));

const allowedTypes = new Set([
  "application/pdf","image/jpeg","image/png","image/webp","image/gif","text/plain",
  "application/msword","application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint","application/vnd.openxmlformats-officedocument.presentationml.presentation"
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => cb(null, crypto.randomBytes(18).toString("hex") + path.extname(file.originalname).toLowerCase())
  }),
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (_req, file, cb) => allowedTypes.has(file.mimetype) ? cb(null, true) : cb(new Error("File type is not allowed."))
});

function emailOk(email) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
  const domain = String(process.env.ALLOWED_EMAIL_DOMAIN || "").trim().toLowerCase();
  return !domain || email.endsWith("@" + domain);
}
function cleanEmail(e) { return String(e || "").trim().toLowerCase(); }
function requireStudent(req,res,next) {
  if (!req.session.userId || req.session.admin) return res.status(401).json({error:"Student login required."});
  next();
}
function requireAdmin(req,res,next) {
  if (!req.session.admin) return res.status(401).json({error:"Admin login required."});
  next();
}
const noteAccess = `(n.user_id=viewer.id OR n.visibility='public' OR
  (n.visibility='class' AND COALESCE(NULLIF(n.branch,''),u.branch)=viewer.branch
    AND (n.semester IS NULL OR n.semester='' OR n.semester=viewer.semester))
  OR EXISTS (SELECT 1 FROM note_shares ns WHERE ns.note_id=n.id AND LOWER(ns.shared_with)=LOWER(viewer.email)))`;
async function getAccessibleNote(noteId, userId) {
  return get(`SELECT n.*,u.branch uploader_branch,viewer.branch viewer_branch,
      viewer.semester viewer_semester,viewer.email viewer_email
    FROM notes n
    JOIN users u ON u.id=n.user_id
    JOIN users viewer ON viewer.id=?
    WHERE n.id=? AND ${noteAccess}`, [userId,noteId]);
}
async function userCanEditNote(noteId, userId) {
  const owner = await get("SELECT id FROM notes WHERE id=? AND user_id=?", [noteId,userId]);
  if (owner) return true;
  const user = await get("SELECT email FROM users WHERE id=?", [userId]);
  if (!user) return false;
  const share = await get("SELECT 1 FROM note_shares WHERE note_id=? AND LOWER(shared_with)=LOWER(?) AND permission='edit'", [noteId,user.email]);
  return Boolean(share);
}
async function removeNote(note) {
  await deleteStorage(note.storage_path);
  for (const table of ["favorites","reminders","note_versions","note_shares"]) {
    await run(`DELETE FROM ${table} WHERE note_id=?`, [note.id]);
  }
  await run("DELETE FROM notes WHERE id=?", [note.id]);
}
function publicNote(r, uid) {
  return {
    id:r.id,title:r.title,subject:r.subject,semester:r.semester,description:r.description,
    branch:r.branch||r.uploader_branch||"",
    original_name:r.original_name,mime_type:r.mime_type,file_size:Number(r.file_size || 0),
    downloads:r.downloads,uploader_name:r.uploader_name,uploader_email:r.uploader_email,
    created_at:r.created_at,category:r.category||"study-material",tags:r.tags||"",
    visibility:r.visibility||"class",archived:Boolean(r.archived),
    is_favorite:Boolean(r.is_favorite),is_mine:String(r.user_id)===String(uid),can_edit:Boolean(r.can_edit)
  };
}
function logActivity(userId, action, noteId = null, metadata = {}) {
  return run("INSERT INTO activity_logs(user_id,action,note_id,metadata) VALUES(?,?,?,?)",
    [userId || null, action, noteId, JSON.stringify(metadata)]);
}
function storageEnabled() { return Boolean(supabase); }

app.get("/api/config", (_req,res) => res.json({
  college: "Sant Longowal Institute of Engineering & Technology",
  shortName: "SLIET",
  location: "Longowal, Sangrur, Punjab",
  productionDb,
  cloudStorage: storageEnabled()
}));

app.post("/api/auth/register", async (req,res) => {
  try {
    const name=String(req.body.name||"").trim(), email=cleanEmail(req.body.email);
    const password=String(req.body.password||"");
    const roll=String(req.body.rollNo||"").trim(), branch=String(req.body.branch||"").trim(), semester=String(req.body.semester||"").trim();
    if(name.length<2) return res.status(400).json({error:"Enter your full name."});
    if(!emailOk(email)) return res.status(400).json({error:"Enter a valid email address"+(process.env.ALLOWED_EMAIL_DOMAIN?` from @${process.env.ALLOWED_EMAIL_DOMAIN}.`:"." )});
    if(password.length<8 || Buffer.byteLength(password,"utf8")>72) return res.status(400).json({error:"Password must be at least 8 characters and no more than 72 bytes."});
    let u=await get("SELECT * FROM users WHERE email = ?",[email]);
    if(u && u.verified) return res.status(409).json({error:"Account already exists. Use Student Login."});
    const passwordHash=bcrypt.hashSync(password,12);
    if(u) await run("UPDATE users SET name=?,roll_no=?,branch=?,semester=?,password_hash=?,verified=? WHERE id=?",
      [name,roll,branch,semester,passwordHash,productionDb?true:1,u.id]);
    else await run("INSERT INTO users(name,email,roll_no,branch,semester,password_hash,verified) VALUES(?,?,?,?,?,?,?)",
      [name,email,roll,branch,semester,passwordHash,productionDb?true:1]);
    u=await get("SELECT * FROM users WHERE email=?",[email]);
    req.session.userId=u.id; req.session.admin=false;
    res.json({ok:true,user:{id:u.id,name:u.name,email:u.email,rollNo:u.roll_no,branch:u.branch,semester:u.semester,createdAt:u.created_at}});
  } catch(e) {
    console.error(e);
    res.status(500).json({error:"Could not create your account."});
  }
});

app.post("/api/auth/login",async(req,res)=>{
  const email=cleanEmail(req.body.email), password=String(req.body.password||"");
  if(!emailOk(email)||!password||Buffer.byteLength(password,"utf8")>72)return res.status(400).json({error:"Enter your email and a valid password."});
  const user=await get("SELECT * FROM users WHERE email=?",[email]);
  if(!user||!user.verified||!user.password_hash||!bcrypt.compareSync(password,user.password_hash))
    return res.status(401).json({error:"Invalid email or password."});
  req.session.userId=user.id; req.session.admin=false;
  res.json({ok:true,user:{id:user.id,name:user.name,email:user.email,rollNo:user.roll_no,branch:user.branch,semester:user.semester,createdAt:user.created_at}});
});

app.post("/api/auth/admin-login",(req,res)=>{
  const email=cleanEmail(req.body.email), password=String(req.body.password||"");
  if(email!==cleanEmail(process.env.ADMIN_EMAIL||"") || password!==(process.env.ADMIN_PASSWORD||""))
    return res.status(401).json({error:"Invalid admin credentials."});
  req.session.admin=true; req.session.userId=null; res.json({ok:true});
});
app.post("/api/auth/logout",(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get("/api/auth/me", async (req,res)=>{
  if(req.session.admin) return res.json({authenticated:true,admin:true});
  if(!req.session.userId) return res.json({authenticated:false});
  const u=await get("SELECT id,name,email,roll_no,branch,semester,created_at FROM users WHERE id=?",[req.session.userId]);
  if(!u) return res.json({authenticated:false});
  res.json({authenticated:true,admin:false,user:{id:u.id,name:u.name,email:u.email,rollNo:u.roll_no,branch:u.branch,semester:u.semester,createdAt:u.created_at}});
});

app.get("/api/subjects",requireStudent,async(req,res)=>{
  const branch=String(req.query.branch||"").trim(), semester=String(req.query.semester||"").trim();
  let sql="SELECT * FROM subjects WHERE 1=1", p=[];
  if(semester){sql+=" AND semester=?";p.push(semester);}
  if(branch){sql+=" AND (branch=? OR branch='All')";p.push(branch);}
  sql+=" ORDER BY semester,name";
  res.json({subjects:await all(sql,p)});
});
app.get("/api/notes",requireStudent,async(req,res)=>{
  const q=String(req.query.q||"").trim(), subject=String(req.query.subject||"").trim(), semester=String(req.query.semester||"").trim(), branch=String(req.query.branch||"").trim();
  let sql=`SELECT n.*,u.name uploader_name,u.email uploader_email,u.branch uploader_branch,
           CASE WHEN f.user_id IS NULL THEN 0 ELSE 1 END is_favorite,
           CASE WHEN n.user_id=viewer.id OR EXISTS (SELECT 1 FROM note_shares es
             WHERE es.note_id=n.id AND LOWER(es.shared_with)=LOWER(viewer.email) AND es.permission='edit')
             THEN 1 ELSE 0 END can_edit
           FROM notes n JOIN users u ON u.id=n.user_id
           JOIN users viewer ON viewer.id=?
           LEFT JOIN favorites f ON f.note_id=n.id AND f.user_id=viewer.id
           WHERE ${noteAccess}`, p=[req.session.userId];
  if(q){sql+=" AND (n.title LIKE ? OR n.subject LIKE ? OR n.description LIKE ? OR n.tags LIKE ? OR u.name LIKE ?)";const x=`%${q}%`;p.push(x,x,x,x,x);}
  if(subject){sql+=" AND n.subject=?";p.push(subject);}
  if(semester){sql+=" AND n.semester=?";p.push(semester);}
  if(branch){sql+=" AND COALESCE(NULLIF(n.branch,''),u.branch)=?";p.push(branch);}
  if(req.query.category){sql+=" AND n.category=?";p.push(String(req.query.category));}
  if(req.query.tag){sql+=" AND n.tags LIKE ?";p.push(`%${String(req.query.tag)}%`);}
  if(req.query.favorites==="1") sql+=" AND f.user_id IS NOT NULL";
  if(req.query.shared==="1") sql+=" AND EXISTS (SELECT 1 FROM note_shares ns WHERE ns.note_id=n.id AND LOWER(ns.shared_with)=LOWER(viewer.email))";
  if(req.query.archived==="1") sql+=" AND n.user_id=viewer.id AND n.archived="+(productionDb?"true":"1");
  else sql+=" AND n.archived="+(productionDb?"false":"0");
  sql+=" ORDER BY "+(req.query.sort==="oldest"?"n.id ASC":"n.id DESC");
  const rows=await all(sql,p); res.json({notes:rows.map(x=>publicNote(x,req.session.userId))});
});

app.get("/api/dashboard",requireStudent,async(req,res)=>{
  const my=await get("SELECT COUNT(*) count FROM notes WHERE user_id=?",[req.session.userId]);
  const dl=await get("SELECT COALESCE(SUM(downloads),0) count FROM notes WHERE user_id=?",[req.session.userId]);
  const users=await get("SELECT COUNT(*) count FROM users WHERE verified=?",[productionDb?true:1]);
  const notes=await get(`SELECT COUNT(*) count FROM notes n JOIN users u ON u.id=n.user_id JOIN users viewer ON viewer.id=?
    WHERE ${noteAccess} AND n.archived=${productionDb?"false":"0"}`,[req.session.userId]);
  const recent=await all(`SELECT n.*,u.name uploader_name,u.email uploader_email,u.branch uploader_branch,
      CASE WHEN f.user_id IS NULL THEN 0 ELSE 1 END is_favorite,
      CASE WHEN n.user_id=viewer.id OR EXISTS (SELECT 1 FROM note_shares es
        WHERE es.note_id=n.id AND LOWER(es.shared_with)=LOWER(viewer.email) AND es.permission='edit')
        THEN 1 ELSE 0 END can_edit
    FROM notes n JOIN users u ON u.id=n.user_id JOIN users viewer ON viewer.id=?
    LEFT JOIN favorites f ON f.note_id=n.id AND f.user_id=viewer.id
    WHERE ${noteAccess} AND n.archived=${productionDb?"false":"0"} ORDER BY n.id DESC LIMIT 6`,[req.session.userId]);
  res.json({totalNotes:Number(my.count),myDownloads:Number(dl.count),totalStudents:Number(users.count),totalAllNotes:Number(notes.count),recent:recent.map(x=>publicNote(x,req.session.userId))});
});

app.post("/api/notes",requireStudent,upload.single("file"),async(req,res)=>{
  let file=req.file;
  let cloudStoragePath=null;
  try{
    if(!file) return res.status(400).json({error:"Please select a file."});
    const title=String(req.body.title||"").trim(), subject=String(req.body.subject||"").trim();
    const semester=String(req.body.semester||"").trim(), description=String(req.body.description||"").trim();
    const branch=String(req.body.branch||"").trim();
    const category=String(req.body.category||"study-material").trim();
    const tags=String(req.body.tags||"").trim();
    const visibility=String(req.body.visibility||"class").trim();
    if(!title||!subject){fs.unlinkSync(file.path);return res.status(400).json({error:"Title and subject are required."});}
    if(!["private","class","public"].includes(visibility)){fs.unlinkSync(file.path);return res.status(400).json({error:"Choose a valid visibility."});}

    let storagePath=file.filename;
    if(storageEnabled()){
      storagePath=`${req.session.userId}/${Date.now()}-${crypto.randomBytes(8).toString("hex")}${path.extname(file.originalname).toLowerCase()}`;
      cloudStoragePath=storagePath;
      const body=fs.readFileSync(file.path);
      const {error}=await supabase.storage.from(process.env.SUPABASE_BUCKET||"notes").upload(storagePath,body,{
        contentType:file.mimetype,upsert:false,cacheControl:"3600"
      });

      if(error) throw new Error("Cloud upload failed: "+error.message);
      fs.unlinkSync(file.path);
    }

    let subjectRow=await get("SELECT id FROM subjects WHERE name=? AND semester=? AND (branch=? OR branch='All') LIMIT 1",[subject,semester,branch]);
    const subjectId=subjectRow?.id || null;
    if(productionDb){
      const r=await pgPool.query(
        `INSERT INTO notes(user_id,subject_id,title,subject,semester,branch,description,original_name,storage_path,mime_type,file_size,category,tags,visibility)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [req.session.userId,subjectId,title,subject,semester,branch,description,file.originalname,storagePath,file.mimetype,file.size,category,tags,visibility]
      );
      await logActivity(req.session.userId,"note_created",r.rows[0].id,{category});
      return res.json({ok:true,id:r.rows[0].id});
    }
    const r=await run("INSERT INTO notes(user_id,subject_id,title,subject,semester,branch,description,original_name,storage_path,mime_type,file_size,category,tags,visibility) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [req.session.userId,subjectId,title,subject,semester,branch,description,file.originalname,storagePath,file.mimetype,file.size,category,tags,visibility]);
    await logActivity(req.session.userId,"note_created",r.lastInsertRowid,{category});
    res.json({ok:true,id:r.lastInsertRowid});
  }catch(e){
    if(file?.path&&fs.existsSync(file.path)) fs.unlinkSync(file.path);
    if(cloudStoragePath) await deleteStorage(cloudStoragePath).catch((cleanupError)=>console.error(cleanupError));
    console.error(e); res.status(500).json({error:e.message||"Upload failed."});
  }
});

app.post("/api/notes/:id/favorite",requireStudent,async(req,res)=>{
  const note=await getAccessibleNote(req.params.id,req.session.userId);
  if(!note)return res.status(404).json({error:"Note not found."});
  const existing=await get("SELECT 1 FROM favorites WHERE user_id=? AND note_id=?",[req.session.userId,note.id]);
  if(existing) await run("DELETE FROM favorites WHERE user_id=? AND note_id=?",[req.session.userId,note.id]);
  else await run("INSERT INTO favorites(user_id,note_id) VALUES(?,?)",[req.session.userId,note.id]);
  await logActivity(req.session.userId,existing?"favorite_removed":"favorite_added",note.id);
  res.json({ok:true,favorite:!existing});
});
app.get("/api/reminders",requireStudent,async(req,res)=>{
  res.json({reminders:await all("SELECT * FROM reminders WHERE user_id=? ORDER BY completed,remind_at",[req.session.userId])});
});
app.post("/api/reminders",requireStudent,async(req,res)=>{
  const title=String(req.body.title||"").trim(), remindAt=String(req.body.remindAt||"").trim();
  const noteId=String(req.body.noteId||"").trim();
  if(!title||!remindAt||Number.isNaN(Date.parse(remindAt)))return res.status(400).json({error:"Enter a reminder title and a valid date and time."});
  if(noteId&&!await getAccessibleNote(noteId,req.session.userId))return res.status(404).json({error:"Note not found."});
  const r=await run("INSERT INTO reminders(user_id,note_id,title,remind_at) VALUES(?,?,?,?)",
    [req.session.userId,noteId||null,title,remindAt]);
  res.json({ok:true,id:r.lastInsertRowid});
});
app.patch("/api/reminders/:id",requireStudent,async(req,res)=>{
  const result=await run("UPDATE reminders SET completed=? WHERE id=? AND user_id=?",
    [productionDb?Boolean(req.body.completed):(req.body.completed?1:0),req.params.id,req.session.userId]);
  if(!result.rowCount)return res.status(404).json({error:"Reminder not found."});
  res.json({ok:true});
});
app.post("/api/notes/:id/archive",requireStudent,async(req,res)=>{
  const n=await get("SELECT * FROM notes WHERE id=? AND user_id=?",[req.params.id,req.session.userId]);
  if(!n)return res.status(404).json({error:"Note not found."});
  const archived=!Boolean(n.archived);
  await run("UPDATE notes SET archived=? WHERE id=?",[productionDb?archived:(archived?1:0),n.id]);
  await logActivity(req.session.userId,archived?"note_archived":"note_restored",n.id);
  res.json({ok:true,archived});
});
app.get("/api/notes/:id/versions",requireStudent,async(req,res)=>{
  const n=await getAccessibleNote(req.params.id,req.session.userId);
  if(!n)return res.status(404).json({error:"Note not found."});
  res.json({versions:await all("SELECT * FROM note_versions WHERE note_id=? ORDER BY id DESC",[n.id])});
});
app.patch("/api/notes/:id",requireStudent,async(req,res)=>{
  const n=await getAccessibleNote(req.params.id,req.session.userId);
  if(!n)return res.status(404).json({error:"Note not found."});
  if(!await userCanEditNote(n.id,req.session.userId))return res.status(403).json({error:"You do not have permission to edit this note."});
  const title=String(req.body.title??n.title).trim();
  const subject=String(req.body.subject??n.subject).trim();
  const description=String(req.body.description??n.description??"").trim();
  const category=String(req.body.category??n.category??"study-material").trim();
  const tags=String(req.body.tags??n.tags??"").trim();
  const semester=String(req.body.semester??n.semester??"").trim();
  const visibility=String(req.body.visibility??n.visibility??"class").trim();
  if(!title||!subject)return res.status(400).json({error:"Title and subject are required."});
  if(!["private","class","public"].includes(visibility))return res.status(400).json({error:"Choose a valid visibility."});
  await run("INSERT INTO note_versions(note_id,user_id,title,description,category,tags,subject,semester,visibility) VALUES(?,?,?,?,?,?,?,?,?)",
    [n.id,req.session.userId,n.title,n.description,n.category,n.tags,n.subject,n.semester,n.visibility]);
  await run("UPDATE notes SET title=?,subject=?,description=?,category=?,tags=?,semester=?,visibility=? WHERE id=?",
    [title,subject,description,category,tags,semester,visibility,n.id]);
  await logActivity(req.session.userId,"note_updated",n.id);
  res.json({ok:true});
});
app.post("/api/notes/:id/versions/:versionId/restore",requireStudent,async(req,res)=>{
  const n=await getAccessibleNote(req.params.id,req.session.userId);
  if(!n)return res.status(404).json({error:"Note not found."});
  if(!await userCanEditNote(n.id,req.session.userId))return res.status(403).json({error:"You do not have permission to edit this note."});
  const version=await get("SELECT * FROM note_versions WHERE id=? AND note_id=?",[req.params.versionId,n.id]);
  if(!version)return res.status(404).json({error:"Version not found."});
  await run("INSERT INTO note_versions(note_id,user_id,title,description,category,tags,subject,semester,visibility) VALUES(?,?,?,?,?,?,?,?,?)",
    [n.id,req.session.userId,n.title,n.description,n.category,n.tags,n.subject,n.semester,n.visibility]);
  await run("UPDATE notes SET title=?,subject=?,description=?,category=?,tags=?,semester=?,visibility=? WHERE id=?",
    [version.title,version.subject||n.subject,version.description,version.category||n.category,version.tags||"",version.semester||"",version.visibility||"class",n.id]);
  await logActivity(req.session.userId,"note_version_restored",n.id,{versionId:version.id});
  res.json({ok:true});
});
app.post("/api/notes/:id/share",requireStudent,async(req,res)=>{
  const n=await get("SELECT * FROM notes WHERE id=? AND user_id=?",[req.params.id,req.session.userId]);
  const sharedWith=cleanEmail(req.body.email);
  const permission=req.body.permission==="edit"?"edit":"view";
  if(!n)return res.status(404).json({error:"Note not found."});
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sharedWith))return res.status(400).json({error:"Enter a valid recipient email."});
  const owner=await get("SELECT email FROM users WHERE id=?",[req.session.userId]);
  if(cleanEmail(owner.email)===sharedWith)return res.status(400).json({error:"You already own this note."});
  if(productionDb)await run("DELETE FROM note_shares WHERE note_id=? AND shared_with=?",[n.id,sharedWith]);
  await run(productionDb
    ? "INSERT INTO note_shares(note_id,shared_by,shared_with,permission) VALUES(?,?,?,?)"
    : "INSERT OR REPLACE INTO note_shares(note_id,shared_by,shared_with,permission) VALUES(?,?,?,?)",
    [n.id,req.session.userId,sharedWith,permission]);
  await logActivity(req.session.userId,"note_shared",n.id,{sharedWith,permission});
  res.json({ok:true});
});
app.get("/api/notes/:id/file",requireStudent,async(req,res)=>{
  const n=await getAccessibleNote(req.params.id,req.session.userId);
  if(!n)return res.status(404).send("Note not found.");
  if(storageEnabled()){
    const {data,error}=await supabase.storage.from(process.env.SUPABASE_BUCKET||"notes").createSignedUrl(n.storage_path,60*10);
    if(error)return res.status(404).send("File unavailable.");
    return res.redirect(data.signedUrl);
  }
  const fp=path.join(UPLOAD_DIR,n.storage_path);
  if(!fs.existsSync(fp))return res.status(404).send("File missing.");
  res.setHeader("Content-Type",n.mime_type); res.sendFile(fp);
});

app.get("/api/notes/:id/download",requireStudent,async(req,res)=>{
  const n=await getAccessibleNote(req.params.id,req.session.userId);
  if(!n)return res.status(404).send("Note not found.");
  if(storageEnabled()){
    const {data,error}=await supabase.storage.from(process.env.SUPABASE_BUCKET||"notes").createSignedUrl(n.storage_path,60*10,{download:n.original_name});
    if(error)return res.status(404).send("File unavailable.");
    await run("UPDATE notes SET downloads=downloads+1 WHERE id=?",[n.id]);
    return res.redirect(data.signedUrl);
  }
  const fp=path.join(UPLOAD_DIR,n.storage_path);
  if(!fs.existsSync(fp))return res.status(404).send("File missing.");
  await run("UPDATE notes SET downloads=downloads+1 WHERE id=?",[n.id]);
  res.download(fp,n.original_name);
});

async function deleteStorage(filePath){
  if(!filePath)return;
  if(storageEnabled()) {
    const {error}=await supabase.storage.from(process.env.SUPABASE_BUCKET||"notes").remove([filePath]);
    if(error)throw new Error("Cloud file deletion failed: "+error.message);
  }
  else {const p=path.join(UPLOAD_DIR,filePath);if(fs.existsSync(p))fs.unlinkSync(p);}
}
app.delete("/api/notes/:id",requireStudent,async(req,res)=>{
  const n=await get("SELECT * FROM notes WHERE id=? AND user_id=?",[req.params.id,req.session.userId]);
  if(!n)return res.status(404).json({error:"Note not found."});
  await removeNote(n); await logActivity(req.session.userId,"note_deleted",n.id); res.json({ok:true});
});

app.get("/api/admin/stats",requireAdmin,async(_req,res)=>{
  const u=await get("SELECT COUNT(*) count FROM users WHERE verified=?",[productionDb?true:1]);
  const n=await get("SELECT COUNT(*) count FROM notes");
  const d=await get("SELECT COALESCE(SUM(downloads),0) count FROM notes");
  const [files,categories,activity]=await Promise.all([
    all("SELECT file_size FROM notes",[]),
    all("SELECT category,COUNT(*) count FROM notes GROUP BY category ORDER BY count DESC",[]),
    all("SELECT action,COUNT(*) count FROM activity_logs GROUP BY action ORDER BY count DESC",[])
  ]);
  res.json({users:Number(u.count),notes:Number(n.count),downloads:Number(d.count),
    storageBytes:files.reduce((sum,file)=>sum+Number(file.file_size||0),0),categories,activity});
});
app.get("/api/admin/users",requireAdmin,async(_req,res)=>{
  const rows=await all(`SELECT u.*,COUNT(n.id) notes_count FROM users u LEFT JOIN notes n ON n.user_id=u.id GROUP BY u.id ORDER BY u.id DESC`);
  res.json({users:rows});
});
app.get("/api/admin/notes",requireAdmin,async(_req,res)=>{
  const rows=await all(`SELECT n.*,u.name uploader_name,u.email uploader_email FROM notes n JOIN users u ON u.id=n.user_id ORDER BY n.id DESC`);
  res.json({notes:rows});
});
app.delete("/api/admin/notes/:id",requireAdmin,async(req,res)=>{
  const n=await get("SELECT * FROM notes WHERE id=?",[req.params.id]); if(!n)return res.status(404).json({error:"Note not found."});
  await removeNote(n); res.json({ok:true});
});
app.delete("/api/admin/users/:id",requireAdmin,async(req,res)=>{
  const notes=await all("SELECT * FROM notes WHERE user_id=?",[req.params.id]);
  for(const note of notes) await removeNote(note);
  for(const table of ["favorites","reminders","note_versions"]) await run(`DELETE FROM ${table} WHERE user_id=?`,[req.params.id]);
  await run("DELETE FROM note_shares WHERE shared_by=?",[req.params.id]);
  await run("DELETE FROM users WHERE id=?",[req.params.id]); res.json({ok:true});
});

app.use((err,_req,res,_next)=>{
  console.error(err);
  if(err instanceof multer.MulterError && err.code==="LIMIT_FILE_SIZE") return res.status(400).json({error:`File is too large. Maximum is ${MAX_FILE_SIZE_MB} MB.`});
  res.status(400).json({error:err.message||"Request failed."});
});

app.listen(PORT,()=>{
  console.log(`SLIET Notes Portal: http://localhost:${PORT}`);
  console.log(`Database: ${productionDb ? "PostgreSQL" : "SQLite development fallback"}`);
  console.log(`Storage: ${storageEnabled() ? "Supabase cloud" : "local uploads/"}`);
});
