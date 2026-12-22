import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import express from "express";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DEFAULT_WEBHOOK_URL =
  "https://api2.cursor.sh/automations/webhook/9a4190a7-ec2d-5db0-8724-42ae18b564cd";
const STATUSES = ["Ny", "Bud skickat", "Köpt", "Avslutad"];
const SESSION_COOKIE = "hb_admin";
const SESSION_TTL_MS = 1000 * 60 * 60 * 12;

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, "handla-bil.db"));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS callbacks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    page TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_token TEXT NOT NULL UNIQUE,
    company_name TEXT NOT NULL,
    contact_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    city TEXT,
    sale_timing TEXT,
    status TEXT NOT NULL DEFAULT 'Ny',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id INTEGER NOT NULL,
    registration_number TEXT NOT NULL,
    mileage INTEGER NOT NULL,
    remaining_debt INTEGER,
    towbar TEXT,
    summer_winter_wheels TEXT,
    vat_leasing TEXT,
    two_keys TEXT,
    service_history TEXT,
    notes TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_cars_submission ON cars(submission_id);
  CREATE INDEX IF NOT EXISTS idx_submissions_created ON submissions(created_at DESC);
`);

function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn("submissions", "city", "TEXT");
ensureColumn("submissions", "sale_timing", "TEXT");
ensureColumn("cars", "two_keys", "TEXT");
ensureColumn("cars", "remaining_debt_vat", "TEXT");
ensureColumn("cars", "service_history", "TEXT");
ensureColumn("cars", "bid_amount", "INTEGER");
ensureColumn("cars", "bid_valid_until", "TEXT");
ensureColumn("cars", "bid_comment", "TEXT");
ensureColumn("cars", "bid_published_at", "TEXT");
ensureColumn("cars", "customer_decision", "TEXT");
ensureColumn("cars", "customer_decision_at", "TEXT");
ensureColumn("cars", "customer_comment", "TEXT");
ensureColumn("cars", "customer_counter_amount", "INTEGER");
ensureColumn("cars", "customer_pickup_date", "TEXT");
ensureColumn("submissions", "case_code", "TEXT");
ensureColumn("submissions", "bid_updated_by", "TEXT");
ensureColumn("submissions", "contact_preference", "TEXT NOT NULL DEFAULT 'email'");
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_case_code ON submissions(case_code)`);

const insertSubmission = db.prepare(`
  INSERT INTO submissions (
    public_token, case_code, company_name, contact_name, email, phone, city, sale_timing,
    contact_preference, status, notes, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Ny', '', ?, ?)
`);
const insertCar = db.prepare(`
  INSERT INTO cars (
    submission_id, registration_number, mileage, remaining_debt, towbar,
    summer_winter_wheels, vat_leasing, two_keys, service_history, notes, sort_order, remaining_debt_vat
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const getSubmissionByToken = db.prepare(`SELECT * FROM submissions WHERE public_token = ?`);
const getSubmissionByCaseCode = db.prepare(`SELECT * FROM submissions WHERE case_code = ?`);
const caseCodeExists = db.prepare(`SELECT id FROM submissions WHERE case_code = ?`);
const setCaseCode = db.prepare(`UPDATE submissions SET case_code = ? WHERE id = ?`);
const getSubmissionById = db.prepare(`SELECT * FROM submissions WHERE id = ?`);
const listCarsForSubmission = db.prepare(`
  SELECT * FROM cars WHERE submission_id = ? ORDER BY sort_order ASC, id ASC
`);
const updateSubmission = db.prepare(`
  UPDATE submissions SET status = ?, notes = ?, updated_at = ? WHERE id = ?
`);
const getCarById = db.prepare(`SELECT * FROM cars WHERE id = ?`);
const publishBid = db.prepare(`
  UPDATE cars SET
    bid_amount = ?,
    bid_valid_until = ?,
    bid_comment = ?,
    bid_published_at = ?,
    customer_decision = NULL,
    customer_decision_at = NULL,
    customer_comment = NULL,
    customer_counter_amount = NULL,
    customer_pickup_date = NULL
  WHERE id = ?
`);
const saveCustomerDecision = db.prepare(`
  UPDATE cars SET
    customer_decision = ?,
    customer_decision_at = ?,
    customer_comment = ?,
    customer_counter_amount = ?,
    customer_pickup_date = ?
  WHERE id = ?
`);

function nowIso() {
  return new Date().toISOString();
}

function createToken() {
  return crypto.randomBytes(24).toString("base64url");
}

function createCaseCode() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const digits = String(crypto.randomInt(0, 10000)).padStart(4, "0");
    const code = `HB-${digits}`;
    if (!caseCodeExists.get(code)) return code;
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const digits = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const code = `HB-${digits}`;
    if (!caseCodeExists.get(code)) return code;
  }
  throw new Error("Kunde inte skapa en unik ärendekod.");
}

function normalizeCaseCode(value) {
  const raw = String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (/^HB\d{4}$/.test(raw) || /^HB\d{6}$/.test(raw)) return `HB-${raw.slice(2)}`;
  return "";
}

function backfillCaseCodes() {
  const rows = db.prepare(`SELECT id FROM submissions WHERE case_code IS NULL OR case_code = ''`).all();
  for (const row of rows) setCaseCode.run(createCaseCode(), row.id);
}

backfillCaseCodes();

function defaultValidUntil() {
  const date = new Date();
  date.setDate(date.getDate() + 14);
  return date.toISOString().slice(0, 10);
}

function isBidExpired(validUntil) {
  if (!validUntil) return false;
  const end = new Date(`${validUntil}T23:59:59`);
  return Number.isFinite(end.getTime()) && Date.now() > end.getTime();
}

function parseMoney(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const digits = digitsOnly(value);
  if (!digits) return null;
  const number = Number(digits);
  if (!Number.isInteger(number) || number < 0 || number > 20000000) return null;
  return number;
}

function publicOrigin(req) {
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`).split(",")[0].trim();
  return `${proto}://${host}`;
}

