import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createDb } from "./db.js";
import {
  OWNERS,
  findRelatedCompanies,
  foldSwedish,
  normalizeCompanyName,
  normalizeOrgNr,
  normalizeOwner,
  normalizeVehicleCategory,
  ownerFromEmail,
  ownerName,
  vehicleCategoryLabel,
} from "./crm.js";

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
const db = createDb({ dataDir: DATA_DIR });

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function nowIso() {
  return new Date().toISOString();
}

function createToken() {
  return crypto.randomBytes(18).toString("base64url");
}

async function createCaseCode() {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  for (let attempt = 0; attempt < 20; attempt++) {
    let suffix = "";
    const bytes = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) suffix += alphabet[bytes[i] % alphabet.length];
    const code = `HB-${suffix}`;
    const exists = await db.get("SELECT 1 FROM submissions WHERE case_code = ?", [code]);
    if (!exists) return code;
  }
  return `HB-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function normalizeCaseCode(value) {
  const clean = String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (!clean) return "";
  return clean.startsWith("HB") ? `HB-${clean.slice(2)}` : `HB-${clean}`;
}

async function backfillCaseCodes() {
  const missing = await db.all(
    "SELECT id FROM submissions WHERE case_code IS NULL OR case_code = ''"
  );
  for (const row of missing) {
    const code = await createCaseCode();
    await db.run("UPDATE submissions SET case_code = ? WHERE id = ?", [code, row.id]);
  }
}

function defaultValidUntil() {
  const date = new Date();
  date.setDate(date.getDate() + 14);
  return date.toISOString().slice(0, 10);
}

function isBidExpired(validUntil) {
  if (!validUntil) return false;
  const today = new Date().toISOString().slice(0, 10);
  return validUntil < today;
}

function parseMoney(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const digits = digitsOnly(value);
  if (!digits) return null;
  const num = Number(digits);
  if (!Number.isFinite(num) || num < 0 || num > 50_000_000) return null;
  return Math.round(num);
}

function publicOrigin(req) {
  const proto = req.headers["x-forwarded-proto"]?.toString().split(",")[0].trim() || req.protocol;
  const host = req.headers["x-forwarded-host"]?.toString().split(",")[0].trim() || req.get("host");
  return `${proto}://${host}`;
}

function readSecretFile(filename) {
  const target = path.join(DATA_DIR, filename);
  if (!fs.existsSync(target)) return null;
  return fs.readFileSync(target, "utf8").trim();
}

function writeSecretFile(filename, value) {
  const target = path.join(DATA_DIR, filename);
  fs.writeFileSync(target, `${value}\n`, { mode: 0o600 });
}

function ensureAdminPassword() {
  if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim()) {
    return process.env.ADMIN_PASSWORD.trim();
  }
  const existing = readSecretFile("admin-password");
  if (existing) return existing;
  const generated = crypto.randomBytes(12).toString("base64url");
  writeSecretFile("admin-password", generated);
  console.log(`Genererade adminlösenord i ${path.join(DATA_DIR, "admin-password")}`);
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
    owner: "johan",
    email: OWNERS.johan.email,
    name: OWNERS.johan.name,
    passwordEnv: "ADMIN_PASSWORD_JOHAN",
  },
  {
    owner: "jonas",
    email: OWNERS.jonas.email,
    name: OWNERS.jonas.name,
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
    if (!payload.owner && payload.buyerEmail) {
      payload.owner = ownerFromEmail(payload.buyerEmail);
    }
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

function cleanMultiline(value, max = 2000) {
  return String(value ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, max);
}

function digitsOnly(value) {
  return String(value ?? "").replace(/\D+/g, "");
}

function normalizeRegistration(value) {
  const raw = String(value ?? "")
    .toUpperCase()
    .replace(/[^A-ZÅÄÖ0-9]/g, "")
    .slice(0, 8);
  if (raw.length === 6) return `${raw.slice(0, 3)} ${raw.slice(3)}`;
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
  const clean = cleanText(value, 40);
  if (!clean) return null;
  return allowed.includes(clean) ? clean : null;
}

function parseMileage(value) {
  const digits = digitsOnly(value);
  if (!digits) return null;
  const num = Number(digits);
  if (!Number.isFinite(num) || num < 0 || num > 300000) return null;
  return Math.round(num);
}

function parseDebt(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const cleaned = String(value)
    .toLowerCase()
    .replace(/\b(kr|sek|inkl\.?|exkl\.?|moms)\b/g, "")
    .trim();
  if (!cleaned || /^(ingen|nej|-|0)$/.test(cleaned)) return 0;
  const digits = digitsOnly(cleaned);
  if (!digits) return null;
  const num = Number(digits);
  if (!Number.isFinite(num) || num < 0 || num > 50_000_000) return null;
  return Math.round(num);
}

function normalizeContactPreference(value) {
  const clean = cleanText(value, 20).toLowerCase();
  if (clean === "phone" || clean === "both" || clean === "email") return clean;
  return "email";
}

function contactPreferenceLabel(value) {
  const pref = normalizeContactPreference(value);
  if (pref === "phone") return "Telefon (ring upp)";
  if (pref === "both") return "Telefon och e-post";
  return "E-post";
}

function validateSubmission(body) {
  const errors = {};
  const companyName = cleanText(body.companyName, 140);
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
  const vehicleCategory = normalizeVehicleCategory(body.vehicleCategory, "personbil");
  const defaultAssignee = vehicleCategory === "transportbil" ? "jonas" : "johan";
  const assignedTo = body.assignedTo
    ? normalizeOwner(body.assignedTo, defaultAssignee)
    : defaultAssignee;
  const orgNrRaw = cleanText(body.orgNr, 30);
  const orgNrParsed = orgNrRaw ? normalizeOrgNr(orgNrRaw) : null;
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
      remainingDebtVat:
        remainingDebt == null ||
        parseOptionalChoice(car.vatLeasing, ["Momsbil", "Leasing", "VMB", "Vet ej"]) === "VMB"
          ? null
          : parseOptionalChoice(car.remainingDebtVat, ["inkl", "exkl"]) || "inkl",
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
    data: {
      companyName,
      contactName,
      email,
      phone,
      city,
      saleTiming,
      contactPreference,
      vehicleCategory,
      assignedTo,
      orgNr: orgNrParsed?.valid ? orgNrParsed.formatted : orgNrRaw || null,
      orgNrNormalized: orgNrParsed?.valid ? orgNrParsed.normalized : null,
    },
  };
}

