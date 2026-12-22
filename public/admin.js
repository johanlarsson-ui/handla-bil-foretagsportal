const loginView = document.getElementById("login-view");
const adminView = document.getElementById("admin-view");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const searchInput = document.getElementById("search");
const listEl = document.getElementById("admin-list");
const statusEl = document.getElementById("admin-status");
const exportLink = document.getElementById("export-csv");
const STATUSES = ["Ny", "Bud skickat", "Köpt", "Avslutad"];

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
  return `<span class="pill">${label}: ${value}</span>`;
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
        lines.push(`  Restskuld: ${formatNumber(car.remainingDebtInclVat)} kr inkl. moms (${formatNumber(car.remainingDebtExclVat)} kr exkl. moms)`);
        lines.push(`  Netto efter restskuld: ${formatNumber(car.bid.netAfterDebt)} kr${car.bid.netAfterDebtExclVat != null ? ` inkl. moms (${formatNumber(car.bid.netAfterDebtExclVat)} kr exkl. moms)` : ""}`);
      }
      if (car.bid.comment) lines.push(`  ${car.bid.comment}`);
    } else {
      lines.push(`${car.registrationNumber}: under värdering`);
    }
  }
  lines.push(
    "",
    "Se buden och svara direkt här:",
    `${window.location.origin}${item.bidPath}`,
    "",
    `Ni kan också gå till ${window.location.origin} och välja "Har du en ärendekod? Se dina bud".`,
    `Ange ärendekod ${item.caseCode} och e-postadressen ${item.email}.`,
    "",
    "Hör av er om ni har frågor.",
    "Vänliga hälsningar",
    "Handla Bil Sverige AB",
    "Inköpsteamet",
    "Kontaktperson: Johan Larsson, 073-762 40 88, johan.larsson@handlabil.se"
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
    throw error;
  }
  return data;
}

function showBuyer(name) {
  const label = name ? `Inloggad som ${name}` : "Intern översikt";
  document.getElementById("admin-user").textContent = label;
  const hero = document.getElementById("admin-hero-user");
  if (hero) hero.textContent = name ? `Inloggad som ${name}. Sök, uppdatera status och exportera underlaget.` : "Sök, uppdatera status och exportera underlaget.";
}

function showLogin() {
  loginView.hidden = false;
  adminView.hidden = true;
  showBuyer(null);
}

function showAdmin(name) {
  loginView.hidden = true;
  adminView.hidden = false;
  showBuyer(name);
}

function render(submissions) {
  statusEl.textContent = submissions.length
    ? `${submissions.length} inskick`
    : "Inga inskick matchar sökningen.";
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
                ${car.remainingDebt != null ? `<span class="pill">Restskuld ${formatNumber(car.remainingDebtInclVat)} kr inkl. / ${formatNumber(car.remainingDebtExclVat)} kr exkl. moms (angivet ${car.remainingDebtEnteredAs === "exkl" ? "exkl." : "inkl."})</span>` : ""}
                ${pill("Dragkrok", car.towbar)}
                ${pill("S&amp;V-hjul", car.summerWinterWheels)}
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
              <div class="bid-form grid">
                <div class="field">
                  <label>${car.isVatCar ? "Bud (kr inkl. moms, 25 %)" : car.vatLeasing === "VMB" ? "Bud (kr, VMB)" : "Bud (kr)"}</label>
                  <input class="bid-amount" data-vat="${car.isVatCar ? "1" : ""}" inputmode="numeric" value="${draft.amount ?? ""}" />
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
                <button type="button" class="btn btn-primary publish-bid">Spara &amp; publicera bud</button>
              </div>
              <p class="error bid-error"></p>
            </article>
          `;
        })
        .join("");

      return `
        <article class="admin-card" data-id="${item.id}" data-token="${escapeHtml(item.publicToken || "")}">
          <header>
            <div>
              <h2>${escapeHtml(item.companyName)}</h2>
              <p class="help">${escapeHtml(item.contactName)} · ${escapeHtml(item.email)} · ${escapeHtml(item.phone)}</p>
              <div class="meta">
                ${item.contactPreference === "phone" || item.contactPreference === "both" ? `<span class="pill pill-call">📞 Ring upp direkt</span>` : ""}
                ${pill("Ärendekod", item.caseCode)}
                ${pill("Ort", item.city)}
                ${pill("Tidpunkt", item.saleTiming)}
                ${pill("Kontakt", item.contactPreferenceLabel)}
                <span class="pill">${formatDate(item.createdAt)}</span>
              </div>
            </div>
            <div class="field">
              <label>Status</label>
              <select class="status-select">
                ${STATUSES.map((status) => `<option ${status === item.status ? "selected" : ""}>${status}</option>`).join("")}
              </select>
            </div>
          </header>
          <div class="actions" style="margin-top: 12px;">
            <button type="button" class="btn btn-ghost copy-link">Kopiera kundens budlänk</button>
            <button type="button" class="btn btn-ghost copy-mail">Kopiera färdigt budmejl</button>
          </div>
          <p class="help">Ärendekod: <strong>${escapeHtml(item.caseCode)}</strong></p>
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
  exportLink.href = query
    ? `/api/admin/export.csv?q=${encodeURIComponent(query)}`
    : "/api/admin/export.csv";
  const data = await api(`/api/admin/submissions?q=${encodeURIComponent(query)}`);
  render(data.submissions);
}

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

async function boot() {
  const session = await api("/api/admin/session");
  if (!session.ok) {
    showLogin();
    return;
  }
  showAdmin(session.buyerName);
  applyInitialCaseFilter();
  await loadSubmissions();
  focusInitialBidInput();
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
    showAdmin(result.buyerName);
    applyInitialCaseFilter();
    await loadSubmissions();
    focusInitialBidInput();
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
  if (!event.target.classList.contains("status-select")) return;
  const card = event.target.closest(".admin-card");
  try {
    await api(`/api/admin/submissions/${card.dataset.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: event.target.value }),
    });
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

boot().catch(() => showLogin());
