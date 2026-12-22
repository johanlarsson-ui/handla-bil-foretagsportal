export const OWNERS = {
  johan: {
    id: "johan",
    name: "Johan Larsson",
    email: "johan.larsson@handlabil.se",
    role: "Personbilar",
  },
  jonas: {
    id: "jonas",
    name: "Jonas Elwan",
    email: "jonas.elwan@handlabil.se",
    role: "Transportbilar",
  },
};

export function ownerFromEmail(email) {
  const clean = String(email ?? "").trim().toLowerCase();
  if (clean === OWNERS.jonas.email) return "jonas";
  return "johan";
}

export function normalizeOwner(value, fallback = "johan") {
  const clean = String(value ?? "").trim().toLowerCase();
  if (clean === "jonas" || clean === OWNERS.jonas.email || clean === "jonas elwan") return "jonas";
  if (clean === "johan" || clean === OWNERS.johan.email || clean === "johan larsson") return "johan";
  return fallback;
}

export function ownerName(owner) {
  return OWNERS[normalizeOwner(owner)]?.name || "Johan Larsson";
}

export function normalizeVehicleCategory(value, fallback = "personbil") {
  const clean = String(value ?? "").trim().toLowerCase();
  if (clean === "transportbil" || clean === "transportbilar" || clean === "transport") return "transportbil";
  if (clean === "bada" || clean === "båda" || clean === "both") return "bada";
  if (clean === "personbil" || clean === "personbilar") return "personbil";
  return fallback;
}

export function vehicleCategoryLabel(value) {
  const cat = normalizeVehicleCategory(value);
  if (cat === "transportbil") return "Transportbil";
  if (cat === "bada") return "Personbil & Transportbil";
  return "Personbil";
}

export function normalizeOrgNr(input) {
  let digits = String(input ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("16")) {
    digits = digits.slice(2);
  }
  const valid = digits.length === 10;
  const formatted = valid ? `${digits.slice(0, 6)}-${digits.slice(6)}` : String(input ?? "").trim();
  return { normalized: digits, formatted, valid };
}

const LEGAL_STOP_WORDS = new Set([
  "ab",
  "aktiebolag",
  "hb",
  "kb",
  "handelsbolag",
  "kommanditbolag",
  "ek",
  "for",
  "för",
  "ekonomisk",
  "forening",
  "förening",
  "holding",
  "sverige",
  "sweden",
  "group",
  "gruppen",
  "koncern",
  "koncernen",
  "publ",
]);

const GENERIC_PREFIX_WORDS = new Set([
  "bil",
  "bilar",
  "bilcenter",
  "auto",
  "motor",
  "fordon",
  "transport",
  "transporter",
  "bygg",
  "entreprenad",
  "service",
  "teknik",
  "nordic",
  "svenska",
  "nordiska",
  "stockholm",
  "uppsala",
  "ostersund",
  "östersund",
  "goteborg",
  "göteborg",
  "malmo",
  "malmö",
  "norr",
  "syd",
  "vast",
  "väst",
  "ost",
  "öst",
  "maskin",
  "handel",
  "fastighet",
  "fastigheter",
  "konsult",
  "invest",
  "leasing",
]);

export function foldSwedish(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[åä]/g, "a")
    .replace(/ö/g, "o")
    .replace(/[éèê]/g, "e")
    .replace(/[üú]/g, "u");
}

export function normalizeCompanyName(name) {
  const cleaned = String(name ?? "")
    .toLowerCase()
    .replace(/[.,/&()'"_–—:+\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "";

  const tokens = cleaned
    .split(" ")
    .filter((token) => token && !LEGAL_STOP_WORDS.has(token));

  while (tokens.length > 1) {
    const last = tokens[tokens.length - 1];
    if (/^\d+$/.test(last) || /^(i|ii|iii|iv|v|vi)$/.test(last)) {
      tokens.pop();
    } else {
      break;
    }
  }

  return tokens.join(" ").trim();
}

export function findRelatedCompanies(candidateName, candidateOrgNrNormalized, allCustomers) {
  const normA = normalizeCompanyName(candidateName);
  const foldedA = foldSwedish(normA);
  if (foldedA.length < 3) return [];

  const matches = [];
  for (const row of allCustomers) {
    if (candidateOrgNrNormalized && row.org_nr_normalized === candidateOrgNrNormalized) {
      continue;
    }
    const normB = row.normalized_name || normalizeCompanyName(row.company_name);
    const foldedB = foldSwedish(normB);
    if (foldedB.length < 3) continue;

    let matched = false;
    if (foldedA === foldedB) {
      matched = true;
    } else if (
      foldedB.length >= 4 &&
      !GENERIC_PREFIX_WORDS.has(foldedB) &&
      foldedA.startsWith(`${foldedB} `)
    ) {
      matched = true;
    } else if (
      foldedA.length >= 4 &&
      !GENERIC_PREFIX_WORDS.has(foldedA) &&
      foldedB.startsWith(`${foldedA} `)
    ) {
      matched = true;
    }

    if (matched) {
      const owner = normalizeOwner(row.owner);
      matches.push({
        id: row.id,
        companyName: row.company_name,
        orgNr: row.org_nr,
        orgNrNormalized: row.org_nr_normalized,
        owner,
        ownerName: ownerName(owner),
      });
    }
  }

  return matches;
}
