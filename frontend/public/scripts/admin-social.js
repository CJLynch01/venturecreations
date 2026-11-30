// Social page: pick pictures (in order), and each platform gets them resized to its shape in the browser,
// ready to share to the app (phones) or download. Captions copy with one tap.
(() => {
  const data = JSON.parse(document.getElementById("soData").textContent);
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const form = $("#soForm"), pics = $("#soPics"), pickedBox = $("#soPicked");
  let picked = $$("input[name=photos]", pickedBox).map(i => i.value);

  // ---- picking ----
  function showPicked() {
    $$(".so-pic", pics).forEach(b => {
      const n = picked.indexOf(b.dataset.src);
      b.setAttribute("aria-pressed", n >= 0);
      b.querySelector("b").textContent = n >= 0 ? n + 1 : "";
    });
    pickedBox.innerHTML = "";
    picked.forEach(src => { const i = document.createElement("input"); i.type = "hidden"; i.name = "photos"; i.value = src; pickedBox.append(i); });
  }
  pics.addEventListener("click", e => {
    const b = e.target.closest(".so-pic"); if (!b) return;
    const src = b.dataset.src, n = picked.indexOf(src);
    const note = document.getElementById("soPickMsg");
    if (n >= 0) picked.splice(n, 1);
    else if (picked.length >= 5) { note.textContent = "That's 5, the most a post uses. Tap one to take it out first."; return; }
    else picked.push(src);
    note.textContent = "";
    showPicked(); renderAll();
  });

  // ---- making the pictures ----
  const cache = new Map();
  const load = src => {
    if (!cache.has(src)) cache.set(src, new Promise((ok, no) => {
      const img = new Image();
      img.onload = () => ok(img); img.onerror = () => no(new Error("A picture didn't load."));
      img.src = "/admin/social/picture?u=" + encodeURIComponent(src);
    }));
    return cache.get(src);
  };
  const fit = () => ($("input[name=fit]:checked") || {}).value || "fill";
  const nameOnPin = () => $("input[name=nameOnPin]").checked;

  function draw(img, w, h, mode, label) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d");
    const cover = Math.max(w / img.width, h / img.height), contain = Math.min(w / img.width, h / img.height);
    if (mode === "whole") {
      // the same photo, blurred and filling the frame behind the whole photo
      x.filter = "blur(28px) brightness(0.9)";
      x.drawImage(img, (w - img.width * cover) / 2, (h - img.height * cover) / 2, img.width * cover, img.height * cover);
      x.filter = "none";
      x.drawImage(img, (w - img.width * contain) / 2, (h - img.height * contain) / 2, img.width * contain, img.height * contain);
    } else {
      x.drawImage(img, (w - img.width * cover) / 2, (h - img.height * cover) / 2, img.width * cover, img.height * cover);
    }
    if (label) {
      const band = Math.round(h * 0.13);
      x.fillStyle = "rgba(20,22,32,0.78)"; x.fillRect(0, h - band, w, band);
      x.fillStyle = "#fff"; x.textAlign = "center"; x.textBaseline = "middle";
      let size = Math.round(band * 0.36);
      x.font = `600 ${size}px Georgia, serif`;
      while (x.measureText(label).width > w * 0.9 && size > 18) { size -= 2; x.font = `600 ${size}px Georgia, serif`; }
      x.fillText(label, w / 2, h - band * 0.58);
      x.font = `400 ${Math.round(band * 0.17)}px system-ui, sans-serif`;
      x.fillText("venturecreations.net", w / 2, h - band * 0.2);
    }
    return c;
  }

  // A wide picture (like a blog cover) on a tall platform: instead of cropping it, put the whole picture at the
  // top and fill the rest with the next picked pictures, with the site name at the bottom.
  const isWideForTall = (img, w, h) => h > w * 1.15 && img.width / img.height > 1.15;
  function poster(img, others, w, h, label) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d"), m = Math.round(w * 0.04), foot = Math.round(h * 0.07);
    x.fillStyle = "#f4f5f8"; x.fillRect(0, 0, w, h);
    // The title on top (wrapped to up to 3 lines), when "title on the Pinterest cover" is ticked
    let y = m;
    if (label) {
      let size = Math.round(w * 0.075), lines;
      const wrap = () => { x.font = `400 ${size}px Georgia, serif`; const out = []; let line = "";
        for (const word of label.split(/\s+/)) { const t = line ? line + " " + word : word; if (x.measureText(t).width > w - 2 * m && line) { out.push(line); line = word; } else line = t; }
        out.push(line); return out; };
      while ((lines = wrap()).length > 3 && size > 28) size -= 4;
      x.fillStyle = "#1c2233"; x.textAlign = "center"; x.textBaseline = "top";
      y = m * 1.5;
      for (const l of lines) { x.fillText(l, w / 2, y); y += size * 1.18; }
      y += m * 0.6;
    }
    const iw = w - 2 * m, ih = Math.round(iw * img.height / img.width);
    x.drawImage(img, m, y, iw, ih);
    const top = y + ih + m, room = h - top - foot - m, tiles = others.slice(0, 2);
    const coverIn = (im, bx, by, bw, bh) => {
      const s = Math.max(bw / im.width, bh / im.height);
      x.save(); x.beginPath(); x.rect(bx, by, bw, bh); x.clip();
      x.drawImage(im, bx + (bw - im.width * s) / 2, by + (bh - im.height * s) / 2, im.width * s, im.height * s); x.restore();
    };
    if (tiles.length && room > h * 0.2) {
      const tw = (iw - m * (tiles.length - 1)) / tiles.length;
      tiles.forEach((im, i) => coverIn(im, m + i * (tw + m), top, tw, room));
    }
    x.fillStyle = "#1c2233"; x.textAlign = "center"; x.textBaseline = "middle";
    x.font = `400 ${Math.round(foot * 0.42)}px Georgia, serif`;
    x.fillText("venturecreations.net", w / 2, h - foot / 2 - m / 3);
    return c;
  }

  // Records the pictures as a video: each one shows for 2.5 s with a soft fade into the next (MP4 when the browser can)
  async function slideshow(frames, key, say) {
    const w = frames[0].width, h = frames[0].height, hold = 2500, fade = 500, fps = 30;
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d");
    const type = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find(t => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(c.captureStream(fps), { mimeType: type, videoBitsPerSecond: 6e6 });
    const chunks = []; rec.ondataavailable = ev => ev.data.size && chunks.push(ev.data);
    const done = new Promise(r => { rec.onstop = r; });
    x.drawImage(frames[0], 0, 0); rec.start(250);
    const total = frames.length * hold, t0 = performance.now();
    await new Promise(finish => {
      const tick = () => {
        const t = performance.now() - t0;
        if (t >= total) return finish();
        const i = Math.floor(t / hold), into = t - i * hold;
        x.globalAlpha = 1; x.drawImage(frames[i], 0, 0);
        if (into > hold - fade && frames[i + 1]) { x.globalAlpha = (into - (hold - fade)) / fade; x.drawImage(frames[i + 1], 0, 0); x.globalAlpha = 1; }
        say(`Making the video… ${Math.min(99, Math.round(t / total * 100))}%`);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    rec.stop(); await done;
    const ext = type.startsWith("video/mp4") ? "mp4" : "webm";
    return new File(chunks, `${data.slug}-${key}-slideshow.${ext}`, { type: type.split(";")[0] });
  }

  const made = new Map();   // platform -> [canvas]
  async function render(sec) {
    const key = sec.dataset.platform, w = +sec.dataset.w, h = +sec.dataset.h, max = +sec.dataset.max;
    const strip = $(".so-strip", sec), msg = $("[data-msg]", sec);
    const list = picked.slice(0, max);
    strip.innerHTML = ""; made.set(key, []);
    msg.textContent = picked.length > max ? `${key === "x" ? "X" : sec.querySelector("h2").textContent} takes ${max}; the first ${max} are used.` : "";
    const canvases = [];
    const imgs = await Promise.all(list.map(src => load(src).catch(e => e)));
    for (const [i, img] of imgs.entries()) {
      try {
        if (img instanceof Error) throw img;
        const c = isWideForTall(img, w, h)
          ? poster(img, imgs.slice(i + 1).filter(m => !(m instanceof Error)), w, h, key === "pinterest" && i === 0 && nameOnPin() ? data.name : "")
          : draw(img, w, h, fit(), key === "pinterest" && i === 0 && nameOnPin() ? data.name : "");
        canvases.push(c);
        const view = document.createElement("img");
        view.alt = `${key} picture ${i + 1}`; view.src = c.toDataURL("image/jpeg", 0.7);
        strip.append(view);
      } catch (e) { msg.textContent = e.message; }
    }
    made.set(key, canvases);
  }
  let timer;
  function renderAll() { clearTimeout(timer); timer = setTimeout(() => $$(".so-plat").forEach(render), 150); }

  const toFiles = async key => Promise.all((made.get(key) || []).map((c, i) => new Promise(ok =>
    c.toBlob(b => ok(new File([b], `${data.slug}-${key}-${i + 1}.jpg`, { type: "image/jpeg" })), "image/jpeg", 0.92))));

  // ---- buttons ----
  document.addEventListener("click", async e => {
    const sec = e.target.closest(".so-plat");
    const say = t => { if (sec) $("[data-msg]", sec).textContent = t; };

    if (e.target.closest("[data-download]")) {
      const files = await toFiles(sec.dataset.platform);
      if (!files.length) return say("Pick pictures first.");
      for (const f of files) {
        const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name;
        document.body.append(a); a.click(); a.remove();
        await new Promise(r => setTimeout(r, 350));
      }
      say(`${files.length} picture${files.length === 1 ? "" : "s"} downloaded.`);
    }

    // A slideshow video of the picked pictures (Pinterest's free stand-in for a carousel; also Reels/TikTok)
    const slideBtn = e.target.closest("[data-slideshow]");
    if (slideBtn) {
      const frames = made.get(sec.dataset.platform) || [];
      if (frames.length < 2) return say("Pick at least 2 pictures for a slideshow.");
      if (!window.MediaRecorder) return say("This browser can't make videos. Try Chrome.");
      slideBtn.disabled = true;
      try {
        const file = await slideshow(frames, sec.dataset.platform, say);
        const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name;
        document.body.append(a); a.click(); a.remove();
        say(`Slideshow video downloaded (${file.name}). Upload it like a picture, with the same title, description and link.`);
      } catch (err) { say("Couldn't make the video: " + err.message); }
      slideBtn.disabled = false;
    }

    if (e.target.closest("[data-share]")) {
      const files = await toFiles(sec.dataset.platform);
      if (!files.length) return say("Pick pictures first.");
      const text = $(".so-text", sec).value;
      if (navigator.canShare && navigator.canShare({ files })) {
        try { await navigator.clipboard.writeText(text); } catch (err) {}
        try { await navigator.share({ files, text }); say("Caption copied too. Paste it in if the app didn't fill it."); }
        catch (err) { if (err.name !== "AbortError") say("Sharing didn't work here. Use Download instead."); }
      } else say("Sharing to apps works on a phone or tablet. On a computer, use Download pictures.");
    }

    const copy = e.target.closest("[data-copy],[data-copy-text]");
    if (copy) {
      const text = copy.dataset.copyText || $(copy.dataset.copy).value;
      try { await navigator.clipboard.writeText(text); const was = copy.textContent; copy.textContent = "Copied ✓"; setTimeout(() => { copy.textContent = was; }, 1400); }
      catch (err) { say("Couldn't copy. Select the text and copy it."); }
    }

    if (e.target.closest("[data-reset]")) {
      const key = sec.dataset.platform, auto = data.auto[key] || {};
      const ta = $(".so-text", sec); ta.value = auto.text || ""; form[`cap_${key}_edited`].value = "0"; count(ta);
      if (key === "pinterest" && form.title_pinterest) { form.title_pinterest.value = auto.title || ""; form.title_pinterest_edited.value = "0"; }
      say("Written for you again. Save to keep it.");
    }
  });

  // caption edits are remembered when she saves; the count turns red past the platform's limit
  function count(ta) {
    const out = $("[data-count]", ta.closest(".so-plat")), max = +ta.dataset.chars;
    out.textContent = `${ta.value.length} / ${max}`; out.classList.toggle("over", ta.value.length > max);
  }
  $$(".so-text").forEach(ta => { count(ta); ta.addEventListener("input", () => { form[`${ta.name}_edited`].value = "1"; count(ta); }); });
  if (form.title_pinterest) form.title_pinterest.addEventListener("input", () => { form.title_pinterest_edited.value = "1"; });
  $$("input[name=fit], input[name=nameOnPin]").forEach(i => i.addEventListener("change", renderAll));

  showPicked(); renderAll();
})();

// ---- short videos: upload with progress; share or download the one picked ----
(() => {
  const data = JSON.parse(document.getElementById("soData").textContent);
  const input = document.getElementById("soVideo"), prog = document.getElementById("soVidProg"), msg = document.getElementById("soVidMsg");
  if (input) input.addEventListener("change", () => {
    const f = input.files[0]; if (!f) return;
    const body = new FormData(); body.append("video", f);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/admin/products/${data.productId}/social/video`);
    prog.hidden = false; prog.value = 0; msg.textContent = "Uploading…";
    xhr.upload.onprogress = e => { if (e.lengthComputable) { prog.value = Math.round(e.loaded / e.total * 100); msg.textContent = `Uploading… ${prog.value}%`; } };
    xhr.onload = () => {
      let r = {}; try { r = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status === 200) { msg.textContent = "Uploaded."; location.hash = "videos"; location.reload(); }
      else { prog.hidden = true; msg.textContent = r.error || "The upload didn't go through. Try again."; }
    };
    xhr.onerror = () => { prog.hidden = true; msg.textContent = "The upload didn't go through. Check the connection and try again."; };
    xhr.send(body);
    input.value = "";
  });

  const picked = () => (document.querySelector("input[name=videoPick]:checked") || {}).value;
  async function videoFile() {
    const url = picked(); if (!url) return null;
    const r = await fetch("/admin/social/picture?u=" + encodeURIComponent(url));
    if (!r.ok) throw new Error("Couldn't get the video.");
    const blob = await r.blob(), ext = (url.match(/\.(\w+)$/) || [, "mp4"])[1];
    return new File([blob], `${data.slug}-video.${ext}`, { type: blob.type || "video/mp4" });
  }
  document.addEventListener("click", async e => {
    const share = e.target.closest("[data-share-video]"), dl = e.target.closest("[data-download-video]");
    if (!share && !dl) return;
    const sec = e.target.closest(".so-plat"), say = t => { sec.querySelector("[data-msg]").textContent = t; };
    say("Getting the video…");
    try {
      const f = await videoFile(); if (!f) return say("Upload a video first.");
      if (dl) { const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); return say("Video downloaded."); }
      const text = sec.querySelector(".so-text").value;
      if (navigator.canShare && navigator.canShare({ files: [f] })) {
        try { await navigator.clipboard.writeText(text); } catch (err) {}
        try { await navigator.share({ files: [f], text }); say("Caption copied too. Paste it in if the app didn't fill it."); }
        catch (err) { say(err.name === "AbortError" ? "" : "Sharing didn't work here. Use Download the video."); }
      } else say("Sharing to apps works on a phone or tablet. On a computer, use Download the video.");
    } catch (err) { say(err.message); }
  });
})();
