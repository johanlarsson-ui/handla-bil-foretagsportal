const carsEl = document.getElementById("cars");
const template = document.getElementById("car-template");
const form = document.getElementById("formular");
const submitBtn = document.getElementById("submit-btn");
const formError = document.getElementById("form-error");
const addCarBtn = document.getElementById("add-car");

function formatThousands(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!digits) return "";
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

function formatRegistration(value) {
  const raw = String(value ?? "")
    .toUpperCase()
    .replace(/[^A-ZÅÄÖ0-9]/g, "")
    .slice(0, 8);
  if (raw.length > 3) return `${raw.slice(0, 3)} ${raw.slice(3)}`;
  return raw;
}

function selectedValue(root, field) {
  return root.querySelector(`input[data-field="${field}"]:checked`)?.value || "";
}

function carCount() {
  return carsEl.querySelectorAll(".car").length;
}

function updateSubmitLabel() {
  const count = carCount();
  submitBtn.textContent = count > 1 ? `Skicka in ${count} bilar för bud` : "Skicka in för bud";
}

function updateCarSummary(car) {
  const summaryEl = car.querySelector(".car-summary");
  if (!summaryEl) return;
  const regVal = car.querySelector(".reg")?.value.trim() || "";
  const milVal = car.querySelector(".mileage")?.value.trim() || "";
  const parts = [];
  if (regVal) parts.push(regVal);
  if (milVal) parts.push(`${milVal} mil`);
  summaryEl.textContent = parts.join(" · ");
}

function setCarCollapsed(car, collapsed) {
  car.classList.toggle("is-collapsed", collapsed);
  const btn = car.querySelector(".toggle-car");
  if (btn) {
    btn.setAttribute("aria-expanded", String(!collapsed));
    btn.textContent = collapsed ? "Ändra" : "Fäll ihop";
  }
  updateCarSummary(car);
}

function refreshCars() {
  const all = [...carsEl.querySelectorAll(".car")];
  all.forEach((car, index) => {
    car.querySelector(".car-title").textContent = `Bil ${index + 1}`;
    car.querySelector(".remove-car").hidden = all.length === 1;
    const toggleBtn = car.querySelector(".toggle-car");
    if (toggleBtn) toggleBtn.hidden = all.length === 1 && !car.classList.contains("is-collapsed");
    car.querySelectorAll("input[data-field]").forEach((input) => {
      input.name = `${input.dataset.field}-${index}`;
    });
    updateCarSummary(car);
  });
  updateSubmitLabel();
}

function addCar(collapsePrevious = false) {
  if (collapsePrevious) {
    carsEl.querySelectorAll(".car").forEach((existing) => setCarCollapsed(existing, true));
  }
  const node = template.content.firstElementChild.cloneNode(true);
  const reg = node.querySelector(".reg");
  const mileage = node.querySelector(".mileage");
  const debt = node.querySelector(".debt");
  const toggleBtn = node.querySelector(".toggle-car");
  const headMain = node.querySelector(".car-head-main");

  reg.addEventListener("input", () => {
    const start = reg.selectionStart;
    reg.value = formatRegistration(reg.value);
    if (typeof start === "number") reg.setSelectionRange(reg.value.length, reg.value.length);
    updateCarSummary(node);
  });
  mileage.addEventListener("input", () => {
    mileage.value = formatThousands(mileage.value);
    updateCarSummary(node);
  });
  const debtPreview = () => {
    const el = node.querySelector(".debt-vat-preview");
    if (!el) return;
    const n = Number(String(debt.value).replace(/\D/g, ""));
    if (!n) { el.textContent = ""; return; }
    const isExkl = selectedValue(node, "remainingDebtVat") === "exkl";
    const inkl = isExkl ? Math.round(n * 1.25) : n;
    const exkl = isExkl ? n : Math.round(n / 1.25);
    const f = (v) => v.toLocaleString("sv-SE");
    el.textContent = "= " + f(inkl) + " kr inkl. moms · " + f(exkl) + " kr exkl. moms (25 %)";
  };
  const vatNote = () => {
    const el = node.querySelector(".vat-note");
    if (!el) return;
    const v = selectedValue(node, "vatLeasing");
    el.textContent = v === "VMB" ? "Vinstmarginalbeskattning (VMB) – budet anges utan momsuppdelning."
      : v === "Momsbil" || v === "Leasing" ? "Vanlig moms (25 %) – ni får budet både inkl. och exkl. moms." : "";
  };
  debt.addEventListener("input", () => {
    debt.value = formatThousands(debt.value);
    debtPreview();
  });
  node.querySelectorAll('input[data-field="remainingDebtVat"]').forEach((r) => r.addEventListener("change", debtPreview));
  node.querySelectorAll('input[data-field="vatLeasing"]').forEach((r) => r.addEventListener("change", vatNote));
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      setCarCollapsed(node, !node.classList.contains("is-collapsed"));
    });
  }
  if (headMain) {
    headMain.addEventListener("click", () => {
      if (node.classList.contains("is-collapsed")) {
        setCarCollapsed(node, false);
      }
    });
  }
  node.querySelector(".remove-car").addEventListener("click", () => {
    node.remove();
    const remaining = carsEl.querySelectorAll(".car");
    if (remaining.length === 1) setCarCollapsed(remaining[0], false);
    refreshCars();
  });

  carsEl.appendChild(node);
  refreshCars();
  if (collapsePrevious) {
    reg.focus();
  }
}

