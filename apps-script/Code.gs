/**
 * ตัวกลางเก็บไฟล์หลักฐานลง Google Drive
 * ระบบนำเสนอหลักฐานการนิเทศ ติดตาม ตรวจสอบ ประเมินผล — ครูซอสสอนสังคม
 *
 * วิธีติดตั้ง (ทำครั้งเดียว ดูละเอียดใน README.md หัวข้อ "เก็บไฟล์ใน Google Drive"):
 *  1) เข้า https://script.google.com ด้วยบัญชี Google ที่จะเก็บไฟล์ → New project
 *  2) ลบโค้ดเดิม วางไฟล์นี้ทั้งไฟล์ แล้วแก้ 4 ค่าด้านล่างให้ตรงกับ config.js
 *  3) Deploy → New deployment → Web app
 *       Execute as: Me   ·   Who has access: Anyone
 *     กด Authorize (อนุญาตให้เข้าถึง Drive) → คัดลอก Web app URL
 *  4) วาง URL ใน config.js ช่อง driveScriptUrl
 *  แก้โค้ดภายหลัง: Deploy → Manage deployments → ✎ → Version: New version → Deploy (URL เดิม)
 */

// ===== แก้ 4 ค่านี้ =====
const API_KEY = "";            // = firebase.apiKey ใน config.js
const PROJECT_ID = "";         // = firebase.projectId ใน config.js
const ADMINS = ["admin@bangpoon.school"];   // ผู้ดูแลระบบ = ชื่อผู้ใช้ + "@" + accountDomain
const ROOT_FOLDER_NAME = "ระบบนำเสนอหลักฐาน โรงเรียนวัดบางปูน";
// ========================

function doGet() {
  return json({ ok: true, msg: "ตัวกลาง Google Drive ทำงานปกติ" });
}

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const user = verifyUser(req.idToken);
    if (req.action === "usage") return json(Object.assign({ ok: true }, usage()));
    if (!/^s\d+-\d+-\d+$/.test(req.evId || "")) throw new Error("รหัสหลักฐานไม่ถูกต้อง");
    if (!/^\d{4}$/.test(req.year || "")) throw new Error("ปีงบประมาณไม่ถูกต้อง");
    checkPermission(user, req.year, req.evId);
    if (req.action === "upload") return json(upload(req, user));
    if (req.action === "delete") return json(remove(req));
    throw new Error("ไม่รู้จักคำสั่ง");
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  }
}

/* ---------- ตรวจว่าเป็นผู้ใช้ที่เข้าสู่ระบบเว็บจริง ---------- */
function verifyUser(idToken) {
  if (!idToken) throw new Error("กรุณาเข้าสู่ระบบ");
  const r = UrlFetchApp.fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + API_KEY, {
    method: "post", contentType: "application/json", payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true
  });
  const d = JSON.parse(r.getContentText());
  if (!d.users || !d.users.length) throw new Error("การเข้าสู่ระบบหมดอายุ กรุณาเข้าสู่ระบบใหม่");
  return { email: String(d.users[0].email || "").toLowerCase(), token: idToken };
}

/* ---------- ตรวจสิทธิ์: ผู้ดูแล หรือครูที่รับผิดชอบส่วนนั้น (ปีปัจจุบัน) ---------- */
function checkPermission(user, year, evId) {
  if (ADMINS.indexOf(user.email) >= 0) return;
  const base = "https://firestore.googleapis.com/v1/projects/" + PROJECT_ID + "/databases/(default)/documents/";
  const u = UrlFetchApp.fetch(base + "users/" + encodeURIComponent(user.email), {
    headers: { Authorization: "Bearer " + user.token }, muteHttpExceptions: true
  });
  if (u.getResponseCode() !== 200) throw new Error("บัญชีนี้ยังไม่ได้รับสิทธิ์");
  const f = JSON.parse(u.getContentText()).fields || {};
  const scopes = ((f.scopes && f.scopes.arrayValue && f.scopes.arrayValue.values) || []).map(function (v) { return v.stringValue; });
  const p = evId.split("-");
  if (scopes.indexOf(p[0]) < 0 && scopes.indexOf(p[0] + "-" + p[1]) < 0) throw new Error("ไม่มีสิทธิ์แก้ไขรายการนี้");
  const m = UrlFetchApp.fetch(base + "meta/settings", { muteHttpExceptions: true });
  const cur = m.getResponseCode() === 200 ? ((JSON.parse(m.getContentText()).fields || {}).currentYear || {}).stringValue : "";
  if (cur && cur !== year) throw new Error("ปีงบประมาณนี้เป็นข้อมูลย้อนหลัง แก้ไขไม่ได้");
}

/* ---------- โฟลเดอร์: ราก / ปีงบประมาณ / ด้าน ---------- */
function child(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function rootFolder() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty("ROOT_ID");
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  const f = child(DriveApp.getRootFolder(), ROOT_FOLDER_NAME);
  props.setProperty("ROOT_ID", f.getId());
  return f;
}

function upload(req, user) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let folder;
  try {
    const yearF = child(rootFolder(), "ปีงบประมาณ " + req.year);
    folder = child(yearF, String(req.sec || req.evId.split("-")[0]).slice(0, 120));
  } finally { lock.releaseLock(); }
  const mime = req.mime === "application/pdf" ? "application/pdf" : "image/jpeg";
  const name = (req.evId + " " + String(req.name || "file")).slice(0, 200);
  const blob = Utilities.newBlob(Utilities.base64Decode(req.data), mime, name);
  const file = folder.createFile(blob);
  file.setDescription(req.evId + " | " + (req.item || "") + " | อัปโหลดโดย " + user.email);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { ok: true, id: file.getId(), size: file.getSize() };
}

function remove(req) {
  const file = DriveApp.getFileById(req.fileId);
  // ลบได้เฉพาะไฟล์ของรายการหลักฐานนั้นเท่านั้น
  if (String(file.getDescription() || "").indexOf(req.evId + " |") !== 0) throw new Error("ไฟล์นี้ไม่ใช่ของรายการนี้");
  file.setTrashed(true);   // ไปอยู่ในถังขยะ กู้คืนได้ 30 วัน
  return { ok: true };
}

function usage() {
  return { used: DriveApp.getStorageUsed(), limit: DriveApp.getStorageLimit(), folderUrl: rootFolder().getUrl() };
}

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
