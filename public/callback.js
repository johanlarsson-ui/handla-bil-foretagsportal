(() => {
  const openBtn = document.getElementById("open-callback");
  const modal = document.getElementById("callback-modal");
  if (!openBtn || !modal) return;
  const closeBtn = document.getElementById("close-callback");
  const form = document.getElementById("callback-form");
  const phoneInput = document.getElementById("callbackPhone");
  const nameInput = document.getElementById("callbackName");
  const errEl = document.getElementById("callback-error");
  const okEl = document.getElementById("callback-success");
  const submitBtn = form.querySelector('button[type="submit"]');

  function openModal() {
    errEl.hidden = true;
    okEl.hidden = true;
    form.hidden = false;
    modal.hidden = false;
    setTimeout(() => phoneInput.focus(), 20);
  }
  function closeModal() {
    modal.hidden = true;
  }

  openBtn.addEventListener("click", openModal);
  closeBtn.addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) closeModal();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const phone = phoneInput.value.trim();
    const name = nameInput.value.trim();
    if (phone.length < 5) {
      errEl.textContent = "Ange ett giltigt telefonnummer.";
      errEl.hidden = false;
      phoneInput.focus();
      return;
    }
    submitBtn.disabled = true;
    const prevText = submitBtn.textContent;
    submitBtn.textContent = "Skickar...";
    try {
      const res = await fetch("/api/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, name, page: window.location.pathname }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Kunde inte skicka förfrågan.");
      }
      form.reset();
      form.hidden = true;
      okEl.hidden = false;
    } catch (err) {
      errEl.textContent = err.message || "Något gick fel. Försök igen.";
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  });
})();

(() => {
  const bands = document.querySelectorAll(".reveal-band");
  if (!bands.length || !("IntersectionObserver" in window)) return;
  document.documentElement.classList.add("js-reveal");
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          io.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
  );
  bands.forEach((el) => io.observe(el));
})();
