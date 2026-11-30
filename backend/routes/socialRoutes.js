// routes/socialRoutes.js - admin: each shirt's Social page (pictures sized for every platform, captions,
// what was posted when) and the list of what's due to post. Mounted at /admin.
import express from "express";
import { ensureAdmin } from "../middleware/auth.js";
import Product from "../models/product.js";
import Setting from "../models/Setting.js";
import BlogPost from "../models/BlogPost.js";
import { PLATFORMS, PLATFORM } from "../config/social.js";
import { captionsFor, statusFor, toPostList, savedCaption, inSeason } from "../lib/social.js";
import { isSetUp, offerFor, loadContext, fromPrice } from "../lib/offers.js";
import { withSlugs, siteUrl, productPath } from "../lib/seo.js";
import { socialStats } from "../lib/analytics.js";
import { videoUpload, saveVideo, uploadsEnabled, VIDEO_MAX_MB } from "../lib/uploads.js";
import { Readable } from "stream";

const router = express.Router();
router.use(["/social", "/products/:id/social"], ensureAdmin);

const asList = v => (Array.isArray(v) ? v : v == null ? [] : [v]).map(String);
const mget = (m, k) => (m instanceof Map ? m.get(k) : m?.[k]);
const okUrl = u => /^(https:\/\/|\/)/.test(u);

// Which platforms they use (all of them unless turned off on the To post page)
export async function enabledPlatforms() {
  const v = (await Setting.findOne({ key: "social.platforms" }).lean())?.value;
  return Array.isArray(v) ? v.filter(k => PLATFORM[k]) : PLATFORMS.map(p => p.key);
}

// The lowest price a customer pays, for captions
async function priceOf(p) {
  if (!isSetUp(p)) return { price: p.price, from: false };
  const offer = offerFor(p, await loadContext([p]));
  const low = fromPrice(offer);
  return { price: low ?? p.price, from: offer.some(s => s.sizes.some(x => x.price / 100 !== low)) };
}

// Pictures she can pick from: her photos first, then Printify's mockups (one per color)
function picturesOf(p) {
  const mine = (p.images || []).map(src => ({ src, label: Object.entries(p.colorPhotos instanceof Map ? Object.fromEntries(p.colorPhotos) : (p.colorPhotos || {})).filter(([, u]) => u === src).map(([c]) => c)[0] || "" }));
  const mocks = [];
  for (const st of p.styles || []) {
    const sets = [st.mockups, ...(st.versions || []).map(v => v.mockups)];
    for (const m of sets) for (const [color, src] of Object.entries(m instanceof Map ? Object.fromEntries(m) : (m || {})))
      if (src && !mocks.some(x => x.src === src)) mocks.push({ src, label: color, mockup: true });
  }
  return [...mine, ...mocks.slice(0, 40)];
}

router.get("/products/:id/social", async (req, res) => {
  try {
    const p = withSlugs([await Product.findById(req.params.id)])[0];
    if (!p) return res.status(404).send("Shirt not found");
    const enabled = await enabledPlatforms();
    const url = siteUrl(req).replace(/^http:\/\/(?!localhost|10\.|192\.)/, "https://") + productPath(p);
    const auto = captionsFor(p, { url, ...(await priceOf(p)) });
    const platforms = statusFor(p, enabled).map(s => ({
      ...s,
      title: s.key === "pinterest" ? (savedCaption(p, "pinterest", "title") || auto.pinterest.title) : "",
      text: savedCaption(p, s.key) || auto[s.key].text,
      edited: Boolean(savedCaption(p, s.key) || (s.key === "pinterest" && savedCaption(p, "pinterest", "title"))),
      link: auto[s.key].link || "",
      autoText: auto[s.key].text, autoTitle: auto[s.key].title || "",
    }));
    const pictures = picturesOf(p);
    const stats = await socialStats(90, new Map([[productPath(p), p.name]]), productPath(p)).catch(() => null);
    const picked = (p.social?.photos || []).filter(u => pictures.some(x => x.src === u)).slice(0, 5);
    res.render("admin/productSocial", {
      title: `Social · ${p.name}`, product: p, url, platforms, pictures,
      picked: picked.length ? picked : (p.images || []).slice(0, 5),
      fit: p.social?.fit || "fill", nameOnPin: p.social?.nameOnPin !== false,
      season: inSeason(p), saved: req.query.saved || "", stats,
      videos: p.social?.videos || [], uploadsEnabled: uploadsEnabled(), videoMax: VIDEO_MAX_MB,
    });
  } catch (e) { console.error("Social page:", e); res.status(500).send("Couldn't load the Social page."); }
});

