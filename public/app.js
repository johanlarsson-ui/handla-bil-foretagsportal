const carsEl = document.getElementById("cars");
const template = document.getElementById("car-template");
const form = document.getElementById("formular");
const submitBtn = document.getElementById("submit-btn");
const formError = document.getElementById("form-error");
const addCarBtn = document.getElementById("add-car");
const tabOne = document.getElementById("tab-one");
const tabMany = document.getElementById("tab-many");
const catSeg = document.getElementById("cat-seg");
const catBtns = [...document.querySelectorAll("#cat-seg .seg-btn")];
const catBadaBtn = document.getElementById("cat-bada");
let multi = false;

const urlParams = new URLSearchParams(window.location.search);
const paramAnsvarig = (urlParams.get("ansvarig") || "").trim().toLowerCase();
const paramTyp = (urlParams.get("typ") || "").trim().toLowerCase();
const defaultAssignedTo =
  paramAnsvarig === "jonas" || paramTyp === "transportbil" || paramTyp === "transportbilar"
    ? "jonas"
    : "johan";

let vehicleCategory =
  paramTyp === "transportbil" || paramTyp === "transportbilar" || paramAnsvarig === "jonas"
    ? "transportbil"
    : "personbil";
let assignedTo = defaultAssignedTo;

function updateCategoryUI() {
  catBadaBtn.hidden = !multi;
  catSeg.classList.toggle("has-three", multi);
  if (!multi && vehicleCategory === "bada") {
    vehicleCategory = defaultAssignedTo === "jonas" ? "transportbil" : "personbil";
    assignedTo = vehicleCategory === "transportbil" ? "jonas" : "johan";
  }
  catBtns.forEach((btn) => {
    const active = btn.dataset.category === vehicleCategory;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", String(active));
  });
}

catBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    vehicleCategory = btn.dataset.category;
    if (vehicleCategory === "transportbil") assignedTo = "jonas";
    else if (vehicleCategory === "personbil") assignedTo = "johan";
    else assignedTo = defaultAssignedTo;
    updateCategoryUI();
  });
});

const formatThousands = (v) => { const d = String(v ?? "").replace(/\D/g, ""); return d ? d.replace(/\B(?=(\d{3})+(?!\d))/g, " ") : ""; };
const formatRegistration = (v) => { const r = String(v ?? "").toUpperCase().replace(/[^A-ZÅÄÖ0-9]/g, "").slice(0, 8); return r.length > 3 ? r.slice(0, 3) + " " + r.slice(3) : r; };
const checked = (name) => form.querySelector('input[name="' + name + '"]:checked')?.value || "";

function refreshCars() {
  const all = [...carsEl.querySelectorAll(".car")];
  all.forEach((car, i) => {
    car.querySelector(".car-title").textContent = "Bil " + (i + 1);
    car.querySelector(".car-head").hidden = !multi;
    car.querySelector(".remove-car").hidden = all.length === 1;
  });
  addCarBtn.hidden = !multi || all.length >= 40;
  submitBtn.textContent = all.length > 1 ? "Skicka förfrågan (" + all.length + " bilar)" : "Skicka förfrågan";
}

function addCar(focus) {
  const node = template.content.firstElementChild.cloneNode(true);
  const reg = node.querySelector(".reg");
  const mileage = node.querySelector(".mileage");
  reg.addEventListener("input", () => { reg.value = formatRegistration(reg.value); });
  mileage.addEventListener("input", () => { mileage.value = formatThousands(mileage.value); });
  node.querySelector(".remove-car").addEventListener("click", () => { node.remove(); refreshCars(); });
  carsEl.appendChild(node);
  refreshCars();
  if (focus) reg.focus();
}

function setMode(isMulti) {
  multi = isMulti;
  tabOne.classList.toggle("is-active", !multi); tabOne.setAttribute("aria-selected", String(!multi));
  tabMany.classList.toggle("is-active", multi); tabMany.setAttribute("aria-selected", String(multi));
  if (!multi) [...carsEl.querySelectorAll(".car")].slice(1).forEach((c) => c.remove());
  else if (carsEl.querySelectorAll(".car").length < 2) addCar(false);
  updateCategoryUI();
  refreshCars();
}
tabOne.addEventListener("click", () => setMode(false));
tabMany.addEventListener("click", () => setMode(true));
addCarBtn.addEventListener("click", () => addCar(true));
addCar(false);
updateCategoryUI();

