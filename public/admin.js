const loginView = document.getElementById("login-view");
const adminView = document.getElementById("admin-view");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const searchInput = document.getElementById("search");
const listEl = document.getElementById("admin-list");
const statusEl = document.getElementById("admin-status");
const exportLink = document.getElementById("export-csv");

const casesPanel = document.getElementById("cases-panel");
const customersPanel = document.getElementById("customers-panel");
const mainTabCases = document.getElementById("main-tab-cases");
const mainTabCustomers = document.getElementById("main-tab-customers");

const customerSearchInput = document.getElementById("customer-search");
const customerListEl = document.getElementById("customer-list");
const customerStatusEl = document.getElementById("customer-status");

const newCustomerModal = document.getElementById("new-customer-modal");
const newCustomerForm = document.getElementById("new-customer-form");
const newCustomerError = document.getElementById("new-customer-error");
const newCustomerRelatedNotice = document.getElementById("new-customer-related-notice");

const detailModal = document.getElementById("customer-detail-modal");
const editCustomerForm = document.getElementById("edit-customer-form");
const editCustomerError = document.getElementById("edit-customer-error");
const detailOwnerBanner = document.getElementById("detail-owner-banner");
const detailOwnerName = document.getElementById("detail-owner-name");
const detailDuplicateNotice = document.getElementById("detail-duplicate-notice");
const detailRelatedNotice = document.getElementById("detail-related-notice");
const detailCompanyHeading = document.getElementById("detail-company-heading");
const detailOrgPill = document.getElementById("detail-org-pill");
const detailCasesCount = document.getElementById("detail-cases-count");
const detailCasesList = document.getElementById("detail-cases-list");

const STATUSES = ["Ny", "Bud skickat", "Köpt", "Avslutad"];

let currentAdmin = { owner: "johan", buyerName: null, buyerEmail: null };
let activeMainView = "cases";
let caseAssignedFilter = "all";
let customerOwnerFilter = "all";
let liveCheckTimer = null;
let liveCheckToken = 0;

function formatNumber(value) {
  if (value === null || value === undefined || value === "") return "–";
  return Number(value).toLocaleString("sv-SE");
}

function formatDate(value) {
  return new Date(value).toLocaleString("sv-SE");
}

function defaultValidUntil() {
  const date = new Date();
  date.setDate(date.getDate() + 14);
  return date.toISOString().slice(0, 10);
}

function pill(label, value) {
  if (!value) return "";
  return `<span class="pill">${label}: ${escapeHtml(value)}</span>`;
}

function counterActions(car) {
  const d = car.customerDecision;
  if (!d || d.decision !== "counter") {
    if (d?.decision === "accepted" && d.counterAmount != null && car.bid && Number(d.counterAmount) === Number(car.bid.amount)) {
      return `<p class="counter-accepted-note">Motbudet på ${formatNumber(d.counterAmount)} kr är accepterat – överenskommet pris ${formatNumber(car.bid.amount)} kr${car.vatLeasing === "VMB" ? " (VMB)" : car.isVatCar ? " inkl. moms" : ""}.</p>`;
    }
    return "";
  }
  const hasAmount = d.counterAmount != null;
  return `<div class="counter-admin-box">
    <p class="counter-admin-title">${hasAmount ? `Kundens motbud: <strong>${formatNumber(d.counterAmount)} kr</strong>` : "Kunden har ställt en fråga"}${car.bid ? ` · Vårt publicerade bud: ${formatNumber(car.bid.amount)} kr` : ""}</p>
    ${d.comment ? `<p class="help">Kundens meddelande: ${escapeHtml(d.comment)}</p>` : ""}
    <div class="actions">
      ${hasAmount ? `<button type="button" class="btn btn-primary accept-counter">Acceptera motbud (${formatNumber(d.counterAmount)} kr)</button>` : ""}
      <button type="button" class="btn btn-ghost revise-bid">Ändra / lämna nytt bud</button>
    </div>
    <p class="help">${hasAmount ? "Acceptera motbud gör motbudet till överenskommet pris. " : ""}Ändra / lämna nytt bud: justera beloppet nedan och publicera, så kan kunden svara igen.</p>
  </div>`;
}

function counterBanner(item) {
  const counters = (item.cars || []).filter((car) => car.customerDecision?.decision === "counter");
  if (!counters.length) return "";
  return `<div class="counter-case-banner">${counters
    .map((car) =>
      car.customerDecision.counterAmount != null
        ? `<strong>Motbud från kunden:</strong> ${escapeHtml(car.registrationNumber)} – ${formatNumber(car.customerDecision.counterAmount)} kr${car.bid ? ` (vårt bud ${formatNumber(car.bid.amount)} kr)` : ""}`
        : `<strong>Fråga från kunden:</strong> ${escapeHtml(car.registrationNumber)}`
    )
    .join("<br />")}</div>`;
}

