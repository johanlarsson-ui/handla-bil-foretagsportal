const view = document.getElementById("bid-view");
const token = window.location.pathname.split("/").pop();

function formatNumber(value) {
  if (value === null || value === undefined || value === "") return "–";
  return Number(value).toLocaleString("sv-SE");
}

function formatDate(value) {
  if (!value) return "";
  const [year, month, day] = String(value).split("-").map(Number);
  const months = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];
  if (!year || !month || !day) return value;
  return `${day} ${months[month - 1]} ${year}`;
}

function decisionLabel(decision) {
  if (decision === "accepted") return "Bud accepterat – vi hör av oss om upphämtning och avtal";
  if (decision === "counter") return "Motbud eller fråga skickad – vi återkommer";
  if (decision === "declined") return "Budet är avböjt";
  return "";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function render(data) {
  const openBids = data.cars.filter((car) => car.bid && !car.bid.expired && !car.customerDecision);
  const showAcceptAll = openBids.length > 1;

  const cars = data.cars
    .map((car) => {
      const bidBlock = car.bid
        ? `
          <div class="bid-box">
            <p class="bid-amount">${formatNumber(car.bid.amount)} kr <span>${car.isVatCar ? "inkl. moms" : car.vatLeasing === "VMB" ? "VMB" : ""}</span></p>
            ${car.isVatCar ? `<p class="help"><strong>${formatNumber(car.bid.amountExclVat)} kr exkl. moms</strong> · Vanlig moms (25 %)</p>` : car.vatLeasing === "VMB" ? `<p class="help">Vinstmarginalbeskattning (VMB) – ingen momsuppdelning</p>` : ""}
            <p class="help">Giltigt t.o.m. ${formatDate(car.bid.validUntil)}${car.bid.expired ? " · Budet har gått ut" : ""}</p>
            ${car.bid.comment ? `<p>${escapeHtml(car.bid.comment)}</p>` : ""}
            ${
              car.remainingDebt != null
                ? `${car.vatLeasing === "VMB"
                    ? `<p class="help">Restskuld: ${formatNumber(car.remainingDebt)} kr</p>`
                    : `<p class="help">Restskuld: ${formatNumber(car.remainingDebtInclVat)} kr inkl. moms · ${formatNumber(car.remainingDebtExclVat)} kr exkl. moms</p>`}
                   <p class="net">Netto kvar efter restskuld: <strong>${formatNumber(car.bid.netAfterDebt)} kr${car.isVatCar ? " inkl. moms" : ""}</strong>${car.bid.netAfterDebtExclVat != null ? ` · ${formatNumber(car.bid.netAfterDebtExclVat)} kr exkl. moms` : ""} <span class="help">(Bud − restskuld${car.vatLeasing === "VMB" ? "" : " inkl. moms"})</span></p>`
                : ""
            }
          </div>
        `
        : `<p class="status-banner">Under värdering – vi återkommer snart med bud</p>`;

      const decision = car.customerDecision
        ? `<p class="decision-ok">${decisionLabel(car.customerDecision.decision)}</p>
           ${car.customerDecision.comment ? `<p class="help">Ert meddelande: ${escapeHtml(car.customerDecision.comment)}</p>` : ""}
           ${car.customerDecision.counterAmount != null ? `<p class="help">Ert motbud: ${formatNumber(car.customerDecision.counterAmount)} kr</p>` : ""}
           ${car.customerDecision.pickupDate ? `<p class="help">Önskad hämtning: ${escapeHtml(car.customerDecision.pickupDate)}</p>` : ""}`
        : "";

      const actions =
        car.bid && !car.customerDecision
          ? `
            <div class="bid-actions" data-car="${car.id}">
              ${
                car.bid.expired
                  ? `<p class="help">Budet har gått ut. Kontakta vårt inköpsteam om ni vill ha ett nytt bud.</p>`
                  : `
                    <div class="field">
                      <label>Önskad hämtningsdag / kommentar (valfritt)</label>
                      <input class="accept-comment" maxlength="500" placeholder="T.ex. hämtning nästa vecka" />
                    </div>
                    <button type="button" class="btn btn-primary accept-bid">Acceptera bud</button>
                  `
              }
              <button type="button" class="btn btn-ghost toggle-counter">Ställ fråga / lämna motbud</button>
              <div class="counter-box" hidden>
                <div class="field">
                  <label>Motbud (kr)</label>
                  <input class="counter-amount" inputmode="numeric" placeholder="T.ex. 195 000" />
                </div>
                <div class="field">
                  <label>Meddelande</label>
                  <input class="counter-comment" maxlength="500" placeholder="Kort fråga eller kommentar" />
                </div>
                <button type="button" class="btn btn-primary send-counter">Skicka motbud / fråga</button>
              </div>
              <button type="button" class="btn btn-ghost toggle-decline">Avböj</button>
              <div class="decline-box" hidden>
                <div class="field">
                  <label>Anledning (valfritt)</label>
                  <input class="decline-comment" maxlength="500" />
                </div>
                <button type="button" class="btn btn-ghost send-decline">Bekräfta avböj</button>
              </div>
              <p class="error car-error"></p>
            </div>
          `
          : "";

      return `
        <article class="confirm-car bid-car">
          <strong>${escapeHtml(car.registrationNumber)}</strong>
          <div class="meta">
            <span class="pill">${formatNumber(car.mileage)} mil</span>
            ${car.remainingDebt != null ? (car.vatLeasing === "VMB" ? `<span class="pill">Restskuld ${formatNumber(car.remainingDebt)} kr</span>` : `<span class="pill">Restskuld ${formatNumber(car.remainingDebtInclVat)} kr inkl. / ${formatNumber(car.remainingDebtExclVat)} kr exkl. moms</span>`) : ""}
          </div>
          ${bidBlock}
          ${decision}
          ${actions}
        </article>
      `;
    })
    .join("");

  view.innerHTML = `
    <h2>${escapeHtml(data.companyName)}</h2>
    <p class="help">${escapeHtml(data.contactName)}${data.city ? ` · ${escapeHtml(data.city)}` : ""}</p>
    ${
      data.hasPublishedBids
        ? ""
        : `<p class="status-banner">Under värdering – vi återkommer snart med bud</p>`
    }
    ${
      data.totals && data.totals.carCount > 1
        ? `<div class="totals">
            <strong>Totalsumma för alla bilar: ${formatNumber(data.totals.bidAmount)} kr</strong>
            ${data.totals.anyVatCar ? `<p>Momsbilar: ${formatNumber(data.totals.vatBidInclVat)} kr inkl. moms · ${formatNumber(data.totals.vatBidExclVat)} kr exkl. moms (25 %)</p>` : ""}
            ${data.totals.anyVatCar && data.totals.vmbBid ? `<p>Övriga (VMB/ej angivet): ${formatNumber(data.totals.vmbBid)} kr</p>` : ""}
            ${
              data.totals.netAfterDebt != null
                ? `<p>Totalt netto efter restskuld: ${formatNumber(data.totals.netAfterDebt)} kr</p>`
                : ""
            }
          </div>`
        : ""
    }
    ${
      showAcceptAll
        ? `<div class="accept-all">
            <div class="field">
              <label>Önskad hämtningsdag / kommentar för alla bilar (valfritt)</label>
              <input id="accept-all-comment" maxlength="500" />
            </div>
            <button type="button" class="btn btn-primary" id="accept-all">Acceptera alla bud</button>
            <p class="error" id="accept-all-error"></p>
          </div>`
        : ""
    }
    <div class="confirm-list" style="margin-top: 14px;">${cars}</div>
    <p style="margin: 16px 0 0;">Handla Bil Sverige AB · Uppsala <a href="tel:+46184744250">018-474 42 50</a> · Östersund <a href="tel:+4663123123">063-12 31 23</a></p>
  `;
}

async function load() {
  const response = await fetch(`/api/bids/${token}`);
  const data = await response.json();
  if (!response.ok) {
    view.innerHTML = `<p class="form-error">${escapeHtml(data.error || "Länken är ogiltig.")}</p>`;
    return;
  }
  render(data);
}

async function sendDecision(carId, payload, errorEl) {
  const response = await fetch(`/api/bids/${token}/cars/${carId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) {
    if (errorEl) errorEl.textContent = data.error || "Kunde inte spara svaret.";
    return;
  }
  render(data);
}

view.addEventListener("click", async (event) => {
  const acceptAll = event.target.closest("#accept-all");
  if (acceptAll) {
    const errorEl = document.getElementById("accept-all-error");
    errorEl.textContent = "";
    const response = await fetch(`/api/bids/${token}/accept-all`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comment: document.getElementById("accept-all-comment")?.value || "" }),
    });
    const data = await response.json();
    if (!response.ok) {
      errorEl.textContent = data.error || "Kunde inte acceptera buden.";
      return;
    }
    render(data);
    return;
  }

  const box = event.target.closest(".bid-actions");
  if (!box) return;
  const carId = box.dataset.car;
  const errorEl = box.querySelector(".car-error");
  errorEl.textContent = "";

  if (event.target.closest(".accept-bid")) {
    await sendDecision(
      carId,
      { decision: "accepted", comment: box.querySelector(".accept-comment")?.value || "" },
      errorEl
    );
  }
  if (event.target.closest(".toggle-counter")) {
    box.querySelector(".counter-box").hidden = !box.querySelector(".counter-box").hidden;
  }
  if (event.target.closest(".toggle-decline")) {
    box.querySelector(".decline-box").hidden = !box.querySelector(".decline-box").hidden;
  }
  if (event.target.closest(".send-counter")) {
    await sendDecision(
      carId,
      {
        decision: "counter",
        counterAmount: box.querySelector(".counter-amount").value,
        comment: box.querySelector(".counter-comment").value,
      },
      errorEl
    );
  }
  if (event.target.closest(".send-decline")) {
    await sendDecision(
      carId,
      { decision: "declined", comment: box.querySelector(".decline-comment").value },
      errorEl
    );
  }
});

load().catch(() => {
  view.innerHTML = `<p class="form-error">Kunde inte hämta ärendet just nu.</p>`;
});