const debt = document.getElementById("debt");
const debtPreview = () => {
  const el = document.getElementById("debt-preview");
  const n = Number(String(debt.value).replace(/\D/g, ""));
  if (!n) { el.textContent = ""; return; }
  if (vatSel.value === "VMB") { el.textContent = ""; return; } // VMB: restskuld utan moms
  const ex = checked("remainingDebtVat") === "exkl";
  const inkl = ex ? Math.round(n * 1.25) : n, exkl = ex ? n : Math.round(n / 1.25);
  const f = (v) => v.toLocaleString("sv-SE");
  el.textContent = "= " + f(inkl) + " kr inkl. moms · " + f(exkl) + " kr exkl. moms (25 %)";
};
debt.addEventListener("input", () => { debt.value = formatThousands(debt.value); debtPreview(); });
form.querySelectorAll('input[name="remainingDebtVat"]').forEach((r) => r.addEventListener("change", debtPreview));
const vatSel = document.getElementById("vatLeasing");
const debtVatChoice = document.getElementById("debt-vat-choice");
// Ej moms (VMB): dölj Inkl./Exkl. moms och momsuppdelningen för restskulden.
function syncDebtVatVisibility() {
  const vmb = vatSel.value === "VMB";
  if (debtVatChoice) debtVatChoice.hidden = vmb;
  if (vmb) {
    // Ett tidigare val av "Exkl. moms" får inte följa med när bilen är VMB.
    const inkl = form.querySelector('input[name="remainingDebtVat"][value="inkl"]');
    if (inkl) inkl.checked = true;
  }
  debtPreview();
}
vatSel.addEventListener("change", () => {
  const v = vatSel.value;
  document.getElementById("vat-note").textContent = v === "VMB" ? "Vinstmarginalbeskattning (VMB) – budet anges utan momsuppdelning."
    : v === "Momsbil" ? "Vanlig moms (25 %) – ni får budet både inkl. och exkl. moms." : "";
  syncDebtVatVisibility();
});
syncDebtVatVisibility();

function clearErrors() {
  formError.hidden = true; formError.textContent = "";
  document.querySelectorAll(".error").forEach((el) => { el.textContent = ""; });
}
const showFieldError = (name, msg) => { const el = document.querySelector('[data-error="' + name + '"]'); if (el) el.textContent = msg; };

function collectPayload() {
  const extras = {
    remainingDebt: debt.value,
    remainingDebtVat: vatSel.value === "VMB" ? null : checked("remainingDebtVat") || "inkl",
    towbar: checked("towbar"),
    summerWinterWheels: checked("summerWinterWheels"),
    twoKeys: checked("twoKeys"),
    serviceHistory: checked("serviceHistory"),
    notes: document.getElementById("notes").value,
  };
  return {
    companyName: form.companyName.value,
    contactName: form.contactName.value,
    email: form.email.value,
    phone: form.phone.value,
    city: form.city.value,
    saleTiming: form.saleTiming.value,
    contactPreference: "email",
    vehicleCategory,
    assignedTo,
    website: form.website.value,
    cars: [...carsEl.querySelectorAll(".car")].map((car, i) => Object.assign(
      { registrationNumber: car.querySelector(".reg").value, mileage: car.querySelector(".mileage").value, vatLeasing: vatSel.value },
      i === 0 ? extras : { remainingDebtVat: "inkl" }
    )),
  };
}

function bindModal(modalId, openId, closeId, onOpen) {
  const modal = document.getElementById(modalId);
  const close = () => { modal.hidden = true; };
  document.getElementById(openId).addEventListener("click", () => { modal.hidden = false; onOpen && onOpen(); });
  document.getElementById(closeId).addEventListener("click", close);
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) close(); });
  return modal;
}
const caseError = document.getElementById("case-login-error");
const caseModal = bindModal("case-login-modal", "open-case-login", "close-case-login", () => { caseError.hidden = true; document.getElementById("caseCode").focus(); });
bindModal("privacy-modal", "open-privacy", "close-privacy");
if (urlParams.get("login") === "1") caseModal.hidden = false;

const caseForm = document.getElementById("case-login-form");
caseForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  caseError.hidden = true;
  try {
    const response = await fetch("/api/case-login", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caseCode: caseForm.caseCode.value, email: caseForm.email.value }) });
    const data = await response.json();
    if (!response.ok) { caseError.hidden = false; caseError.textContent = data.error || "Kunde inte öppna ärendet."; return; }
    window.location.href = data.redirectTo;
  } catch { caseError.hidden = false; caseError.textContent = "Kunde inte logga in just nu. Försök igen."; }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearErrors();
  if (!document.getElementById("consent").checked) {
    showFieldError("consent", "Godkänn integritetspolicyn för att skicka.");
    return;
  }
  submitBtn.disabled = true;
  submitBtn.textContent = "Skickar…";
  try {
    const response = await fetch("/api/submissions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(collectPayload()) });
    const data = await response.json();
    if (!response.ok) {
      Object.entries(data.errors || {}).forEach(([k, m]) => showFieldError(k, m));
      (data.cars || []).forEach((errs, i) => {
        const car = carsEl.querySelectorAll(".car")[i];
        if (!car) return;
        Object.entries(errs || {}).forEach(([k, m]) => { const el = car.querySelector('[data-car-error="' + k + '"]'); if (el) el.textContent = m; });
      });
      formError.hidden = false;
      formError.textContent = data.error || "Kontrollera uppgifterna och försök igen.";
      return;
    }
    window.location.href = data.redirectTo;
  } catch {
    formError.hidden = false;
    formError.textContent = "Kunde inte skicka in just nu. Försök igen om en stund.";
  } finally {
    submitBtn.disabled = false;
    refreshCars();
  }
});