const VAT_RATE = 0.25;
const exclVat = (inkl) => (inkl == null ? null : Math.round(inkl / (1 + VAT_RATE)));
const inclVat = (exkl) => (exkl == null ? null : Math.round(exkl * (1 + VAT_RATE)));
const isVatCar = (v) => v === "Momsbil" || v === "Leasing";
const vatMethod = (v) =>
  isVatCar(v) ? "Vanlig moms (25 %)" : v === "VMB" ? "Marginal (VMB)" : "Vet ej";

function debtSplit(row) {
  if (row.remaining_debt == null) return { inkl: null, exkl: null, enteredAs: null };
  // VMB (ej moms): restskulden är ett belopp utan moms – ingen inkl./exkl.-uppdelning.
  if (row.vat_leasing === "VMB") {
    return { inkl: row.remaining_debt, exkl: null, enteredAs: null };
  }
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
    remainingDebtInclVat: row.vat_leasing === "VMB" ? null : debt.inkl,
    remainingDebtExclVat: debt.exkl,
    remainingDebtVatApplies: row.vat_leasing !== "VMB",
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

async function listCarsForSubmission(submissionId) {
  return db.all(
    "SELECT * FROM cars WHERE submission_id = ? ORDER BY sort_order ASC, id ASC",
    [submissionId]
  );
}

async function serializeSubmission(row, { includeInternal = false, carsOverride = null } = {}) {
  const carRows = carsOverride ?? (await listCarsForSubmission(row.id));
  const cars = carRows.map((car) => serializeCar(car, { includeInternal }));
  const vehicleCategory = normalizeVehicleCategory(row.vehicle_category, "personbil");
  const assignedTo = normalizeOwner(
    row.assigned_to,
    vehicleCategory === "transportbil" ? "jonas" : "johan"
  );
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
    vehicleCategory,
    vehicleCategoryLabel: vehicleCategoryLabel(vehicleCategory),
    assignedTo,
    assignedToName: ownerName(assignedTo),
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
    payload.customerId = row.customer_id || null;
    payload.orgNr = row.org_nr || null;
  }
  return payload;
}

function serializeCustomer(row, { relatedCompanies = [], caseCount = 0 } = {}) {
  const owner = normalizeOwner(row.owner, "johan");
  return {
    id: row.id,
    orgNr: row.org_nr,
    orgNrNormalized: row.org_nr_normalized,
    companyName: row.company_name,
    normalizedName: row.normalized_name,
    owner,
    ownerName: ownerName(owner),
    contactName: row.contact_name || "",
    phone: row.phone || "",
    email: row.email || "",
    fleetSummary: row.fleet_summary || "",
    notes: row.notes || "",
    createdBy: row.created_by || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    relatedCompanies,
    caseCount,
  };
}

function submissionMatchesCustomer(subRow, custRow) {
  if (subRow.customer_id) {
    return Number(subRow.customer_id) === Number(custRow.id);
  }
  if (subRow.org_nr) {
    const parsed = normalizeOrgNr(subRow.org_nr);
    if (parsed.valid && parsed.normalized === custRow.org_nr_normalized) return true;
  }
  if (custRow.email && subRow.email && custRow.email.toLowerCase() === subRow.email.toLowerCase()) {
    return true;
  }
  if (subRow.company_name && custRow.company_name && subRow.company_name.trim().toLowerCase() === custRow.company_name.trim().toLowerCase()) {
    return true;
  }
  return false;
}

