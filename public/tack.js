const summary = document.getElementById("summary");

function formatNumber(value) {
  if (value === null || value === undefined || value === "") return "–";
  return Number(value).toLocaleString("sv-SE");
}

function pill(label, value) {
  if (!value) return "";
  return `<span class="pill">${label}: ${value}</span>`;
}

async function load() {
  const token = window.location.pathname.split("/").pop();
  try {
    const response = await fetch(`/api/submissions/${token}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Inskicket hittades inte.");

    const wantsCall = data.contactPreference === "phone" || data.contactPreference === "both";
    const heroCopy = document.querySelector(".hero p");
    if (heroCopy && wantsCall) {
      heroCopy.textContent =
        "Vi ringer upp er så snart vi har värderat fordonet eller fordonen, och lägger även in budet i budportalen.";
    }

    const cars = data.cars
      .map(
        (car, index) => `
          <article class="confirm-car">
            <strong>Bil ${index + 1}: ${car.registrationNumber}</strong>
            <div class="meta">
              <span class="pill">${formatNumber(car.mileage)} mil</span>
              ${car.remainingDebt != null ? `<span class="pill">Restskuld ${formatNumber(car.remainingDebt)} kr</span>` : `<span class="pill">Obelånad / restskuld ej angiven</span>`}
              ${pill("Dragkrok", car.towbar)}
              ${pill("S&amp;V-hjul", car.summerWinterWheels)}
              ${pill("Moms/leasing", car.vatLeasing)}
              ${pill("2 nycklar", car.twoKeys)}
              ${pill("Servicehistorik", car.serviceHistory)}
            </div>
            ${car.notes ? `<p class="help">${car.notes}</p>` : ""}
          </article>
        `
      )
      .join("");

    summary.innerHTML = `
      <h2>${data.companyName}</h2>
      <p>${data.contactName} · ${data.email} · ${data.phone}</p>
      <div class="meta">
        ${pill("Ort", data.city)}
        ${pill("Önskad tidpunkt", data.saleTiming)}
        <span class="pill">${data.cars.length} ${data.cars.length === 1 ? "bil" : "bilar"}</span>
      </div>
      <div class="confirm-list" style="margin-top: 14px;">${cars}</div>
      <div class="bid-link-box">
        <p><strong>Spara länken nedan – här dyker era bud upp så fort vi har värderat bilarna</strong></p>
        <p class="case-code-line">Ärendekod: <strong>${data.caseCode}</strong></p>
        <p class="help">Logga in senare med ärendekoden och ${data.email}.</p>
        <p><a href="${data.bidPath}">${window.location.origin}${data.bidPath}</a></p>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="copy-case-code">Kopiera ärendekod</button>
          <button type="button" class="btn btn-ghost" id="copy-bid-link">Kopiera budlänk</button>
        </div>
      </div>
      <p style="margin: 16px 0 0;">Handla Bil Sverige AB · Uppsala <a href="tel:+46184744250">018-474 42 50</a> · Östersund <a href="tel:+4663123123">063-12 31 23</a></p>
    `;
    document.getElementById("copy-bid-link")?.addEventListener("click", async () => {
      await navigator.clipboard.writeText(`${window.location.origin}${data.bidPath}`);
    });
    document.getElementById("copy-case-code")?.addEventListener("click", async () => {
      await navigator.clipboard.writeText(data.caseCode);
    });
  } catch (error) {
    summary.innerHTML = `<p class="form-error">${error.message}</p>`;
  }
}

load();