// Save the picked pictures, the picture options and any caption she changed (blank = back to the written-for-her one)
router.post("/products/:id/social", async (req, res) => {
  try {
    const p = await Product.findById(req.params.id);
    if (!p) return res.status(404).send("Shirt not found");
    const b = req.body;
    p.social = p.social || {};
    p.social.photos = asList(b.photos).filter(okUrl).slice(0, 5);
    p.social.fit = b.fit === "whole" ? "whole" : "fill";
    p.social.nameOnPin = b.nameOnPin === "1";
    const caps = new Map();
    for (const pl of PLATFORMS) {
      if (b[`cap_${pl.key}`] != null && b[`cap_${pl.key}_edited`] === "1") caps.set(pl.key, String(b[`cap_${pl.key}`]).slice(0, 5000));
      if (pl.key === "pinterest" && b.title_pinterest_edited === "1") caps.set("pinterest_title", String(b.title_pinterest || "").slice(0, 100));
    }
    // keep edits for platforms not on the page (turned off), replace the rest
    const old = p.social.captions instanceof Map ? p.social.captions : new Map(Object.entries(p.social.captions || {}));
    for (const [k, v] of old) if (!PLATFORM[k.replace(/_title$/, "")] || b[`cap_${k.replace(/_title$/, "")}`] == null) caps.set(k, v);
    for (const [k, v] of [...caps]) if (!String(v).trim()) caps.delete(k);
    p.social.captions = caps;
    p.markModified("social");
    await p.save();
    res.redirect(`/admin/products/${p._id}/social?saved=1`);
  } catch (e) { console.error("Social save:", e); res.status(500).send("Couldn't save."); }
});