async function findMatchingCustomerForSubmission(data) {
  const customers = await db.all("SELECT * FROM customers ORDER BY id ASC");
  if (data.orgNrNormalized) {
    const byOrg = customers.find((c) => c.org_nr_normalized === data.orgNrNormalized);
    if (byOrg) return byOrg;
  }
  if (data.email) {
    const byEmail = customers.find(
      (c) => c.email && c.email.toLowerCase() === data.email.toLowerCase()
    );
    if (byEmail) return byEmail;
  }
  const subNorm = foldSwedish(normalizeCompanyName(data.companyName));
  if (subNorm.length >= 3) {
    const byName = customers.find(
      (c) => foldSwedish(c.normalized_name || normalizeCompanyName(c.company_name)) === subNorm
    );
    if (byName) return byName;
  }
  return null;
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

async function listAdminSubmissions({ query = "", assigned = "all", category = "all" } = {}) {
  const [rows, allCars, allCustomers] = await Promise.all([
    db.all("SELECT * FROM submissions ORDER BY created_at DESC"),
    db.all("SELECT * FROM cars ORDER BY sort_order ASC, id ASC"),
    db.all("SELECT * FROM customers ORDER BY id ASC"),
  ]);

  const carsBySub = new Map();
  for (const car of allCars) {
    const list = carsBySub.get(car.submission_id) || [];
    list.push(car);
    carsBySub.set(car.submission_id, list);
  }

  const allSerialized = [];
  for (const row of rows) {
    const serialized = await serializeSubmission(row, {
      includeInternal: true,
      carsOverride: carsBySub.get(row.id) || [],
    });
    const matched = allCustomers.find((c) => submissionMatchesCustomer(row, c)) || null;
    serialized.matchedCustomer = matched
      ? {
          id: matched.id,
          companyName: matched.company_name,
          orgNr: matched.org_nr,
          owner: normalizeOwner(matched.owner),
          ownerName: ownerName(matched.owner),
        }
      : null;
    allSerialized.push(serialized);
  }

  const counts = {
    all: allSerialized.length,
    johan: allSerialized.filter((s) => s.assignedTo === "johan").length,
    jonas: allSerialized.filter((s) => s.assignedTo === "jonas").length,
  };

  const needle = cleanText(query, 80).toLowerCase();
  const assignedFilter = String(assigned || "all").toLowerCase();
  const categoryFilter = String(category || "all").toLowerCase();

  const filtered = allSerialized.filter((item) => {
    if (assignedFilter === "johan" && item.assignedTo !== "johan") return false;
    if (assignedFilter === "jonas" && item.assignedTo !== "jonas") return false;
    if (categoryFilter !== "all" && item.vehicleCategory !== categoryFilter) return false;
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
      item.vehicleCategoryLabel,
      item.assignedToName,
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

  return { submissions: filtered, counts };
}

const recentSubmissions = new Map();

function rateLimit(req, res, next) {
  const ip =
    req.headers["x-forwarded-for"]?.toString().split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "unknown";
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const stamps = (recentSubmissions.get(ip) || []).filter((stamp) => now - stamp < windowMs);
  if (stamps.length >= 20) {
    return res.status(429).json({ error: "För många inskick. Vänta en stund och försök igen." });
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
  res.json({ ok: true, db: db.engine });
});

app.post(
  "/api/submissions",
  rateLimit,
  asyncHandler(async (req, res) => {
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
    const caseCode = await createCaseCode();
    const matchedCustomer = await findMatchingCustomerForSubmission(result.data);
    let submissionId;

    try {
      submissionId = await db.transaction(async (tx) => {
        const subId = await tx.insert(
          `INSERT INTO submissions (
            public_token, case_code, company_name, contact_name, email, phone, city, sale_timing,
            contact_preference, vehicle_category, assigned_to, customer_id, org_nr, status, notes,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Ny', '', ?, ?)`,
          [
            publicToken,
            caseCode,
            result.data.companyName,
            result.data.contactName,
            result.data.email,
            result.data.phone,
            result.data.city || null,
            result.data.saleTiming,
            result.data.contactPreference,
            result.data.vehicleCategory,
            result.data.assignedTo,
            matchedCustomer ? matchedCustomer.id : null,
            result.data.orgNr,
            createdAt,
            createdAt,
          ]
        );

        for (let index = 0; index < result.cars.length; index++) {
          const car = result.cars[index];
          await tx.insert(
            `INSERT INTO cars (
              submission_id, registration_number, mileage, remaining_debt, towbar,
              summer_winter_wheels, vat_leasing, two_keys, service_history, notes, sort_order, remaining_debt_vat
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              subId,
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
              car.remainingDebtVat,
            ]
          );
        }
        return subId;
      });
    } catch (error) {
      console.error("Kunde inte spara inskick:", error);
      return res.status(500).json({ error: "Kunde inte spara inskicket. Försök igen." });
    }

    const row = await db.get("SELECT * FROM submissions WHERE id = ?", [submissionId]);
    const saved = await serializeSubmission(row);
    notifyWebhook({
      event: "new_submission",
      submittedAt: saved.createdAt,
      vehicleCategory: saved.vehicleCategory,
      vehicleCategoryLabel: saved.vehicleCategoryLabel,
      assignedTo: saved.assignedTo,
      assignedToName: saved.assignedToName,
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
        // Oförändrat för momsbilar/okänt (fältet utelämnas som tidigare); null för VMB = ingen momsuppdelning.
        remainingDebtEnteredAs: car.vatLeasing === "VMB" ? null : car.remainingDebtVat,
        remainingDebtInclVat:
          car.vatLeasing === "VMB"
            ? null
            : car.remainingDebt == null
              ? null
              : car.remainingDebtVat === "exkl"
                ? inclVat(car.remainingDebt)
                : car.remainingDebt,
        remainingDebtExclVat:
          car.vatLeasing === "VMB"
            ? null
            : car.remainingDebt == null
              ? null
              : car.remainingDebtVat === "exkl"
                ? car.remainingDebt
                : exclVat(car.remainingDebt),
        remainingDebtVatApplies: car.remainingDebtVatApplies,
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
      vehicleCategory: saved.vehicleCategory,
      assignedTo: saved.assignedTo,
      redirectTo: `/tack/${publicToken}`,
      bidPath: saved.bidPath,
    });
  })
);

app.get(
  "/api/submissions/:token",
  asyncHandler(async (req, res) => {
    const token = cleanText(req.params.token, 64);
    const row = await db.get("SELECT * FROM submissions WHERE public_token = ?", [token]);
    if (!row) return res.status(404).json({ error: "Inskicket hittades inte." });
    const submission = await serializeSubmission(row);
    res.json({
      companyName: submission.companyName,
      contactName: submission.contactName,
      email: submission.email,
      phone: submission.phone,
      city: submission.city,
      saleTiming: submission.saleTiming,
      contactPreference: submission.contactPreference,
      contactPreferenceLabel: submission.contactPreferenceLabel,
      vehicleCategory: submission.vehicleCategory,
      vehicleCategoryLabel: submission.vehicleCategoryLabel,
      assignedTo: submission.assignedTo,
      assignedToName: submission.assignedToName,
      createdAt: submission.createdAt,
      bidPath: submission.bidPath,
      caseCode: submission.caseCode,
      cars: submission.cars,
    });
  })
);

const recentCaseLogins = new Map();

function caseLoginRateLimit(req, res, next) {
  const ip =
    req.headers["x-forwarded-for"]?.toString().split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "unknown";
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

app.post(
  "/api/case-login",
  caseLoginRateLimit,
  asyncHandler(async (req, res) => {
    const caseCode = normalizeCaseCode(req.body?.caseCode);
    const email = cleanText(req.body?.email, 160).toLowerCase();
    if (!caseCode || !email) {
      return res.status(400).json({ error: "Ange både ärendekod och e-postadress." });
    }
    const row = await db.get("SELECT * FROM submissions WHERE case_code = ?", [caseCode]);
    if (!row || row.email !== email) {
      return res.status(401).json({ error: "Ärendekoden eller e-postadressen stämmer inte." });
    }
    res.json({ ok: true, redirectTo: `/bud/${row.public_token}` });
  })
);

async function customerBidView(row) {
  const submission = await serializeSubmission(row);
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
    vehicleCategory: submission.vehicleCategory,
    assignedTo: submission.assignedTo,
    assignedToName: submission.assignedToName,
    createdAt: submission.createdAt,
    hasPublishedBids: publishedCars.length > 0,
    totals: publishedCars.length
      ? {
          bidAmount: totalBid,
          vatBidInclVat: publishedCars
            .filter((c) => c.isVatCar)
            .reduce((s, c) => s + c.bid.amount, 0),
          vatBidExclVat: publishedCars
            .filter((c) => c.isVatCar)
            .reduce((s, c) => s + c.bid.amountExclVat, 0),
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
      remainingDebtVatApplies: car.remainingDebtVatApplies,
      vatLeasing: car.vatLeasing,
      isVatCar: car.isVatCar,
      vatMethod: car.vatMethod,
      notes: car.notes,
      bid: car.bid,
      customerDecision: car.customerDecision,
    })),
  };
}

app.post(
  "/api/admin/cars/:id/accept-counter",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const car = await db.get("SELECT * FROM cars WHERE id = ?", [Number(req.params.id)]);
    if (!car) return res.status(404).json({ error: "Bilen hittades inte." });
    if (car.customer_decision !== "counter" || car.customer_counter_amount == null) {
      return res.status(400).json({ error: "Det finns inget motbud att acceptera för den här bilen." });
    }
    if (!car.bid_published_at || car.bid_amount == null) {
      return res.status(400).json({ error: "Det finns inget publicerat bud för den här bilen." });
    }

    const stamp = nowIso();
    const agreedAmount = car.customer_counter_amount;
    const previousBid = car.bid_amount;
    // Motbudet blir det överenskomna priset och bilen markeras som accepterad till det beloppet.
    await db.run(
      "UPDATE cars SET bid_amount = ?, customer_decision = ?, customer_decision_at = ? WHERE id = ?",
      [agreedAmount, "accepted", stamp, car.id]
    );

    const submission = await db.get("SELECT * FROM submissions WHERE id = ?", [car.submission_id]);
    const updatedBy = req.admin?.buyerName || "Handla Bil Sverige AB";
    const allCars = await listCarsForSubmission(submission.id);
    const allAccepted = allCars.every((c) => c.customer_decision === "accepted");
    const nextStatus = allAccepted && submission.status !== "Avslutad" ? "Köpt" : submission.status;
    await db.run(
      "UPDATE submissions SET status = ?, bid_updated_by = ?, updated_at = ? WHERE id = ?",
      [nextStatus, updatedBy, stamp, submission.id]
    );

    // Inget webhook-event: kunden får inget nytt bud att svara på, affären är överenskommen.
    const freshSub = await db.get("SELECT * FROM submissions WHERE id = ?", [car.submission_id]);
    const updatedSubmission = await serializeSubmission(freshSub, { includeInternal: true });
    res.json({ submission: updatedSubmission, agreedAmount, previousBid });
  })
);

app.get(
  "/api/bids/:token",
  asyncHandler(async (req, res) => {
    const token = cleanText(req.params.token, 80);
    const row = await db.get("SELECT * FROM submissions WHERE public_token = ?", [token]);
    if (!row) return res.status(404).json({ error: "Länken är ogiltig eller har gått ut." });
    res.json(await customerBidView(row));
  })
);

async function applyCustomerDecision(row, car, body) {
  if (!car || Number(car.submission_id) !== Number(row.id)) {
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
    return {
      error: "Budet har gått ut. Kontakta Handla Bil Sverige AB för ett nytt bud.",
      status: 400,
    };
  }
  if (decision === "counter" && counterAmount == null) {
    return { error: "Ange ert motbud i kronor.", status: 400 };
  }

  await db.run(
    `UPDATE cars
     SET customer_decision = ?, customer_decision_at = ?, customer_comment = ?,
         customer_counter_amount = ?, customer_pickup_date = ?
     WHERE id = ?`,
    [
      decision,
      nowIso(),
      comment,
      decision === "counter" ? counterAmount : null,
      decision === "accepted" ? pickupDate || null : null,
      car.id,
    ]
  );
  return { ok: true };
}

app.post(
  "/api/bids/:token/cars/:carId",
  asyncHandler(async (req, res) => {
    const token = cleanText(req.params.token, 80);
    const row = await db.get("SELECT * FROM submissions WHERE public_token = ?", [token]);
    if (!row) return res.status(404).json({ error: "Länken är ogiltig eller har gått ut." });
    const car = await db.get("SELECT * FROM cars WHERE id = ?", [Number(req.params.carId)]);
    const result = await applyCustomerDecision(row, car, req.body || {});
    if (result.error) return res.status(result.status).json({ error: result.error });

    const updated = await db.get("SELECT * FROM cars WHERE id = ?", [car.id]);
    const vehicleCategory = normalizeVehicleCategory(row.vehicle_category, "personbil");
    const assignedTo = normalizeOwner(row.assigned_to, "johan");
    notifyWebhook({
      event: "customer_bid_response",
      respondedAt: updated.customer_decision_at,
      vehicleCategory,
      assignedTo,
      assignedToName: ownerName(assignedTo),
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

    const freshRow = await db.get("SELECT * FROM submissions WHERE id = ?", [row.id]);
    res.json(await customerBidView(freshRow));
  })
);

app.post(
  "/api/bids/:token/accept-all",
  asyncHandler(async (req, res) => {
    const token = cleanText(req.params.token, 80);
    const row = await db.get("SELECT * FROM submissions WHERE public_token = ?", [token]);
    if (!row) return res.status(404).json({ error: "Länken är ogiltig eller har gått ut." });

    const comment = cleanText(req.body?.comment, 500);
    const pickupDate = cleanText(req.body?.pickupDate, 40);
    const allCars = await listCarsForSubmission(row.id);
    const cars = allCars.filter(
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
    try {
      await db.transaction(async (tx) => {
        for (const car of cars) {
          await tx.run(
            `UPDATE cars
             SET customer_decision = ?, customer_decision_at = ?, customer_comment = ?,
                 customer_counter_amount = ?, customer_pickup_date = ?
             WHERE id = ?`,
            ["accepted", decidedAt, comment, null, pickupDate || null, car.id]
          );
        }
      });
    } catch (error) {
      console.error("Kunde inte acceptera alla bud:", error);
      return res.status(500).json({ error: "Kunde inte spara beslutet. Försök igen." });
    }

    const vehicleCategory = normalizeVehicleCategory(row.vehicle_category, "personbil");
    const assignedTo = normalizeOwner(row.assigned_to, "johan");
    notifyWebhook({
      event: "customer_bid_response",
      respondedAt: decidedAt,
      vehicleCategory,
      assignedTo,
      assignedToName: ownerName(assignedTo),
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

    const freshRow = await db.get("SELECT * FROM submissions WHERE id = ?", [row.id]);
    res.json(await customerBidView(freshRow));
  })
);

app.post(
  "/api/admin/cars/:id/bid",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const car = await db.get("SELECT * FROM cars WHERE id = ?", [Number(req.params.id)]);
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

    const stamp = nowIso();
    await db.run(
      `UPDATE cars
       SET bid_amount = ?, bid_valid_until = ?, bid_comment = ?, bid_published_at = ?,
           customer_decision = NULL, customer_decision_at = NULL, customer_comment = NULL,
           customer_counter_amount = NULL, customer_pickup_date = NULL
       WHERE id = ?`,
      [amount, validUntil, comment, stamp, car.id]
    );

    const submission = await db.get("SELECT * FROM submissions WHERE id = ?", [car.submission_id]);
    const updatedBy = req.admin?.buyerName || "Handla Bil Sverige AB";
    const nextStatus = submission.status === "Ny" ? "Bud skickat" : submission.status;
    await db.run(
      "UPDATE submissions SET status = ?, bid_updated_by = ?, updated_at = ? WHERE id = ?",
      [nextStatus, updatedBy, stamp, submission.id]
    );

    const freshSub = await db.get("SELECT * FROM submissions WHERE id = ?", [car.submission_id]);
    const updatedSubmission = await serializeSubmission(freshSub, { includeInternal: true });
    const updatedCar = updatedSubmission.cars.find((c) => c.id === car.id) || null;
    notifyWebhook({
      event: "bid_published",
      publishedAt: stamp,
      publishedBy: updatedBy,
      vehicleCategory: updatedSubmission.vehicleCategory,
      assignedTo: updatedSubmission.assignedTo,
      assignedToName: updatedSubmission.assignedToName,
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

    res.json({ submission: updatedSubmission });
  })
);

app.post("/api/admin/login", (req, res) => {
  const email = cleanText(req.body?.buyer, 160).toLowerCase();
  const password = String(req.body?.password || "");
  const buyer = findBuyer(email);
  if (
    !buyer ||
    !password ||
    !safeEqual(hashPassword(password), hashPassword(passwordForBuyer(buyer)))
  ) {
    return res.status(401).json({ error: "Fel inköpare eller lösenord." });
  }
  const token = signSession({
    role: "admin",
    owner: buyer.owner,
    buyerEmail: buyer.email,
    buyerName: buyer.name,
    exp: Date.now() + SESSION_TTL_MS,
  });
  setSessionCookie(res, token);
  res.json({ ok: true, owner: buyer.owner, buyerName: buyer.name, buyerEmail: buyer.email });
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
    owner: session?.owner || null,
    buyerName: session?.buyerName || null,
    buyerEmail: session?.buyerEmail || null,
  });
});

app.get("/api/admin/me", requireAdmin, (req, res) => {
  res.json({
    ok: true,
    owner: req.admin.owner || ownerFromEmail(req.admin.buyerEmail),
    buyerName: req.admin.buyerName,
    buyerEmail: req.admin.buyerEmail,
  });
});

app.get(
  "/api/admin/submissions",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await listAdminSubmissions({
      query: req.query.q || "",
      assigned: req.query.assigned || "all",
      category: req.query.category || "all",
    });
    res.json(result);
  })
);

app.patch(
  "/api/admin/submissions/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const row = await db.get("SELECT * FROM submissions WHERE id = ?", [id]);
    if (!row) return res.status(404).json({ error: "Inskicket hittades inte." });

    const status = req.body?.status !== undefined ? cleanText(req.body.status, 40) : row.status;
    const notes = req.body?.notes !== undefined ? cleanMultiline(req.body.notes, 2000) : row.notes;
    const assignedTo =
      req.body?.assignedTo !== undefined
        ? normalizeOwner(req.body.assignedTo, normalizeOwner(row.assigned_to))
        : normalizeOwner(row.assigned_to);
    const vehicleCategory =
      req.body?.vehicleCategory !== undefined
        ? normalizeVehicleCategory(
            req.body.vehicleCategory,
            normalizeVehicleCategory(row.vehicle_category)
          )
        : normalizeVehicleCategory(row.vehicle_category);

    if (!STATUSES.includes(status)) {
      return res.status(400).json({ error: "Ogiltig status." });
    }

    await db.run(
      `UPDATE submissions
       SET status = ?, notes = ?, assigned_to = ?, vehicle_category = ?, updated_at = ?
       WHERE id = ?`,
      [status, notes, assignedTo, vehicleCategory, nowIso(), id]
    );
    const fresh = await db.get("SELECT * FROM submissions WHERE id = ?", [id]);
    res.json({ submission: await serializeSubmission(fresh, { includeInternal: true }) });
  })
);

/* =========================
   CRM KUNDKORT ENDPOINTS
   ========================= */

app.get(
  "/api/admin/customers/check",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const orgNrRaw = cleanText(req.query.org_nr || req.query.orgNr || "", 30);
    const companyName = cleanText(req.query.company_name || req.query.companyName || "", 160);
    const excludeId = req.query.exclude_id ? Number(req.query.exclude_id) : null;

    const parsed = normalizeOrgNr(orgNrRaw);
    const allCustomers = await db.all("SELECT * FROM customers ORDER BY company_name ASC");
    const others = excludeId ? allCustomers.filter((c) => Number(c.id) !== excludeId) : allCustomers;

    let duplicate = null;
    if (parsed.valid) {
      const existing = others.find((c) => c.org_nr_normalized === parsed.normalized);
      if (existing) {
        const rel = findRelatedCompanies(existing.company_name, existing.org_nr_normalized, allCustomers);
        duplicate = serializeCustomer(existing, { relatedCompanies: rel });
      }
    }

    const relatedCompanies = companyName
      ? findRelatedCompanies(companyName, parsed.valid ? parsed.normalized : "", others)
      : [];

    res.json({
      normalizedOrgNr: parsed.valid ? parsed.normalized : null,
      formattedOrgNr: parsed.valid ? parsed.formatted : null,
      duplicate,
      relatedCompanies,
    });
  })
);

app.get(
  "/api/admin/customers",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [allCustomers, allSubmissions] = await Promise.all([
      db.all("SELECT * FROM customers ORDER BY updated_at DESC, id DESC"),
      db.all("SELECT id, customer_id, company_name, email, org_nr FROM submissions"),
    ]);

    const counts = {
      all: allCustomers.length,
      johan: allCustomers.filter((c) => normalizeOwner(c.owner) === "johan").length,
      jonas: allCustomers.filter((c) => normalizeOwner(c.owner) === "jonas").length,
    };

    const ownerFilter = String(req.query.owner || "all").toLowerCase();
    const needle = cleanText(req.query.q || "", 80).toLowerCase();
    const needleDigits = digitsOnly(needle);

    const serialized = allCustomers
      .filter((row) => {
        if (ownerFilter === "johan" && normalizeOwner(row.owner) !== "johan") return false;
        if (ownerFilter === "jonas" && normalizeOwner(row.owner) !== "jonas") return false;
        if (!needle) return true;
        const hay = [
          row.company_name,
          row.org_nr,
          row.org_nr_normalized,
          row.contact_name,
          row.phone,
          row.email,
          row.fleet_summary,
          row.notes,
          ownerName(row.owner),
        ]
          .join(" ")
          .toLowerCase();
        if (hay.includes(needle)) return true;
        if (needleDigits && row.org_nr_normalized.includes(needleDigits)) return true;
        return false;
      })
      .map((row) => {
        const relatedCompanies = findRelatedCompanies(
          row.company_name,
          row.org_nr_normalized,
          allCustomers
        );
        const caseCount = allSubmissions.filter((sub) => submissionMatchesCustomer(sub, row)).length;
        return serializeCustomer(row, { relatedCompanies, caseCount });
      });

    res.json({ customers: serialized, counts });
  })
);

app.get(
  "/api/admin/customers/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const row = await db.get("SELECT * FROM customers WHERE id = ?", [id]);
    if (!row) return res.status(404).json({ error: "Kundkortet hittades inte." });

    const [allCustomers, allSubRows, allCars] = await Promise.all([
      db.all("SELECT * FROM customers ORDER BY company_name ASC"),
      db.all("SELECT * FROM submissions ORDER BY created_at DESC"),
      db.all("SELECT * FROM cars ORDER BY sort_order ASC, id ASC"),
    ]);

    const relatedCompanies = findRelatedCompanies(
      row.company_name,
      row.org_nr_normalized,
      allCustomers
    );

    const carsBySub = new Map();
    for (const car of allCars) {
      const list = carsBySub.get(car.submission_id) || [];
      list.push(car);
      carsBySub.set(car.submission_id, list);
    }

    const matchingSubs = allSubRows.filter((sub) => submissionMatchesCustomer(sub, row));
    const cases = [];
    for (const sub of matchingSubs) {
      cases.push(
        await serializeSubmission(sub, {
          includeInternal: true,
          carsOverride: carsBySub.get(sub.id) || [],
        })
      );
    }

    res.json({
      customer: serializeCustomer(row, { relatedCompanies, caseCount: cases.length }),
      relatedCompanies,
      cases,
    });
  })
);

app.post(
  "/api/admin/customers",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const companyName = cleanText(req.body?.companyName, 160);
    const orgParsed = normalizeOrgNr(req.body?.orgNr);
    const owner = normalizeOwner(
      req.body?.owner,
      req.admin.owner || ownerFromEmail(req.admin.buyerEmail)
    );
    const contactName = cleanText(req.body?.contactName, 120);
    const phone = cleanText(req.body?.phone, 60);
    const email = cleanText(req.body?.email, 160).toLowerCase();
    const fleetSummary = cleanMultiline(req.body?.fleetSummary, 1000);
    const notes = cleanMultiline(req.body?.notes, 2000);

    if (!companyName) {
      return res.status(400).json({ error: "Ange företagsnamn." });
    }
    if (!orgParsed.valid) {
      return res
        .status(400)
        .json({ error: "Ange ett giltigt organisationsnummer (10 siffror, t.ex. 556123-4567)." });
    }

    // CRITICAL RULE 1: Strict unique org.nr — never allow duplicates!
    const existing = await db.get(
      "SELECT * FROM customers WHERE org_nr_normalized = ?",
      [orgParsed.normalized]
    );
    if (existing) {
      const allCustomers = await db.all("SELECT * FROM customers ORDER BY company_name ASC");
      const rel = findRelatedCompanies(
        existing.company_name,
        existing.org_nr_normalized,
        allCustomers
      );
      const existingOwnerName = ownerName(existing.owner);
      return res.status(409).json({
        error: `Detta organisationsnummer finns redan i kundregistret och ägs av ${existingOwnerName}.`,
        duplicate: true,
        existingCustomer: serializeCustomer(existing, { relatedCompanies: rel }),
      });
    }

    const normalizedName = normalizeCompanyName(companyName);
    const stamp = nowIso();
    const createdBy = req.admin?.buyerName || ownerName(owner);

    let newId;
    try {
      newId = await db.insert(
        `INSERT INTO customers (
          org_nr_normalized, org_nr, company_name, normalized_name, owner,
          contact_name, phone, email, fleet_summary, notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orgParsed.normalized,
          orgParsed.formatted,
          companyName,
          normalizedName,
          owner,
          contactName,
          phone,
          email,
          fleetSummary,
          notes,
          createdBy,
          stamp,
          stamp,
        ]
      );
    } catch (error) {
      // Handle race condition on UNIQUE constraint
      const raceExisting = await db.get(
        "SELECT * FROM customers WHERE org_nr_normalized = ?",
        [orgParsed.normalized]
      );
      if (raceExisting) {
        return res.status(409).json({
          error: `Detta organisationsnummer finns redan i kundregistret och ägs av ${ownerName(raceExisting.owner)}.`,
          duplicate: true,
          existingCustomer: serializeCustomer(raceExisting),
        });
      }
      throw error;
    }

    // Link existing unlinked submissions that match this company
    const created = await db.get("SELECT * FROM customers WHERE id = ?", [newId]);
    const unlinkedSubs = await db.all(
      "SELECT id, company_name, email, org_nr, customer_id FROM submissions WHERE customer_id IS NULL"
    );
    for (const sub of unlinkedSubs) {
      if (submissionMatchesCustomer(sub, created)) {
        await db.run("UPDATE submissions SET customer_id = ? WHERE id = ?", [newId, sub.id]);
      }
    }

    // CRITICAL RULE 2: Return any related companies with similar/same name & different org.nr
    const allCustomers = await db.all("SELECT * FROM customers ORDER BY company_name ASC");
    const relatedCompanies = findRelatedCompanies(
      created.company_name,
      created.org_nr_normalized,
      allCustomers
    );

    res.status(201).json({
      customer: serializeCustomer(created, { relatedCompanies }),
      relatedCompanies,
    });
  })
);

app.patch(
  "/api/admin/customers/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const row = await db.get("SELECT * FROM customers WHERE id = ?", [id]);
    if (!row) return res.status(404).json({ error: "Kundkortet hittades inte." });

    const companyName =
      req.body?.companyName !== undefined
        ? cleanText(req.body.companyName, 160)
        : row.company_name;
    const orgParsed =
      req.body?.orgNr !== undefined
        ? normalizeOrgNr(req.body.orgNr)
        : { normalized: row.org_nr_normalized, formatted: row.org_nr, valid: true };
    const owner =
      req.body?.owner !== undefined
        ? normalizeOwner(req.body.owner, normalizeOwner(row.owner))
        : normalizeOwner(row.owner);
    const contactName =
      req.body?.contactName !== undefined
        ? cleanText(req.body.contactName, 120)
        : row.contact_name;
    const phone =
      req.body?.phone !== undefined ? cleanText(req.body.phone, 60) : row.phone;
    const email =
      req.body?.email !== undefined
        ? cleanText(req.body.email, 160).toLowerCase()
        : row.email;
    const fleetSummary =
      req.body?.fleetSummary !== undefined
        ? cleanMultiline(req.body.fleetSummary, 1000)
        : row.fleet_summary;
    const notes =
      req.body?.notes !== undefined ? cleanMultiline(req.body.notes, 2000) : row.notes;

    if (!companyName) return res.status(400).json({ error: "Ange företagsnamn." });
    if (!orgParsed.valid) {
      return res.status(400).json({ error: "Ange ett giltigt organisationsnummer (10 siffror)." });
    }

    if (orgParsed.normalized !== row.org_nr_normalized) {
      const clash = await db.get(
        "SELECT * FROM customers WHERE org_nr_normalized = ? AND id != ?",
        [orgParsed.normalized, id]
      );
      if (clash) {
        return res.status(409).json({
          error: `Detta organisationsnummer finns redan i kundregistret och ägs av ${ownerName(clash.owner)}.`,
          duplicate: true,
          existingCustomer: serializeCustomer(clash),
        });
      }
    }

    const normalizedName = normalizeCompanyName(companyName);
    await db.run(
      `UPDATE customers
       SET org_nr_normalized = ?, org_nr = ?, company_name = ?, normalized_name = ?,
           owner = ?, contact_name = ?, phone = ?, email = ?, fleet_summary = ?, notes = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        orgParsed.normalized,
        orgParsed.formatted,
        companyName,
        normalizedName,
        owner,
        contactName,
        phone,
        email,
        fleetSummary,
        notes,
        nowIso(),
        id,
      ]
    );

    const updated = await db.get("SELECT * FROM customers WHERE id = ?", [id]);
    const allCustomers = await db.all("SELECT * FROM customers ORDER BY company_name ASC");
    const relatedCompanies = findRelatedCompanies(
      updated.company_name,
      updated.org_nr_normalized,
      allCustomers
    );

    res.json({
      customer: serializeCustomer(updated, { relatedCompanies }),
      relatedCompanies,
    });
  })
);

app.delete(
  "/api/admin/customers/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const row = await db.get("SELECT * FROM customers WHERE id = ?", [id]);
    if (!row) return res.status(404).json({ error: "Kundkortet hittades inte." });
    await db.run("UPDATE submissions SET customer_id = NULL WHERE customer_id = ?", [id]);
    await db.run("DELETE FROM customers WHERE id = ?", [id]);
    res.json({ ok: true });
  })
);

app.get(
  "/api/admin/export.csv",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissions } = await listAdminSubmissions({
      query: req.query.q || "",
      assigned: req.query.assigned || "all",
    });
    const header = [
      "Inskick-id",
      "Ärendekod",
      "Datum",
      "Status",
      "Fordonstyp",
      "Ansvarig",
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
            submission.vehicleCategoryLabel,
            submission.assignedToName,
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
  })
);

app.post(
  "/api/callback",
  asyncHandler(async (req, res) => {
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
    const id = await db.insert(
      "INSERT INTO callbacks (phone, name, page, created_at) VALUES (?, ?, ?, ?)",
      [phone, name, page, now]
    );
    notifyWebhook({
      event: "callback_request",
      id,
      phone,
      name: name || null,
      page: page || "/",
      createdAt: now,
    });
    return res.status(201).json({ ok: true });
  })
);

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

app.use((err, req, res, _next) => {
  console.error("Serverfel:", err);
  if (res.headersSent) return;
  if (req.path.startsWith("/api/")) {
    return res.status(500).json({ error: "Ett internt fel uppstod. Försök igen." });
  }
  res.status(500).send("Ett internt fel uppstod.");
});

await db.init();
await backfillCaseCodes();

app.listen(PORT, HOST, () => {
  console.log(`Handla Bil företagsinköp körs på http://${HOST}:${PORT} (db: ${db.engine})`);
});