function decisionText(decision) {
  if (!decision) return "";
  if (decision.decision === "accepted") return "Accepterat";
  if (decision.decision === "counter") return "Motbud / fråga";
  if (decision.decision === "declined") return "Avböjt";
  return decision.decision;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function ownerLabel(owner) {
  return owner === "jonas" ? "Jonas Elwan" : "Johan Larsson";
}

function categoryBadge(cat, label) {
  const cls =
    cat === "transportbil"
      ? "badge-transport"
      : cat === "bada"
        ? "badge-both"
        : "badge-personbil";
  return `<span class="pill ${cls}">${escapeHtml(label || "Personbil")}</span>`;
}

function ownerBadge(owner, name) {
  const cls = owner === "jonas" ? "badge-owner-jonas" : "badge-owner-johan";
  return `<span class="pill ${cls}">Ansvarig: ${escapeHtml(name || ownerLabel(owner))}</span>`;
}

function bidMail(item) {
  const lines = [
    `Hej ${item.contactName},`,
    "",
    `Tack för att ni skickade in bilarna från ${item.companyName}. Här är vårt bud:`,
    "",
    `Ärendekod: ${item.caseCode}`,
    "",
  ];
  for (const car of item.cars) {
    if (car.bid) {
      lines.push(
        `${car.registrationNumber}: ${formatNumber(car.bid.amount)} kr ${car.isVatCar ? `inkl. moms (${formatNumber(car.bid.amountExclVat)} kr exkl. moms, 25 %)` : car.vatLeasing === "VMB" ? "(VMB, vinstmarginalbeskattning)" : ""}, giltigt t.o.m. ${car.bid.validUntil}`
      );
      if (car.remainingDebt != null) {
        lines.push(car.vatLeasing === "VMB"
          ? `  Restskuld: ${formatNumber(car.remainingDebt)} kr`
          : `  Restskuld: ${formatNumber(car.remainingDebtInclVat)} kr inkl. moms (${formatNumber(car.remainingDebtExclVat)} kr exkl. moms)`);
        lines.push(`  Netto efter restskuld: ${formatNumber(car.bid.netAfterDebt)} kr${car.bid.netAfterDebtExclVat != null ? ` inkl. moms (${formatNumber(car.bid.netAfterDebtExclVat)} kr exkl. moms)` : ""}`);
      }
      if (car.bid.comment) lines.push(`  ${car.bid.comment}`);
    } else {
      lines.push(`${car.registrationNumber}: under värdering`);
    }
  }
  const contactLine =
    item.assignedTo === "jonas"
      ? "Kontaktperson: Jonas Elwan, jonas.elwan@handlabil.se"
      : "Kontaktperson: Johan Larsson, 073-762 40 88, johan.larsson@handlabil.se";
  lines.push(
    "",
    "Se buden och svara direkt här:",
    `${window.location.origin}${item.bidPath}`,
    "",
    `Ni kan också gå till ${window.location.origin} och välja "Hämta mitt bud".`,
    `Ange ärendekod ${item.caseCode} och e-postadressen ${item.email}.`,
    "",
    "Hör av er om ni har frågor.",
    "Handla Bil Sverige AB",
    contactLine
  );
  return lines.join("\n");
}

async function api(url, options) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options?.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Något gick fel.");
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function showBuyer(name) {
  const label = name ? `Inloggad som ${name}` : "Intern översikt";
  document.getElementById("admin-user").textContent = label;
  const hero = document.getElementById("admin-hero-user");
  if (hero) {
    hero.textContent = name
      ? `Inloggad som ${name}. Hantera ärenden, bud och företagskunder.`
      : "Hantera inkomna ärenden, bud och företagskunder.";
  }
}

function showLogin() {
  loginView.hidden = false;
  adminView.hidden = true;
  showBuyer(null);
}

function showAdmin(session) {
  currentAdmin = {
    owner: session.owner || "johan",
    buyerName: session.buyerName || null,
    buyerEmail: session.buyerEmail || null,
  };
  loginView.hidden = true;
  adminView.hidden = false;
  showBuyer(currentAdmin.buyerName);
}

function switchMainView(view) {
  activeMainView = view === "customers" ? "customers" : "cases";
  casesPanel.hidden = activeMainView !== "cases";
  customersPanel.hidden = activeMainView !== "customers";
  mainTabCases.classList.toggle("is-active", activeMainView === "cases");
  mainTabCases.setAttribute("aria-selected", String(activeMainView === "cases"));
  mainTabCustomers.classList.toggle("is-active", activeMainView === "customers");
  mainTabCustomers.setAttribute("aria-selected", String(activeMainView === "customers"));
  if (activeMainView === "customers") {
    loadCustomers().catch((err) => { customerStatusEl.textContent = err.message; });
  } else {
    loadSubmissions().catch((err) => { statusEl.textContent = err.message; });
  }
}

mainTabCases.addEventListener("click", () => switchMainView("cases"));
mainTabCustomers.addEventListener("click", () => switchMainView("customers"));

/* =========================
   ÄRENDEN (SUBMISSIONS)
   ========================= */

function renderSubmissions(submissions, counts) {
  if (counts) {
    document.getElementById("tab-count-cases").textContent = counts.all;
    document.getElementById("case-count-all").textContent = counts.all;
    document.getElementById("case-count-johan").textContent = counts.johan;
    document.getElementById("case-count-jonas").textContent = counts.jonas;
  }

  statusEl.textContent = submissions.length
    ? `${submissions.length} inskick`
    : "Inga inskick matchar filtret.";

  listEl.innerHTML = submissions
    .map((item) => {
      const cars = item.cars
        .map((car) => {
          const draft = car.bidDraft || {};
          return `
            <article class="confirm-car" data-car-id="${car.id}">
              <strong>${escapeHtml(car.registrationNumber)}</strong>
              <div class="meta">
                <span class="pill">${formatNumber(car.mileage)} mil</span>
                ${car.remainingDebt != null ? (car.vatLeasing === "VMB" ? `<span class="pill">Restskuld ${formatNumber(car.remainingDebt)} kr</span>` : `<span class="pill">Restskuld ${formatNumber(car.remainingDebtInclVat)} kr inkl. / ${formatNumber(car.remainingDebtExclVat)} kr exkl. moms (angivet ${car.remainingDebtEnteredAs === "exkl" ? "exkl." : "inkl."})</span>`) : ""}
                ${pill("Dragkrok", car.towbar)}
                ${pill("S&V-hjul", car.summerWinterWheels)}
                ${pill("Moms/leasing", car.vatLeasing)}
                <span class="pill">Momsmetod: ${escapeHtml(car.vatMethod || "Vet ej")}</span>
                ${pill("2 nycklar", car.twoKeys)}
                ${pill("Servicehistorik", car.serviceHistory)}
                ${car.customerDecision ? `<span class="pill decision-${car.customerDecision.decision}">${decisionText(car.customerDecision)}</span>` : ""}
              </div>
              ${car.notes ? `<p class="help">${escapeHtml(car.notes)}</p>` : ""}
              ${
                car.customerDecision
                  ? `<p class="help">Kundens svar ${formatDate(car.customerDecision.decidedAt)}${car.customerDecision.comment ? `: ${escapeHtml(car.customerDecision.comment)}` : ""}${car.customerDecision.counterAmount != null ? ` · Motbud ${formatNumber(car.customerDecision.counterAmount)} kr` : ""}${car.customerDecision.pickupDate ? ` · Hämtning: ${escapeHtml(car.customerDecision.pickupDate)}` : ""}</p>`
                  : ""
              }
              ${counterActions(car)}
              <div class="bid-form grid">
                <div class="field">
                  <label>${car.isVatCar ? "Bud (kr inkl. moms, 25 %)" : car.vatLeasing === "VMB" ? "Bud (kr, VMB)" : "Bud (kr)"}</label>
                  <input class="bid-amount" data-vat="${car.isVatCar ? "1" : ""}" inputmode="numeric" value="${car.customerDecision?.decision === "counter" && car.customerDecision.counterAmount != null ? car.customerDecision.counterAmount : draft.amount ?? ""}" />
                  <p class="help bid-vat-preview">${car.isVatCar ? (draft.amount ? `= ${formatNumber(Math.round(draft.amount / 1.25))} kr exkl. moms (25 %)` : "") : car.vatLeasing === "VMB" ? "Vinstmarginalbeskattning (VMB) – ingen momsuppdelning" : "Momsmetod okänd (Vet ej)"}</p>
                </div>
                <div class="field">
                  <label>Giltig t.o.m.</label>
                  <input class="bid-valid" type="date" value="${draft.validUntil || defaultValidUntil()}" />
                </div>
                <div class="field" style="grid-column: 1 / -1;">
                  <label>Kommentar till kunden</label>
                  <input class="bid-comment" maxlength="500" value="${escapeHtml(draft.comment || "")}" />
                </div>
              </div>
              <div class="actions" style="margin-top: 8px;">
                <button type="button" class="btn btn-primary publish-bid">${car.customerDecision?.decision === "counter" ? "Publicera nytt bud" : car.bid ? "Ändra &amp; publicera bud" : "Spara &amp; publicera bud"}</button>
              </div>
              <p class="error bid-error"></p>
            </article>
          `;
        })
        .join("");

      const customerAction = item.matchedCustomer
        ? `<button type="button" class="btn btn-ghost open-matched-customer" data-customer-id="${item.matchedCustomer.id}">Öppna kundkort (${escapeHtml(item.matchedCustomer.ownerName)})</button>`
        : `<button type="button" class="btn btn-ghost create-customer-from-case">+ Skapa kundkort</button>`;

      return `
        <article class="admin-card" data-id="${item.id}" data-token="${escapeHtml(item.publicToken || "")}">
          <header>
            <div>
              <h2>${escapeHtml(item.companyName)}</h2>
              <p class="help">${escapeHtml(item.contactName)} · ${escapeHtml(item.email)} · ${escapeHtml(item.phone)}</p>
              <div class="meta">
                ${categoryBadge(item.vehicleCategory, item.vehicleCategoryLabel)}
                ${ownerBadge(item.assignedTo, item.assignedToName)}
                ${item.contactPreference === "phone" || item.contactPreference === "both" ? `<span class="pill pill-call">Ring upp direkt</span>` : ""}
                ${pill("Ärendekod", item.caseCode)}
                ${pill("Ort", item.city)}
                ${pill("Tidpunkt", item.saleTiming)}
                <span class="pill">${formatDate(item.createdAt)}</span>
              </div>
            </div>
            <div class="admin-card-controls">
              <div class="field">
                <label>Ansvarig</label>
                <select class="assignee-select">
                  <option value="johan" ${item.assignedTo === "johan" ? "selected" : ""}>Johan Larsson</option>
                  <option value="jonas" ${item.assignedTo === "jonas" ? "selected" : ""}>Jonas Elwan</option>
                </select>
              </div>
              <div class="field">
                <label>Status</label>
                <select class="status-select">
                  ${STATUSES.map((status) => `<option ${status === item.status ? "selected" : ""}>${status}</option>`).join("")}
                </select>
              </div>
            </div>
          </header>
          <div class="actions" style="margin-top: 12px;">
            <button type="button" class="btn btn-ghost copy-link">Kopiera kundens budlänk</button>
            <button type="button" class="btn btn-ghost copy-mail">Kopiera färdigt budmejl</button>
            ${customerAction}
          </div>
          <p class="help">Ärendekod: <strong>${escapeHtml(item.caseCode)}</strong></p>
          ${counterBanner(item)}
          ${item.bidUpdatedBy ? `<p class="help">Senast uppdaterat bud: ${escapeHtml(item.bidUpdatedBy)}</p>` : ""}
          <p class="help bid-link">${window.location.origin}${item.bidPath}</p>
          <div class="confirm-list" style="margin-top: 12px;">${cars}</div>
          <div class="notes-box">
            <label>Anteckningar</label>
            <textarea class="notes">${escapeHtml(item.notes || "")}</textarea>
            <div class="actions" style="margin-top: 8px;">
              <button type="button" class="btn btn-primary save-notes">Spara</button>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  listEl.querySelectorAll(".admin-card").forEach((card, index) => {
    card._submission = submissions[index];
  });
}

async function loadSubmissions() {
  const query = searchInput.value.trim();
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (caseAssignedFilter !== "all") params.set("assigned", caseAssignedFilter);
  const qs = params.toString();
  exportLink.href = qs ? `/api/admin/export.csv?${qs}` : "/api/admin/export.csv";
  const data = await api(`/api/admin/submissions${qs ? `?${qs}` : ""}`);
  renderSubmissions(data.submissions, data.counts);
}

document.getElementById("cases-filter-pills").addEventListener("click", (event) => {
  const btn = event.target.closest(".filter-pill");
  if (!btn) return;
  caseAssignedFilter = btn.dataset.assigned || "all";
  document.querySelectorAll("#cases-filter-pills .filter-pill").forEach((el) => {
    el.classList.toggle("is-active", el === btn);
  });
  loadSubmissions().catch((err) => { statusEl.textContent = err.message; });
});

/* =========================
   KUNDKORT (CRM)
   ========================= */

function renderRelatedNoticeHtml(relatedCompanies, introPrefix) {
  if (!relatedCompanies || !relatedCompanies.length) return "";
  const owners = [...new Set(relatedCompanies.map((r) => r.ownerName))];
  const headline =
    owners.length === 1
      ? `Obs! ${escapeHtml(owners[0])} jobbar redan med detta företag under ett annat organisationsnummer:`
      : `Obs! ${escapeHtml(owners.join(" och "))} jobbar redan med detta företag under annat organisationsnummer:`;
  const items = relatedCompanies
    .map(
      (r) => `
      <div class="crm-related-row">
        <div>
          <strong>${escapeHtml(r.companyName)}</strong>
          <span>· ${escapeHtml(r.orgNr)} · Ägare: <strong>${escapeHtml(r.ownerName)}</strong></span>
        </div>
        <button type="button" class="btn btn-ghost btn-sm open-related-card" data-customer-id="${r.id}">Öppna kundkort</button>
      </div>`
    )
    .join("");
  return `<div class="crm-notice-title">${introPrefix ? escapeHtml(introPrefix) + " — " : ""}${headline}</div><div class="crm-related-list">${items}</div>`;
}

function renderCustomers(customers, counts) {
  if (counts) {
    document.getElementById("tab-count-customers").textContent = counts.all;
    document.getElementById("cust-count-all").textContent = counts.all;
    document.getElementById("cust-count-johan").textContent = counts.johan;
    document.getElementById("cust-count-jonas").textContent = counts.jonas;
  }

  customerStatusEl.textContent = customers.length
    ? `${customers.length} kundkort`
    : "Inga kundkort ännu. Klicka på + Nytt kundkort för att lägga till ett företag.";

  customerListEl.innerHTML = customers
    .map((c) => {
      const ownerCls = c.owner === "jonas" ? "crm-owner-pill-jonas" : "crm-owner-pill-johan";
      const relCount = (c.relatedCompanies || []).length;
      const relNotice = relCount
        ? `<div class="crm-card-koncern">Obs! ${escapeHtml([...new Set(c.relatedCompanies.map((r) => r.ownerName))].join(" & "))} jobbar med ${relCount} relaterat bolag (annat org.nr)</div>`
        : "";
      return `
        <article class="crm-card" data-customer-id="${c.id}">
          <div class="crm-card-top">
            <span class="crm-owner-pill ${ownerCls}">Ägare: ${escapeHtml(c.ownerName)}</span>
            <span class="crm-org-pill">${escapeHtml(c.orgNr)}</span>
          </div>
          <h3>${escapeHtml(c.companyName)}</h3>
          <div class="crm-card-meta">
            ${c.contactName ? `<span>${escapeHtml(c.contactName)}</span>` : ""}
            ${c.phone ? `<span>${escapeHtml(c.phone)}</span>` : ""}
            ${c.email ? `<span>${escapeHtml(c.email)}</span>` : ""}
          </div>
          ${c.fleetSummary ? `<p class="crm-card-fleet"><strong>Bilpark:</strong> ${escapeHtml(c.fleetSummary)}</p>` : ""}
          ${relNotice}
          <div class="crm-card-footer">
            <span class="pill">${c.caseCount || 0} ärenden</span>
            <button type="button" class="btn btn-ghost btn-sm open-customer-btn" data-customer-id="${c.id}">Öppna kundkort</button>
          </div>
        </article>
      `;
    })
    .join("");
}

async function loadCustomers() {
  const q = customerSearchInput.value.trim();
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (customerOwnerFilter !== "all") params.set("owner", customerOwnerFilter);
  const qs = params.toString();
  const data = await api(`/api/admin/customers${qs ? `?${qs}` : ""}`);
  renderCustomers(data.customers, data.counts);
}

document.getElementById("customers-filter-pills").addEventListener("click", (event) => {
  const btn = event.target.closest(".filter-pill");
  if (!btn) return;
  customerOwnerFilter = btn.dataset.owner || "all";
  document.querySelectorAll("#customers-filter-pills .filter-pill").forEach((el) => {
    el.classList.toggle("is-active", el === btn);
  });
  loadCustomers().catch((err) => { customerStatusEl.textContent = err.message; });
});

let custSearchTimer;
customerSearchInput.addEventListener("input", () => {
  clearTimeout(custSearchTimer);
  custSearchTimer = setTimeout(() => {
    loadCustomers().catch((err) => { customerStatusEl.textContent = err.message; });
  }, 200);
});

function openNewCustomerModal(prefill = {}) {
  newCustomerForm.reset();
  newCustomerError.hidden = true;
  newCustomerRelatedNotice.hidden = true;
  newCustomerRelatedNotice.innerHTML = "";
  document.getElementById("new-owner").value = prefill.owner || currentAdmin.owner || "johan";
  if (prefill.companyName) document.getElementById("new-company-name").value = prefill.companyName;
  if (prefill.contactName) document.getElementById("new-contact-name").value = prefill.contactName;
  if (prefill.phone) document.getElementById("new-phone").value = prefill.phone;
  if (prefill.email) document.getElementById("new-email").value = prefill.email;
  newCustomerModal.hidden = false;
  document.getElementById("new-org-nr").focus();
  if (prefill.companyName) triggerLiveCustomerCheck();
}

function closeNewCustomerModal() {
  newCustomerModal.hidden = true;
}

function closeDetailModal() {
  detailModal.hidden = true;
}

async function openCustomerDetail(customerId, { duplicateBannerOwner = null } = {}) {
  closeNewCustomerModal();
  editCustomerError.hidden = true;
  const data = await api(`/api/admin/customers/${customerId}`);
  const c = data.customer;

  detailOwnerBanner.className = `crm-owner-banner ${c.owner === "jonas" ? "is-jonas" : "is-johan"}`;
  detailOwnerName.textContent = `Ägare: ${c.ownerName}`;

  if (duplicateBannerOwner) {
    detailDuplicateNotice.hidden = false;
    detailDuplicateNotice.innerHTML = `<strong>Befintligt kundkort öppnat:</strong> Detta organisationsnummer (${escapeHtml(c.orgNr)}) finns redan i kundregistret och ägs av <strong>${escapeHtml(duplicateBannerOwner)}</strong>. Ingen dubblett skapades.`;
  } else {
    detailDuplicateNotice.hidden = true;
    detailDuplicateNotice.innerHTML = "";
  }

  if (data.relatedCompanies && data.relatedCompanies.length) {
    detailRelatedNotice.hidden = false;
    detailRelatedNotice.innerHTML = renderRelatedNoticeHtml(data.relatedCompanies, "Koncernnotis");
  } else {
    detailRelatedNotice.hidden = true;
    detailRelatedNotice.innerHTML = "";
  }

  detailCompanyHeading.textContent = c.companyName;
  detailOrgPill.textContent = c.orgNr;

  document.getElementById("edit-customer-id").value = c.id;
  document.getElementById("edit-org-nr").value = c.orgNr;
  document.getElementById("edit-company-name").value = c.companyName;
  document.getElementById("edit-owner").value = c.owner;
  document.getElementById("edit-contact-name").value = c.contactName || "";
  document.getElementById("edit-phone").value = c.phone || "";
  document.getElementById("edit-email").value = c.email || "";
  document.getElementById("edit-fleet").value = c.fleetSummary || "";
  document.getElementById("edit-notes").value = c.notes || "";

  const cases = data.cases || [];
  detailCasesCount.textContent = cases.length;
  detailCasesList.innerHTML = cases.length
    ? cases
        .map(
          (sub) => `
          <div class="crm-linked-case">
            <div>
              <strong>${escapeHtml(sub.caseCode || `#${sub.id}`)}</strong>
              · ${sub.cars.map((car) => escapeHtml(car.registrationNumber)).join(", ")}
              · <span class="pill">${escapeHtml(sub.status)}</span>
              · ${categoryBadge(sub.vehicleCategory, sub.vehicleCategoryLabel)}
            </div>
            <button type="button" class="btn btn-ghost btn-sm jump-to-case" data-case-code="${escapeHtml(sub.caseCode || "")}">Visa ärende</button>
          </div>`
        )
        .join("")
    : `<p class="help">Inga kopplade inskick ännu.</p>`;

  detailModal.hidden = false;
}

function triggerLiveCustomerCheck() {
  clearTimeout(liveCheckTimer);
  const orgNr = document.getElementById("new-org-nr").value.trim();
  const companyName = document.getElementById("new-company-name").value.trim();
  const token = ++liveCheckToken;

  liveCheckTimer = setTimeout(async () => {
    const digits = orgNr.replace(/\D/g, "");
    if (digits.length < 10 && companyName.length < 3) {
      newCustomerRelatedNotice.hidden = true;
      return;
    }
    try {
      const params = new URLSearchParams();
      if (orgNr) params.set("org_nr", orgNr);
      if (companyName) params.set("company_name", companyName);
      const res = await api(`/api/admin/customers/check?${params.toString()}`);
      if (token !== liveCheckToken) return;

      // CRITICAL RULE 1: Existing org.nr -> immediately open existing Kundkort with owner's name on top!
      if (res.duplicate) {
        await openCustomerDetail(res.duplicate.id, {
          duplicateBannerOwner: res.duplicate.ownerName,
        });
        return;
      }

      // CRITICAL RULE 2: Similar/same name with DIFFERENT org.nr -> show prominent koncern notice!
      if (res.relatedCompanies && res.relatedCompanies.length) {
        newCustomerRelatedNotice.hidden = false;
        newCustomerRelatedNotice.innerHTML = renderRelatedNoticeHtml(res.relatedCompanies);
      } else {
        newCustomerRelatedNotice.hidden = true;
        newCustomerRelatedNotice.innerHTML = "";
      }
    } catch {
      // ignore transient check errors
    }
  }, 220);
}

document.getElementById("open-new-customer").addEventListener("click", () => openNewCustomerModal());
document.getElementById("close-new-customer").addEventListener("click", closeNewCustomerModal);
document.getElementById("close-new-customer-x").addEventListener("click", closeNewCustomerModal);
document.getElementById("close-detail-btn").addEventListener("click", closeDetailModal);
document.getElementById("close-detail-x").addEventListener("click", closeDetailModal);

newCustomerModal.addEventListener("click", (e) => { if (e.target === newCustomerModal) closeNewCustomerModal(); });
detailModal.addEventListener("click", (e) => { if (e.target === detailModal) closeDetailModal(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!detailModal.hidden) closeDetailModal();
    else if (!newCustomerModal.hidden) closeNewCustomerModal();
  }
});

document.getElementById("new-org-nr").addEventListener("input", triggerLiveCustomerCheck);
document.getElementById("new-company-name").addEventListener("input", triggerLiveCustomerCheck);

newCustomerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  newCustomerError.hidden = true;
  try {
    const res = await api("/api/admin/customers", {
      method: "POST",
      body: JSON.stringify({
        orgNr: document.getElementById("new-org-nr").value,
        companyName: document.getElementById("new-company-name").value,
        owner: document.getElementById("new-owner").value,
        contactName: document.getElementById("new-contact-name").value,
        phone: document.getElementById("new-phone").value,
        email: document.getElementById("new-email").value,
        fleetSummary: document.getElementById("new-fleet").value,
        notes: document.getElementById("new-notes").value,
      }),
    });
    closeNewCustomerModal();
    await loadCustomers();
    await openCustomerDetail(res.customer.id);
  } catch (error) {
    // CRITICAL RULE 1 on submit as well: open existing Kundkort with owner's name on top!
    if (error.status === 409 && error.data?.duplicate && error.data?.existingCustomer) {
      await openCustomerDetail(error.data.existingCustomer.id, {
        duplicateBannerOwner: error.data.existingCustomer.ownerName,
      });
      return;
    }
    newCustomerError.hidden = false;
    newCustomerError.textContent = error.message;
  }
});

editCustomerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  editCustomerError.hidden = true;
  const id = document.getElementById("edit-customer-id").value;
  try {
    await api(`/api/admin/customers/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        orgNr: document.getElementById("edit-org-nr").value,
        companyName: document.getElementById("edit-company-name").value,
        owner: document.getElementById("edit-owner").value,
        contactName: document.getElementById("edit-contact-name").value,
        phone: document.getElementById("edit-phone").value,
        email: document.getElementById("edit-email").value,
        fleetSummary: document.getElementById("edit-fleet").value,
        notes: document.getElementById("edit-notes").value,
      }),
    });
    await loadCustomers();
    await openCustomerDetail(id);
  } catch (error) {
    if (error.status === 409 && error.data?.duplicate && error.data?.existingCustomer) {
      await openCustomerDetail(error.data.existingCustomer.id, {
        duplicateBannerOwner: error.data.existingCustomer.ownerName,
      });
      return;
    }
    editCustomerError.hidden = false;
    editCustomerError.textContent = error.message;
  }
});