// "I posted it" (with the post's link if she has it), and undo
router.post("/products/:id/social/posted", async (req, res) => {
  const key = String(req.body.platform || "");
  if (!PLATFORM[key]) return res.status(400).send("Unknown platform");
  const link = String(req.body.link || "").trim();
  await Product.updateOne({ _id: req.params.id }, { $push: { "social.log": { platform: key, at: new Date(), link: /^https:\/\//.test(link) ? link.slice(0, 500) : "" } } });
  res.redirect(req.body.back === "list" ? "/admin/social?saved=posted" : `/admin/products/${req.params.id}/social?saved=posted#${key}`);
});
router.post("/products/:id/social/undo", async (req, res) => {
  const key = String(req.body.platform || "");
  const p = await Product.findById(req.params.id);
  if (p && PLATFORM[key]) {
    const log = p.social?.log || [];
    const lastIdx = log.map((l, i) => [l, i]).filter(([l]) => l.platform === key).sort((a, b) => new Date(b[0].at) - new Date(a[0].at))[0]?.[1];
    if (lastIdx != null) { log.splice(lastIdx, 1); p.markModified("social"); await p.save(); }
  }
  res.redirect(`/admin/products/${req.params.id}/social#${key}`);
});

// Short videos: upload (the page shows progress), and remove
router.post("/products/:id/social/video", (req, res) => {
  videoUpload(req, res, async err => {
    try {
      if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? `That video is over ${VIDEO_MAX_MB} MB. Trim it or export it smaller.` : "The upload didn't go through. Try again." });
      if (!req.file) return res.status(400).json({ error: "Pick an MP4, MOV or WebM video." });
      const p = await Product.findById(req.params.id);
      if (!p) return res.status(404).json({ error: "Shirt not found" });
      const url = await saveVideo(req.file, p.name);
      p.social = p.social || {};
      p.social.videos = [...(p.social.videos || []), { url, name: String(req.file.originalname || "video").slice(0, 120), size: req.file.size, at: new Date() }].slice(-10);
      p.markModified("social"); await p.save();
      res.json({ url });
    } catch (e) {
      console.error("Video upload:", e);
      res.status(500).json({ error: uploadsEnabled() ? "The upload didn't go through. Try again." : "Uploading needs the AWS keys in Render." });
    }
  });
});
router.post("/products/:id/social/video/remove", async (req, res) => {
  await Product.updateOne({ _id: req.params.id }, { $pull: { "social.videos": { url: String(req.body.url || "") } } });
  res.redirect(`/admin/products/${req.params.id}/social#videos`);
});

// Pictures for the page's canvas come through here, so the browser can resize them (other sites block that)
const PICTURE_HOSTS = /^https:\/\/(venturecreations-images\.s3[.\w-]*\.amazonaws\.com|images-api\.printify\.com|images\.printify\.com|pfy-prod-image-storage\.s3[.\w-]*\.amazonaws\.com)\//;
router.get("/social/picture", async (req, res) => {
  const u = String(req.query.u || "");
  if (u.startsWith("/") && !u.startsWith("//")) return res.redirect(u);
  if (!PICTURE_HOSTS.test(u)) return res.status(400).send("Not one of the shop's pictures.");
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(180000) });
    if (!r.ok) return res.status(502).send("Couldn't get the picture.");
    res.set("Content-Type", r.headers.get("content-type") || "image/jpeg").set("Cache-Control", "private, max-age=3600");
    if (r.headers.get("content-length")) res.set("Content-Length", r.headers.get("content-length"));
    Readable.fromWeb(r.body).pipe(res);   // videos too, without holding them in memory
  } catch (e) { res.status(502).send("Couldn't get the picture."); }
});

// Everything due to post, across all shirts, plus which platforms they use
router.get("/social", async (req, res) => {
  try {
    const enabled = await enabledPlatforms();
    const products = withSlugs(await Product.find({}, { name: 1, images: 1, social: 1, tags: 1, category: 1, seasonalCategory: 1, slug: 1 }).lean());
    const list = toPostList(products, enabled);
    const days = [7, 30, 90, 365].includes(+req.query.days) ? +req.query.days : 30;
    const stats = await socialStats(days, new Map(products.map(p => [productPath(p), p.name])));
    const since = Date.now() - days * 864e5;
    const postsIn = Object.fromEntries(PLATFORMS.map(pl => [pl.key, products.reduce((a, p) => a + (p.social?.log || []).filter(l => l.platform === pl.key && new Date(l.at) >= since).length, 0)]));
    const posted = products.flatMap(p => (p.social?.log || []).map(l => ({ product: p, ...l })))
      .sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 15);
    const feedUrl = siteUrl(req).replace(/^http:\/\/(?!localhost|10\.|192\.)/, "https://") + "/feeds/products.xml";
    // Published blog posts due to share (never shared on a platform, or time to share again)
    const posts = await BlogPost.find({ draft: { $ne: true } }, { title: 1, slug: 1, coverImageUrl: 1, social: 1, createdAt: 1 }).sort({ createdAt: -1 }).lean();
    const postList = posts.map(p => ({ post: p, due: statusFor({ social: p.social, name: "", tags: [] }, enabled).filter(s => s.due) })).filter(x => x.due.length);
    res.render("admin/social", { title: "To post", list, posted, postList, platforms: PLATFORMS, enabled, feedUrl, stats, postsIn, saved: req.query.saved || "" });
  } catch (e) { console.error("Social list:", e); res.status(500).send("Couldn't load the list."); }
});
router.post("/social/platforms", async (req, res) => {
  const on = asList(req.body.on).filter(k => PLATFORM[k]);
  await Setting.updateOne({ key: "social.platforms" }, { $set: { value: on } }, { upsert: true });
  res.redirect("/admin/social?saved=platforms");
});

export default router;
