// Email list sign-up (footer, thank-you page, pop-up). The pop-up shows once a visitor has looked around a bit
// (20 seconds or half a page), at most once every 2 weeks, and never again after they join.
(() => {
  const KEY = "vc_join";
  const get = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { return {}; } };
  const set = v => { try { localStorage.setItem(KEY, JSON.stringify({ ...get(), ...v })); } catch (e) {} };

  document.querySelectorAll("form[data-join]").forEach(form => form.addEventListener("submit", async e => {
    e.preventDefault();
    const msg = form.querySelector(".vc-join-msg"), btn = form.querySelector("button[type=submit]");
    const email = form.email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) { msg.className = "vc-join-msg err"; msg.textContent = "Please enter a valid email."; return; }
    btn.disabled = true; msg.className = "vc-join-msg"; msg.textContent = "Joining…";
    try {
      const r = await fetch("/subscribe", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, source: form.dataset.join, website: form.website.value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "That didn't go through. Try again.");
      set({ joined: Date.now() });
      msg.className = "vc-join-msg ok";
      msg.innerHTML = d.code ? `You're in! Your 10% code: <span class="vc-code"></span><br>We emailed it to you too. Enter it at checkout.` : "You're in! Watch your inbox.";
      if (d.code) msg.querySelector(".vc-code").textContent = d.code;
      form.querySelector(".vc-join-row").hidden = true;
    } catch (err) { msg.className = "vc-join-msg err"; msg.textContent = err.message; btn.disabled = false; }
  }));

  const pop = document.getElementById("vcPop");
  if (!pop) return;
  const s = get();
  if (s.joined || (s.closed && Date.now() - s.closed < 14 * 864e5)) return;
  let shown = false;
  const show = () => { if (shown) return; shown = true; pop.hidden = false; };
  setTimeout(show, 20000);
  addEventListener("scroll", () => { if (scrollY > (document.body.scrollHeight - innerHeight) * 0.5 && scrollY > 600) show(); }, { passive: true });
  pop.querySelector("[data-close]").addEventListener("click", () => { pop.hidden = true; set({ closed: Date.now() }); });
  addEventListener("keydown", e => { if (e.key === "Escape" && !pop.hidden) { pop.hidden = true; set({ closed: Date.now() }); } });
})();