document.getElementById("delete-customer-btn").addEventListener("click", async () => {
  const id = document.getElementById("edit-customer-id").value;
  if (!id || !window.confirm("Vill du ta bort detta kundkort?")) return;
  try {
    await api(`/api/admin/customers/${id}`, { method: "DELETE" });
    closeDetailModal();
    await loadCustomers();
  } catch (error) {
    editCustomerError.hidden = false;
    editCustomerError.textContent = error.message;
  }
});

document.addEventListener("click", (event) => {
  const openRel = event.target.closest(".open-related-card, .open-customer-btn, .open-matched-customer");
  if (openRel) {
    const cid = openRel.dataset.customerId;
    if (cid) openCustomerDetail(cid).catch((err) => { customerStatusEl.textContent = err.message; });
    return;
  }
  const jumpBtn = event.target.closest(".jump-to-case");
  if (jumpBtn) {
    const code = jumpBtn.dataset.caseCode || "";
    closeDetailModal();
    caseAssignedFilter = "all";
    document.querySelectorAll("#cases-filter-pills .filter-pill").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.assigned === "all");
    });
    searchInput.value = code;
    switchMainView("cases");
    return;
  }
});

customerListEl.addEventListener("click", (event) => {
  if (event.target.closest("button")) return;
  const card = event.target.closest(".crm-card");
  if (card?.dataset.customerId) {
    openCustomerDetail(card.dataset.customerId).catch((err) => { customerStatusEl.textContent = err.message; });
  }
});