function readSecretFile(filename) {
  const filePath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, "utf8").trim();
}

function writeSecretFile(filename, value) {
  const filePath = path.join(DATA_DIR, filename);
  fs.writeFileSync(filePath, `${value}\n`, { mode: 0o600 });
}

function ensureAdminPassword() {
  if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim()) {
    return process.env.ADMIN_PASSWORD.trim();
  }
  const existing = readSecretFile("admin-password");
  if (existing) return existing;
  const generated = crypto.randomBytes(12).toString("base64url");
  writeSecretFile("admin-password", generated);
  console.log("Adminlösenord skapat och sparat i data/admin-password");
  return generated;
}

function ensureSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) {
    return process.env.SESSION_SECRET.trim();
  }
  const existing = readSecretFile("session-secret");
  if (existing) return existing;
  const generated = crypto.randomBytes(32).toString("hex");
  writeSecretFile("session-secret", generated);
  return generated;
}

const ADMIN_PASSWORD = ensureAdminPassword();
const SESSION_SECRET = ensureSessionSecret();
const BUYERS = [
  {
    email: "johan.larsson@handlabil.se",
    name: "Johan Larsson",
    passwordEnv: "ADMIN_PASSWORD_JOHAN",
  },
  {
    email: "jonas.elwan@handlabil.se",
    name: "Jonas Elwan",
    passwordEnv: "ADMIN_PASSWORD_JONAS",
  },
];

function hashPassword(password) {
  return crypto.scryptSync(password, SESSION_SECRET, 32).toString("hex");
}

function passwordForBuyer(buyer) {
  const specific = process.env[buyer.passwordEnv];
  if (specific && specific.trim()) return specific.trim();
  return ADMIN_PASSWORD;
}