function clearErrors() {
  formError.hidden = true;
  formError.textContent = "";
  document.querySelectorAll(".error").forEach((el) => {
    el.textContent = "";
  });
}

function showFieldError(name, message) {
  const el = document.querySelector(`[data-error="${name}"]`);
  if (el) el.textContent = message;
}

function selectedContactPreference() {
  return form.querySelector('input[name="contactPreference"]:checked')?.value || "email";
}

function syncPhoneRequirement() {
  const wantsCall = selectedContactPreference() === "phone" || selectedContactPreference() === "both";
  const hint = document.getElementById("phone-required-hint");
  form.phone.required = true;
  const missing = wantsCall && !form.phone.value.trim();
  if (hint) hint.hidden = !missing;
  if (missing) showFieldError("phone", "Ange telefonnummer så vi kan ringa upp er.");
  else if (form.phone.value.trim()) showFieldError("phone", "");
}

function collectPayload() {
  return {
    companyName: form.companyName.value,
    contactName: form.contactName.value,
    email: form.email.value,
    phone: form.phone.value,
    city: form.city.value,
    saleTiming: form.querySelector('input[name="saleTiming"]:checked')?.value || "",
    contactPreference: selectedContactPreference(),
    website: form.website.value,
    cars: [...carsEl.querySelectorAll(".car")].map((car) => ({
      registrationNumber: car.querySelector(".reg").value,
      mileage: car.querySelector(".mileage").value,
      remainingDebt: car.querySelector(".debt").value,
      remainingDebtVat: selectedValue(car, "remainingDebtVat") || "inkl",
      towbar: selectedValue(car, "towbar"),
      summerWinterWheels: selectedValue(car, "summerWinterWheels"),
      vatLeasing: selectedValue(car, "vatLeasing"),
      twoKeys: selectedValue(car, "twoKeys"),
      serviceHistory: selectedValue(car, "serviceHistory"),
      notes: car.querySelector(".notes").value,
    })),
  };
}

const caseModal = document.getElementById("case-login-modal");
const caseForm = document.getElementById("case-login-form");
const caseError = document.getElementById("case-login-error");

function openCaseLogin() {
  caseModal.hidden = false;
  document.getElementById("caseCode").focus();
}

function closeCaseLogin() {
  caseModal.hidden = true;
  caseError.hidden = true;
}

document.getElementById("open-case-login").addEventListener("click", openCaseLogin);
if (new URLSearchParams(window.location.search).get("login") === "1") openCaseLogin();
document.getElementById("close-case-login").addEventListener("click", closeCaseLogin);
caseModal.addEventListener("click", (event) => {
  if (event.target === caseModal) closeCaseLogin();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !caseModal.hidden) closeCaseLogin();
});

caseForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  caseError.hidden = true;
  try {
    const response = await fetch("/api/case-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caseCode: caseForm.caseCode.value,
        email: caseForm.email.value,
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      caseError.hidden = false;
      caseError.textContent = data.error || "Kunde inte öppna ärendet.";
      return;
    }
    window.location.href = data.redirectTo;
  } catch {
    caseError.hidden = false;
    caseError.textContent = "Kunde inte logga in just nu. Försök igen.";
  }
});

addCarBtn.addEventListener("click", () => addCar(true));
addCar();
form.querySelectorAll('input[name="contactPreference"]').forEach((input) => {
  input.addEventListener("change", syncPhoneRequirement);
});
form.phone.addEventListener("input", syncPhoneRequirement);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearErrors();
  syncPhoneRequirement();
  const phoneHint = document.getElementById("phone-required-hint");
  if (phoneHint && !phoneHint.hidden) {
    form.phone.focus();
    submitBtn.disabled = false;
    updateSubmitLabel();
    return;
  }
  submitBtn.disabled = true;
  submitBtn.textContent = "Skickar…";

  try {
    const response = await fetch("/api/submissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(collectPayload()),
    });
    const data = await response.json();
    if (!response.ok) {
      Object.entries(data.errors || {}).forEach(([key, message]) => showFieldError(key, message));
      (data.cars || []).forEach((carErrors, index) => {
        const car = carsEl.querySelectorAll(".car")[index];
        if (!car) return;
        const entries = Object.entries(carErrors || {});
        if (entries.length) setCarCollapsed(car, false);
        entries.forEach(([key, message]) => {
          const el = car.querySelector(`[data-car-error="${key}"]`);
          if (el) el.textContent = message;
        });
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
    updateSubmitLabel();
  }
});