/* =========================
   BOOT & EXISTING HANDLERS
   ========================= */

const initialCaseParam = new URLSearchParams(window.location.search).get("case") || "";

function applyInitialCaseFilter() {
  if (initialCaseParam && !searchInput.value.trim()) {
    searchInput.value = initialCaseParam;
  }
}

function focusInitialBidInput() {
  if (!initialCaseParam) return;
  const input = listEl.querySelector(".bid-amount");
  if (input && !input.value) {
    input.focus();
  }
}

async function loadAllAfterLogin() {
  applyInitialCaseFilter();
  await Promise.all([loadSubmissions(), loadCustomers()]);
  focusInitialBidInput();
}

async function boot() {
  const session = await api("/api/admin/session");
  if (!session.ok) {
    showLogin();
    return;
  }
  showAdmin(session);
  await loadAllAfterLogin();
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  try {
    const result = await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        buyer: loginForm.buyer.value,
        password: loginForm.password.value,
      }),
    });
    showAdmin(result);
    await loadAllAfterLogin();
  } catch (error) {
    loginError.hidden = false;
    loginError.textContent = error.message;
  }
});

document.getElementById("logout").addEventListener("click", async () => {
  await api("/api/admin/logout", { method: "POST", body: "{}" });
  showLogin();
});