function findBuyer(email) {
  return BUYERS.find((buyer) => buyer.email === email) || null;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function signSession(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function readSession(token) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  if (!safeEqual(sig, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload?.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(value);
  }
  return out;
}

function setSessionCookie(res, token) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (process.env.NODE_ENV === "production") parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(res) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}

function requireAdmin(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const session = readSession(cookies[SESSION_COOKIE]);
  if (!session) {
    return res.status(401).json({ error: "Du behöver logga in." });
  }
  req.admin = session;
  next();
}

function cleanText(value, max = 200) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function digitsOnly(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function normalizeRegistration(value) {
  const raw = String(value ?? "")
    .toUpperCase()
    .replace(/[^A-ZÅÄÖ0-9]/g, "");
  if (/^[A-ZÅÄÖ]{3}[0-9]{2}[A-ZÅÄÖ0-9]$/.test(raw) || /^[A-ZÅÄÖ]{3}[0-9]{3}$/.test(raw)) {
    return `${raw.slice(0, 3)} ${raw.slice(3)}`;
  }
  return raw;
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidPhone(value) {
  const digits = digitsOnly(value);
  return digits.length >= 7 && digits.length <= 15;
}

function parseOptionalChoice(value, allowed) {
  const text = cleanText(value, 40);
  if (!text) return null;
  return allowed.includes(text) ? text : null;
}

function parseMileage(value) {
  const digits = digitsOnly(value);
  if (!digits) return null;
  const number = Number(digits);
  if (!Number.isInteger(number) || number < 0 || number > 250000) return null;
  return number;
}

function parseDebt(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const digits = digitsOnly(value);
  if (!digits) return null;
  const number = Number(digits);
  if (!Number.isInteger(number) || number < 0 || number > 20000000) return null;
  return number;
}

const CONTACT_PREFERENCES = {
  email: "Mejl & budportal",
  phone: "Vill bli uppringd direkt",
  both: "Både telefon och mejl",
};

function normalizeContactPreference(value) {
  const preference = cleanText(value, 20);
  return CONTACT_PREFERENCES[preference] ? preference : "email";
}

function contactPreferenceLabel(value) {
  return CONTACT_PREFERENCES[normalizeContactPreference(value)];
}

function validateSubmission(body) {
  const errors = {};
  const companyName = cleanText(body.companyName, 120);
  const contactName = cleanText(body.contactName, 120);
  const email = cleanText(body.email, 160).toLowerCase();
  const phone = cleanText(body.phone, 40);
  const city = cleanText(body.city, 80);
  const saleTiming = parseOptionalChoice(body.saleTiming, [
    "Snarast",
    "Inom 1–3 månader",
    "Längre fram",
  ]);
  const contactPreference = normalizeContactPreference(body.contactPreference);
  const carsInput = Array.isArray(body.cars) ? body.cars : [];

  if (!companyName) errors.companyName = "Ange företagsnamn.";
  if (!contactName) errors.contactName = "Ange kontaktperson.";
  if (!email) errors.email = "Ange e-postadress.";
  else if (!isValidEmail(email)) errors.email = "Ange en giltig e-postadress.";
  if (!phone) {
    errors.phone =
      contactPreference === "phone" || contactPreference === "both"
        ? "Ange telefonnummer så vi kan ringa upp er."
        : "Ange telefonnummer.";
  } else if (!isValidPhone(phone)) errors.phone = "Ange ett giltigt telefonnummer.";

  if (!carsInput.length) errors.cars = "Lägg till minst en bil.";
  if (carsInput.length > 40) errors.cars = "Du kan skicka in högst 40 bilar åt gången.";

  const cars = carsInput.map((car, index) => {
    const registrationNumber = normalizeRegistration(car.registrationNumber);
    const compactReg = registrationNumber.replace(/\s/g, "");
    const mileage = parseMileage(car.mileage);
    const remainingDebt = parseDebt(car.remainingDebt);
    const carErrors = {};

    if (!compactReg) carErrors.registrationNumber = "Ange registreringsnummer.";
    else if (compactReg.length < 5 || compactReg.length > 8) {
      carErrors.registrationNumber = "Kontrollera registreringsnumret.";
    }
    if (mileage === null) carErrors.mileage = "Ange miltal.";
    if (
      car.remainingDebt !== null &&
      car.remainingDebt !== undefined &&
      String(car.remainingDebt).trim() !== "" &&
      remainingDebt === null
    ) {
      carErrors.remainingDebt = "Ange restskulden i hela kronor.";
    }

    return {
      index,
      registrationNumber,
      mileage,
      remainingDebt,
      remainingDebtVat: remainingDebt == null ? null : parseOptionalChoice(car.remainingDebtVat, ["inkl", "exkl"]) || "inkl",
      towbar: parseOptionalChoice(car.towbar, ["Ja", "Nej"]),
      summerWinterWheels: parseOptionalChoice(car.summerWinterWheels, ["Ja", "Nej"]),
      vatLeasing: parseOptionalChoice(car.vatLeasing, ["Momsbil", "Leasing", "VMB", "Vet ej"]),
      twoKeys: parseOptionalChoice(car.twoKeys, ["Ja", "Nej"]),
      serviceHistory: parseOptionalChoice(car.serviceHistory, ["Ja", "Delvis", "Vet ej"]),
      notes: cleanText(car.notes, 400),
      errors: carErrors,
    };
  });

  const carErrorCount = cars.reduce((sum, car) => sum + Object.keys(car.errors).length, 0);
  return {
    ok: Object.keys(errors).length === 0 && carErrorCount === 0,
    errors,
    cars,
    data: { companyName, contactName, email, phone, city, saleTiming, contactPreference },
  };
}

const VAT_RATE = 0.25;
const exclVat = (inkl) => (inkl == null ? null : Math.round(inkl / (1 + VAT_RATE)));
const inclVat = (exkl) => (exkl == null ? null : Math.round(exkl * (1 + VAT_RATE)));
const isVatCar = (v) => v === "Momsbil" || v === "Leasing";
const vatMethod = (v) => (isVatCar(v) ? "Vanlig moms (25 %)" : v === "VMB" ? "Marginal (VMB)" : "Vet ej");
function debtSplit(row) {
  if (row.remaining_debt == null) return { inkl: null, exkl: null, enteredAs: null };
  const enteredAs = row.remaining_debt_vat === "exkl" ? "exkl" : "inkl";
  return enteredAs === "exkl"
    ? { inkl: inclVat(row.remaining_debt), exkl: row.remaining_debt, enteredAs }
    : { inkl: row.remaining_debt, exkl: exclVat(row.remaining_debt), enteredAs };
}

function serializeCar(row, { includeInternal = false } = {}) {
  const published = Boolean(row.bid_published_at && row.bid_amount != null);
  const expired = published && isBidExpired(row.bid_valid_until);
  const debt = debtSplit(row);
  const vat = isVatCar(row.vat_leasing);
  const netAfterDebt = published && debt.inkl != null ? row.bid_amount - debt.inkl : null;
  const netAfterDebtExclVat =
    published && vat && debt.exkl != null ? exclVat(row.bid_amount) - debt.exkl : null;
  const payload = {
    id: row.id,
    registrationNumber: row.registration_number,
    mileage: row.mileage,
    remainingDebt: debt.inkl,
    remainingDebtEntered: row.remaining_debt,
    remainingDebtEnteredAs: debt.enteredAs,
    remainingDebtInclVat: debt.inkl,
    remainingDebtExclVat: debt.exkl,
    isVatCar: vat,
    vatMethod: vatMethod(row.vat_leasing),
    towbar: row.towbar,
    summerWinterWheels: row.summer_winter_wheels,
    vatLeasing: row.vat_leasing,
    twoKeys: row.two_keys,
    serviceHistory: row.service_history,
    notes: row.notes,
    bid: published
      ? {
          amount: row.bid_amount,
          amountInclVat: vat ? row.bid_amount : null,
          amountExclVat: vat ? exclVat(row.bid_amount) : null,
          vatMethod: vatMethod(row.vat_leasing),
          validUntil: row.bid_valid_until,
          comment: row.bid_comment || "",
          publishedAt: row.bid_published_at,
          expired,
          netAfterDebt,
          netAfterDebtExclVat,
        }
      : null,
    customerDecision: row.customer_decision
      ? {
          decision: row.customer_decision,
          decidedAt: row.customer_decision_at,
          comment: row.customer_comment || "",
          counterAmount: row.customer_counter_amount,
          pickupDate: row.customer_pickup_date,
        }
      : null,
  };
  if (includeInternal) {
    payload.bidDraft = {
      amount: row.bid_amount,
      validUntil: row.bid_valid_until || defaultValidUntil(),
      comment: row.bid_comment || "",
      publishedAt: row.bid_published_at,
    };
  }
  return payload;
}

function serializeSubmission(row, { includeInternal = false } = {}) {
  const cars = listCarsForSubmission.all(row.id).map((car) => serializeCar(car, { includeInternal }));
  const payload = {
    id: row.id,
    companyName: row.company_name,
    contactName: row.contact_name,
    email: row.email,
    phone: row.phone,
    city: row.city,
    saleTiming: row.sale_timing,
    contactPreference: normalizeContactPreference(row.contact_preference),
    contactPreferenceLabel: contactPreferenceLabel(row.contact_preference),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    bidPath: `/bud/${row.public_token}`,
    caseCode: row.case_code,
    cars,
  };
  if (includeInternal) {
    payload.notes = row.notes;
    payload.publicToken = row.public_token;
    payload.bidUpdatedBy = row.bid_updated_by || null;
  }
  return payload;
}

function webhookUrl() {
  if (Object.prototype.hasOwnProperty.call(process.env, "WEBHOOK_URL")) {
    return String(process.env.WEBHOOK_URL || "").trim();
  }
  return DEFAULT_WEBHOOK_URL;
}

function notifyWebhook(payload) {
  const url = webhookUrl();
  if (!url) return;
  const body = JSON.stringify(payload);
  const headers = { "Content-Type": "application/json" };
  if (process.env.WEBHOOK_SIGNING_SECRET) {
    const ts = Math.floor(Date.now() / 1000);
    const sig = crypto
      .createHmac("sha256", process.env.WEBHOOK_SIGNING_SECRET.trim())
      .update(`${ts}.${body}`)
      .digest("hex");
    headers["X-Portal-Signature"] = `t=${ts},v1=${sig}`;
  } else if (process.env.WEBHOOK_SECRET) {
    headers.Authorization = `Bearer ${process.env.WEBHOOK_SECRET.trim()}`;
  }
  fetch(url, {
    method: "POST",
    headers,
    body,
  }).catch((error) => {
    console.warn("Webhook misslyckades:", error?.message || error);
  });
}

function csvEscape(value) {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[;"\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function listAdminSubmissions(query) {
  const rows = db.prepare(`SELECT * FROM submissions ORDER BY created_at DESC`).all();
  const needle = cleanText(query, 80).toLowerCase();
  return rows
    .map((row) => serializeSubmission(row, { includeInternal: true }))
    .filter((item) => {
      if (!needle) return true;
      const haystack = [
        item.companyName,
        item.contactName,
        item.email,
        item.phone,
        item.caseCode || "",
        item.city || "",
        item.saleTiming || "",
        item.status,
        item.notes,
        ...item.cars.flatMap((car) => [
          car.registrationNumber,
          String(car.mileage),
          car.notes,
          car.vatLeasing || "",
          car.twoKeys || "",
          car.serviceHistory || "",
        ]),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
}

const recentSubmissions = new Map();

function rateLimit(req, res, next) {
  const ip = req.headers["x-forwarded-for"]?.toString().split(",")[0].trim() || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const stamps = (recentSubmissions.get(ip) || []).filter((stamp) => now - stamp < windowMs);
  if (stamps.length >= 12) {
    return res.status(429).json({ error: "För många inskick just nu. Försök igen om en stund." });
  }
  stamps.push(now);
  recentSubmissions.set(ip, stamps);
  next();
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "200kb" }));
app.use(express.urlencoded({ extended: false }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"] }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/submissions", rateLimit, (req, res) => {
  if (cleanText(req.body?.website, 80)) {
    return res.status(400).json({ error: "Kunde inte skicka in formuläret." });
  }

  const result = validateSubmission(req.body || {});
  if (!result.ok) {
    return res.status(400).json({
      error: "Kontrollera uppgifterna och försök igen.",
      errors: result.errors,
      cars: result.cars.map((car) => car.errors),
    });
  }

  const createdAt = nowIso();
  const publicToken = createToken();
  const caseCode = createCaseCode();
  let submissionId;

  db.exec("BEGIN");
  try {
    const inserted = insertSubmission.run(
      publicToken,
      caseCode,
      result.data.companyName,
      result.data.contactName,
      result.data.email,
      result.data.phone,
      result.data.city || null,
      result.data.saleTiming,
      result.data.contactPreference,
      createdAt,
      createdAt
    );
    submissionId = Number(inserted.lastInsertRowid);
    result.cars.forEach((car, index) => {
      insertCar.run(
        submissionId,
        car.registrationNumber,
        car.mileage,
        car.remainingDebt,
        car.towbar,
        car.summerWinterWheels,
        car.vatLeasing,
        car.twoKeys,
        car.serviceHistory,
        car.notes,
        index,
        car.remainingDebtVat
      );
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    console.error("Kunde inte spara inskick:", error);
    return res.status(500).json({ error: "Kunde inte spara inskicket. Försök igen." });
  }

  const saved = serializeSubmission(getSubmissionById.get(submissionId));
  notifyWebhook({
    event: "new_submission",
    submittedAt: saved.createdAt,
    contactPreference: saved.contactPreference,
    contactPreferenceLabel: saved.contactPreferenceLabel,
    company: {
      name: saved.companyName,
      contactName: saved.contactName,
      email: saved.email,
      phone: saved.phone,
      city: saved.city,
      saleTiming: saved.saleTiming,
      contactPreference: saved.contactPreference,
      contactPreferenceLabel: saved.contactPreferenceLabel,
    },
    cars: saved.cars.map((car) => ({
      registrationNumber: car.registrationNumber,
      mileage: car.mileage,
      remainingDebt: car.remainingDebt,
      remainingDebtEnteredAs: car.remainingDebtVat,
      remainingDebtInclVat:
        car.remainingDebt == null ? null : car.remainingDebtVat === "exkl" ? inclVat(car.remainingDebt) : car.remainingDebt,
      remainingDebtExclVat:
        car.remainingDebt == null ? null : car.remainingDebtVat === "exkl" ? car.remainingDebt : exclVat(car.remainingDebt),
      vatCar: isVatCar(car.vatLeasing),
      vatMethod: vatMethod(car.vatLeasing),
      towbar: car.towbar,
      summerWinterWheels: car.summerWinterWheels,
      vatLeasing: car.vatLeasing,
      twoKeys: car.twoKeys,
      serviceHistory: car.serviceHistory,
      notes: car.notes,
    })),
    caseCode: saved.caseCode,
    bidPath: saved.bidPath,
    bidUrl: `${publicOrigin(req)}${saved.bidPath}`,
    adminPath: `/admin?case=${encodeURIComponent(saved.caseCode)}`,
    adminUrl: `${publicOrigin(req)}/admin?case=${encodeURIComponent(saved.caseCode)}`,
  });

  res.status(201).json({
    ok: true,
    token: publicToken,
    caseCode: saved.caseCode,
    redirectTo: `/tack/${publicToken}`,
    bidPath: saved.bidPath,
  });
});

app.get("/api/submissions/:token", (req, res) => {
  const token = cleanText(req.params.token, 64);
  const row = getSubmissionByToken.get(token);
  if (!row) return res.status(404).json({ error: "Inskicket hittades inte." });
  const submission = serializeSubmission(row);
  res.json({
    companyName: submission.companyName,
    contactName: submission.contactName,
    email: submission.email,
    phone: submission.phone,
    city: submission.city,
    saleTiming: submission.saleTiming,
    contactPreference: submission.contactPreference,
    contactPreferenceLabel: submission.contactPreferenceLabel,
    createdAt: submission.createdAt,
    bidPath: submission.bidPath,
    caseCode: submission.caseCode,
    cars: submission.cars,
  });
});

const recentCaseLogins = new Map();

function caseLoginRateLimit(req, res, next) {
  const ip = req.headers["x-forwarded-for"]?.toString().split(",")[0].trim() || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const stamps = (recentCaseLogins.get(ip) || []).filter((stamp) => now - stamp < windowMs);
  if (stamps.length >= 10) {
    return res.status(429).json({ error: "För många försök. Vänta en stund och prova igen." });
  }
  stamps.push(now);
  recentCaseLogins.set(ip, stamps);
  next();
}

app.post("/api/case-login", caseLoginRateLimit, (req, res) => {
  const caseCode = normalizeCaseCode(req.body?.caseCode);
  const email = cleanText(req.body?.email, 160).toLowerCase();
  if (!caseCode || !email) {
    return res.status(400).json({ error: "Ange både ärendekod och e-postadress." });
  }
  const row = getSubmissionByCaseCode.get(caseCode);
  if (!row || row.email !== email) {
    return res.status(401).json({ error: "Ärendekoden eller e-postadressen stämmer inte." });
  }
  res.json({ ok: true, redirectTo: `/bud/${row.public_token}` });
});

function customerBidView(row) {
  const submission = serializeSubmission(row);
  const publishedCars = submission.cars.filter((car) => car.bid);
  const totalBid = publishedCars.reduce((sum, car) => sum + car.bid.amount, 0);
  const carsWithDebt = publishedCars.filter((car) => car.remainingDebt != null);
  const totalNet =
    carsWithDebt.length > 0
      ? publishedCars.reduce((sum, car) => sum + (car.bid.netAfterDebt ?? car.bid.amount), 0)
      : null;
  return {
    companyName: submission.companyName,
    contactName: submission.contactName,
    city: submission.city,
    saleTiming: submission.saleTiming,
    createdAt: submission.createdAt,
    hasPublishedBids: publishedCars.length > 0,
    totals: publishedCars.length
      ? {
          bidAmount: totalBid,
          vatBidInclVat: publishedCars.filter((c) => c.isVatCar).reduce((s, c) => s + c.bid.amount, 0),
          vatBidExclVat: publishedCars.filter((c) => c.isVatCar).reduce((s, c) => s + c.bid.amountExclVat, 0),
          vmbBid: publishedCars.filter((c) => !c.isVatCar).reduce((s, c) => s + c.bid.amount, 0),
          anyVatCar: publishedCars.some((c) => c.isVatCar),
          netAfterDebt: totalNet,
          carCount: publishedCars.length,
        }
      : null,
    cars: submission.cars.map((car) => ({
      id: car.id,
      registrationNumber: car.registrationNumber,
      mileage: car.mileage,
      remainingDebt: car.remainingDebt,
      remainingDebtEnteredAs: car.remainingDebtEnteredAs,
      remainingDebtInclVat: car.remainingDebtInclVat,
      remainingDebtExclVat: car.remainingDebtExclVat,
      vatLeasing: car.vatLeasing,
      isVatCar: car.isVatCar,
      vatMethod: car.vatMethod,
      notes: car.notes,
      bid: car.bid,
      customerDecision: car.customerDecision,
    })),
  };
}

app.get("/api/bids/:token", (req, res) => {
  const token = cleanText(req.params.token, 80);
  const row = getSubmissionByToken.get(token);
  if (!row) return res.status(404).json({ error: "Länken är ogiltig eller har gått ut." });
  res.json(customerBidView(row));
});

function applyCustomerDecision(row, car, body) {
  if (!car || car.submission_id !== row.id) {
    return { error: "Bilen hittades inte.", status: 404 };
  }
  if (!car.bid_published_at || car.bid_amount == null) {
    return { error: "Det finns inget publicerat bud för den här bilen ännu.", status: 400 };
  }

  const decision = cleanText(body?.decision, 20);
  const comment = cleanText(body?.comment, 500);
  const pickupDate = cleanText(body?.pickupDate, 40);
  const counterAmount = parseMoney(body?.counterAmount);

  if (!["accepted", "counter", "declined"].includes(decision)) {
    return { error: "Välj acceptera, motbud eller avböj.", status: 400 };
  }
  if (decision === "accepted" && isBidExpired(car.bid_valid_until)) {
    return { error: "Budet har gått ut. Kontakta Handla Bil Sverige AB för ett nytt bud.", status: 400 };
  }
  if (decision === "counter" && counterAmount == null) {
    return { error: "Ange ert motbud i kronor.", status: 400 };
  }

  saveCustomerDecision.run(
    decision,
    nowIso(),
    comment,
    decision === "counter" ? counterAmount : null,
    decision === "accepted" ? pickupDate || null : null,
    car.id
  );
  return { ok: true };
}

app.post("/api/bids/:token/cars/:carId", (req, res) => {
  const token = cleanText(req.params.token, 80);
  const row = getSubmissionByToken.get(token);
  if (!row) return res.status(404).json({ error: "Länken är ogiltig eller har gått ut." });
  const car = getCarById.get(Number(req.params.carId));
  const result = applyCustomerDecision(row, car, req.body || {});
  if (result.error) return res.status(result.status).json({ error: result.error });

  const updated = getCarById.get(car.id);
  notifyWebhook({
    event: "customer_bid_response",
    respondedAt: updated.customer_decision_at,
    decision: updated.customer_decision,
    comment: updated.customer_comment || "",
    counterAmount: updated.customer_counter_amount,
    pickupDate: updated.customer_pickup_date,
    company: {
      name: row.company_name,
      contactName: row.contact_name,
      email: row.email,
      phone: row.phone,
    },
    car: {
      registrationNumber: updated.registration_number,
      mileage: updated.mileage,
      remainingDebt: updated.remaining_debt,
      bidAmount: updated.bid_amount,
      vatMethod: vatMethod(updated.vat_leasing),
      bidAmountExclVat: isVatCar(updated.vat_leasing) ? exclVat(updated.bid_amount) : null,
      bidValidUntil: updated.bid_valid_until,
    },
    caseCode: row.case_code,
    bidPath: `/bud/${row.public_token}`,
    bidUrl: `${publicOrigin(req)}/bud/${row.public_token}`,
    adminUrl: `${publicOrigin(req)}/admin?case=${encodeURIComponent(row.case_code)}`,
    adminPath: "/admin",
  });

  res.json(customerBidView(getSubmissionById.get(row.id)));
});

app.post("/api/bids/:token/accept-all", (req, res) => {
  const token = cleanText(req.params.token, 80);
  const row = getSubmissionByToken.get(token);
  if (!row) return res.status(404).json({ error: "Länken är ogiltig eller har gått ut." });

  const comment = cleanText(req.body?.comment, 500);
  const pickupDate = cleanText(req.body?.pickupDate, 40);
  const cars = listCarsForSubmission.all(row.id).filter(
    (car) =>
      car.bid_published_at &&
      car.bid_amount != null &&
      !isBidExpired(car.bid_valid_until) &&
      !car.customer_decision
  );
  if (cars.length < 2) {
    return res.status(400).json({ error: "Det finns inte flera aktiva bud att acceptera." });
  }

  const decidedAt = nowIso();
  db.exec("BEGIN");
  try {
    for (const car of cars) {
      saveCustomerDecision.run("accepted", decidedAt, comment, null, pickupDate || null, car.id);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    console.error("Kunde inte acceptera alla bud:", error);
    return res.status(500).json({ error: "Kunde inte spara beslutet. Försök igen." });
  }

  notifyWebhook({
    event: "customer_bid_response",
    respondedAt: decidedAt,
    decision: "accepted_all",
    comment,
    pickupDate: pickupDate || null,
    company: {
      name: row.company_name,
      contactName: row.contact_name,
      email: row.email,
      phone: row.phone,
    },
    cars: cars.map((car) => ({
      registrationNumber: car.registration_number,
      bidAmount: car.bid_amount,
      vatMethod: vatMethod(car.vat_leasing),
      bidAmountExclVat: isVatCar(car.vat_leasing) ? exclVat(car.bid_amount) : null,
    })),
    caseCode: row.case_code,
    bidPath: `/bud/${row.public_token}`,
    bidUrl: `${publicOrigin(req)}/bud/${row.public_token}`,
    adminUrl: `${publicOrigin(req)}/admin?case=${encodeURIComponent(row.case_code)}`,
    adminPath: "/admin",
  });

  res.json(customerBidView(getSubmissionById.get(row.id)));
});

app.post("/api/admin/cars/:id/bid", requireAdmin, (req, res) => {
  const car = getCarById.get(Number(req.params.id));
  if (!car) return res.status(404).json({ error: "Bilen hittades inte." });

  const amount = parseMoney(req.body?.amount);
  const validUntil = cleanText(req.body?.validUntil, 20) || defaultValidUntil();
  const comment = cleanText(req.body?.comment, 500);
  if (amount == null || amount <= 0) {
    return res.status(400).json({ error: "Ange ett bud i hela kronor." });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) {
    return res.status(400).json({ error: "Ange giltighet som datum." });
  }

  publishBid.run(amount, validUntil, comment, nowIso(), car.id);
  const submission = getSubmissionById.get(car.submission_id);
  const updatedBy = req.admin?.buyerName || "Handla Bil Sverige AB";
  if (submission.status === "Ny") {
    updateSubmission.run("Bud skickat", submission.notes, nowIso(), submission.id);
  } else {
    updateSubmission.run(submission.status, submission.notes, nowIso(), submission.id);
  }
  db.prepare(`UPDATE submissions SET bid_updated_by = ?, updated_at = ? WHERE id = ?`).run(
    updatedBy,
    nowIso(),
    submission.id
  );

  const updatedSubmission = serializeSubmission(getSubmissionById.get(car.submission_id), {
    includeInternal: true,
  });
  const updatedCar = updatedSubmission.cars.find((c) => c.id === car.id) || null;
  notifyWebhook({
    event: "bid_published",
    publishedAt: nowIso(),
    publishedBy: updatedBy,
    caseCode: updatedSubmission.caseCode,
    bidPath: updatedSubmission.bidPath,
    bidUrl: `${publicOrigin(req)}${updatedSubmission.bidPath}`,
    adminUrl: `${publicOrigin(req)}/admin?case=${encodeURIComponent(updatedSubmission.caseCode)}`,
    company: {
      name: updatedSubmission.companyName,
      contactName: updatedSubmission.contactName,
      email: updatedSubmission.email,
      phone: updatedSubmission.phone,
      city: updatedSubmission.city,
    },
    car: updatedCar,
    allCars: updatedSubmission.cars,
  });

  res.json({
    submission: updatedSubmission,
  });
});

app.post("/api/admin/login", (req, res) => {
  const email = cleanText(req.body?.buyer, 160).toLowerCase();
  const password = String(req.body?.password || "");
  const buyer = findBuyer(email);
  if (!buyer || !password || !safeEqual(hashPassword(password), hashPassword(passwordForBuyer(buyer)))) {
    return res.status(401).json({ error: "Fel inköpare eller lösenord." });
  }
  const token = signSession({
    role: "admin",
    buyerEmail: buyer.email,
    buyerName: buyer.name,
    exp: Date.now() + SESSION_TTL_MS,
  });
  setSessionCookie(res, token);
  res.json({ ok: true, buyerName: buyer.name });
});

app.post("/api/admin/logout", (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/admin/session", (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const session = readSession(cookies[SESSION_COOKIE]);
  res.json({
    ok: Boolean(session),
    buyerName: session?.buyerName || null,
  });
});

app.get("/api/admin/submissions", requireAdmin, (req, res) => {
  res.json({ submissions: listAdminSubmissions(req.query.q || "") });
});

app.patch("/api/admin/submissions/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = getSubmissionById.get(id);
  if (!row) return res.status(404).json({ error: "Inskicket hittades inte." });

  const status = req.body?.status !== undefined ? cleanText(req.body.status, 40) : row.status;
  const notes = req.body?.notes !== undefined ? cleanText(req.body.notes, 2000) : row.notes;
  if (!STATUSES.includes(status)) {
    return res.status(400).json({ error: "Ogiltig status." });
  }

  updateSubmission.run(status, notes, nowIso(), id);
  res.json({ submission: serializeSubmission(getSubmissionById.get(id), { includeInternal: true }) });
});

app.get("/api/admin/export.csv", requireAdmin, (req, res) => {
  const submissions = listAdminSubmissions(req.query.q || "");
  const header = [
    "Inskick-id",
    "Ärendekod",
    "Datum",
    "Status",
    "Företag",
    "Kontaktperson",
    "E-post",
    "Telefon",
    "Ort",
    "Önskad tidpunkt",
    "Anteckningar",
    "Registreringsnummer",
    "Miltal",
    "Restskuld",
    "Dragkrok",
    "Sommar- och vinterhjul",
    "Moms/Leasing",
    "2 nycklar",
    "Servicehistorik",
    "Övrigt/skick",
    "Bud",
    "Giltig t.o.m.",
    "Budkommentar",
    "Kundbeslut",
    "Kundkommentar",
    "Motbud",
  ];
  const lines = [header.join(";")];
  for (const submission of submissions) {
    for (const car of submission.cars) {
      lines.push(
        [
          submission.id,
          submission.caseCode ?? "",
          submission.createdAt,
          submission.status,
          submission.companyName,
          submission.contactName,
          submission.email,
          submission.phone,
          submission.city ?? "",
          submission.saleTiming ?? "",
          submission.notes,
          car.registrationNumber,
          car.mileage,
          car.remainingDebt ?? "",
          car.towbar ?? "",
          car.summerWinterWheels ?? "",
          car.vatLeasing ?? "",
          car.twoKeys ?? "",
          car.serviceHistory ?? "",
          car.notes,
          car.bid?.amount ?? "",
          car.bid?.validUntil ?? "",
          car.bid?.comment ?? "",
          car.customerDecision?.decision ?? "",
          car.customerDecision?.comment ?? "",
          car.customerDecision?.counterAmount ?? "",
        ]
          .map(csvEscape)
          .join(";")
      );
    }
  }
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="foretagsinkop-${stamp}.csv"`);
  res.send(`\uFEFF${lines.join("\n")}`);
});


app.post("/api/callback", (req, res) => {
  const body = req.body || {};
  if (String(body.website || "").trim()) {
    return res.status(201).json({ ok: true });
  }
  const phone = String(body.phone || "").trim().slice(0, 60);
  const name = String(body.name || "").trim().slice(0, 120);
  const page = String(body.page || "").trim().slice(0, 120);
  if (phone.length < 5) {
    return res.status(400).json({ error: "Ange ett giltigt telefonnummer." });
  }
  const now = new Date().toISOString();
  const info = db
    .prepare("INSERT INTO callbacks (phone, name, page, created_at) VALUES (?, ?, ?, ?)")
    .run(phone, name, page, now);
  notifyWebhook({
    event: "callback_request",
    id: Number(info.lastInsertRowid),
    phone,
    name: name || null,
    page: page || "/",
    createdAt: now,
  });
  return res.status(201).json({ ok: true });
});

app.get("/tack/:token", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "tack.html"));
});

app.get("/admin", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "admin.html"));
});

app.get("/bud/:token", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "bud.html"));
});

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "Sidan hittades inte." });
  }
  res.status(404).sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Handla Bil företagsinköp körs på http://${HOST}:${PORT}`);
});