let searchTimer;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    loadSubmissions().catch((error) => {
      statusEl.textContent = error.message;
    });
  }, 200);
});

listEl.addEventListener("click", async (event) => {
  const card = event.target.closest(".admin-card");
  if (!card) return;

  if (event.target.closest(".copy-link")) {
    await navigator.clipboard.writeText(`${window.location.origin}${card._submission.bidPath}`);
    event.target.closest(".copy-link").textContent = "Länk kopierad";
    return;
  }
  if (event.target.closest(".copy-mail")) {
    await navigator.clipboard.writeText(bidMail(card._submission));
    event.target.closest(".copy-mail").textContent = "Mejl kopierat";
    return;
  }
  if (event.target.closest(".create-customer-from-case")) {
    const s = card._submission;
    openNewCustomerModal({
      companyName: s.companyName,
      contactName: s.contactName,
      phone: s.phone,
      email: s.email,
      owner: s.assignedTo || currentAdmin.owner,
    });
    return;
  }

  const acceptCounterBtn = event.target.closest(".accept-counter");
  if (acceptCounterBtn) {
    const carBox = acceptCounterBtn.closest("[data-car-id]");
    const errorEl = carBox.querySelector(".bid-error");
    errorEl.textContent = "";
    if (!window.confirm("Acceptera kundens motbud? Motbudet blir det överenskomna priset.")) return;
    acceptCounterBtn.disabled = true;
    try {
      await api(`/api/admin/cars/${carBox.dataset.carId}/accept-counter`, { method: "POST", body: "{}" });
      await loadSubmissions();
    } catch (error) {
      acceptCounterBtn.disabled = false;
      errorEl.textContent = error.message;
    }
    return;
  }

  const reviseBtn = event.target.closest(".revise-bid");
  if (reviseBtn) {
    const carBox = reviseBtn.closest("[data-car-id]");
    const input = carBox.querySelector(".bid-amount");
    input.scrollIntoView({ behavior: "smooth", block: "center" });
    input.focus();
    input.select();
    return;
  }

  const publishBtn = event.target.closest(".publish-bid");
  if (publishBtn) {
    const carBox = publishBtn.closest("[data-car-id]");
    const errorEl = carBox.querySelector(".bid-error");
    errorEl.textContent = "";
    try {
      await api(`/api/admin/cars/${carBox.dataset.carId}/bid`, {
        method: "POST",
        body: JSON.stringify({
          amount: carBox.querySelector(".bid-amount").value,
          validUntil: carBox.querySelector(".bid-valid").value,
          comment: carBox.querySelector(".bid-comment").value,
        }),
      });
      await loadSubmissions();
    } catch (error) {
      errorEl.textContent = error.message;
    }
    return;
  }

  const button = event.target.closest(".save-notes");
  if (!button) return;
  try {
    await api(`/api/admin/submissions/${card.dataset.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: card.querySelector(".status-select").value,
        assignedTo: card.querySelector(".assignee-select").value,
        notes: card.querySelector(".notes").value,
      }),
    });
    button.textContent = "Sparat";
    setTimeout(() => {
      button.textContent = "Spara";
    }, 1200);
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

listEl.addEventListener("input", (event) => {
  if (!event.target.classList.contains("bid-amount") || !event.target.dataset.vat) return;
  const out = event.target.parentElement.querySelector(".bid-vat-preview");
  const n = Number(String(event.target.value).replace(/\D/g, ""));
  if (out) out.textContent = n ? `= ${formatNumber(Math.round(n / 1.25))} kr exkl. moms (25 %)` : "";
});

listEl.addEventListener("change", async (event) => {
  const card = event.target.closest(".admin-card");
  if (!card) return;
  if (event.target.classList.contains("status-select")) {
    try {
      await api(`/api/admin/submissions/${card.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: event.target.value }),
      });
    } catch (error) {
      statusEl.textContent = error.message;
    }
  } else if (event.target.classList.contains("assignee-select")) {
    try {
      await api(`/api/admin/submissions/${card.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ assignedTo: event.target.value }),
      });
      await loadSubmissions();
    } catch (error) {
      statusEl.textContent = error.message;
    }
  }
});

boot().catch(() => showLogin());
