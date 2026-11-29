// routes/printifyRoutes.js - admin: Printify connection and Blanks (the shirts we sell Printify-printed designs on).
// Mounted at /admin. Everything is admin-only.
import express from "express";
import { ensureAdmin } from "../middleware/auth.js";
import Blank from "../models/Blank.js";
import Product from "../models/product.js";
import Setting from "../models/Setting.js";
import multer from "multer";
import { savePhotos } from "../lib/uploads.js";
import { colorHex } from "../config/shop.js";
import { vinylShirts } from "../lib/offers.js";
import Order from "../models/Order.js";
import { approve, cancelDraft, redoDraft, checkShipments } from "../lib/printifyOrders.js";
import { orderLabel } from "../lib/orders.js";
import { sendToPrintify, copyDesign, startResync, resyncJob } from "../lib/designs.js";
import {
  printifyEnabled, clearPrintifyCache, shops, channelName, websiteShop, setWebsiteShop,
  TYPES, typeLabel, searchCatalog, blueprint, compareShops, shopOptions, checkCosts, costBySize, sortSizes,
  printArea, uploadDesign, syncStyle, deleteProducts, otherStoreDesigns,
} from "../lib/printify.js";

const router = express.Router();
router.use(["/printify", "/blanks", "/vinyl-shirts", "/products/:id/styles", "/products/:id/print-file", "/products/:id/text-colors", "/products/:id/design-from-printify", "/products/:id/preview", "/products/:id/design-file", "/products/:id/ink-colors", "/approvals"], ensureAdmin);

const asList = v => (Array.isArray(v) ? v : v == null ? [] : [v]).map(String);
const errText = e => e?.message || String(e);

// ---- Printify connection + which store the website uses ----
router.get("/printify", async (req, res) => {
  if (req.query.refresh === "1") clearPrintifyCache();
  const v = { title: "Printify", enabled: printifyEnabled(), list: [], website: null, error: "", channelName, saved: req.query.saved === "1" };
  if (v.enabled) {
    try { v.list = await shops(); v.website = await websiteShop(); } catch (e) { v.error = errText(e); }
  }
  res.render("admin/printify", v);
});

router.post("/printify/store", async (req, res) => {
  try { await setWebsiteShop(req.body.shopId); res.redirect("/admin/printify?saved=1"); }
  catch (e) {
    res.status(400).render("admin/printify", { title: "Printify", enabled: printifyEnabled(), list: await shops().catch(() => []),
      website: await websiteShop().catch(() => null), error: errText(e), channelName, saved: false });
  }
});

// ---- Blanks list ----
router.get("/blanks", async (req, res) => {
  const blanks = await Blank.find().sort({ sort: 1, createdAt: 1 }).lean();
  const website = printifyEnabled() ? await websiteShop().catch(() => null) : null;
  res.render("admin/blanks", { title: "Blanks", blanks, website, enabled: printifyEnabled(), typeLabel, deleted: req.query.deleted === "1" });
});

// Step 1: pick from Printify's catalog (pictures, filtered by type or search words)
router.get("/blanks/add", async (req, res) => {
  const type = TYPES.some(t => t.key === req.query.type) ? req.query.type : "";
  const q = String(req.query.q || "").slice(0, 60);
  let results = [], error = "";
  if (type || q) { try { results = await searchCatalog({ type, q }); } catch (e) { error = errText(e); } }
  res.render("admin/blankAdd", { title: "Add a blank", TYPES, type, q, results, error });
});

// Step 2: compare the print shops for that blank
router.get("/blanks/add/:bp", async (req, res) => {
  try {
    const [bp, rows, website] = await Promise.all([blueprint(req.params.bp), compareShops(req.params.bp), websiteShop()]);
    const type = TYPES.some(t => t.key === req.query.type) ? req.query.type : "";
    res.render("admin/blankShops", { title: bp.title, bp, rows, website, type, TYPES });
  } catch (e) {
    res.status(500).render("admin/blankAdd", { title: "Add a blank", TYPES, type: "", q: "", results: [], error: errText(e) });
  }
});

// "Check prices" on the comparison: one throwaway draft per shop (made and deleted right away). Max 10 shops per click.
router.post("/blanks/add/:bp/prices", async (req, res) => {
  const ids = asList(req.body.ids).map(Number).filter(Boolean).slice(0, 10);
  const out = {};
  for (const id of ids) {
    try {
      const { costs } = await checkCosts(req.params.bp, id);
      const bySize = costBySize(costs);
      const vals = Object.values(bySize);
      out[id] = { from: Math.min(...vals), bySize };
    } catch (e) { out[id] = { error: errText(e) }; if (/website store|token|permission/i.test(errText(e))) break; }
  }
  res.json(out);
});

// Step 3: use this shop -> make the blank, read its costs, then open it for colors and prices
router.post("/blanks/add/:bp", async (req, res) => {
  try {
    const providerId = Number(req.body.providerId);
    const [bp, rows, opts] = await Promise.all([blueprint(req.params.bp), compareShops(req.params.bp), shopOptions(req.params.bp, providerId)]);
    const shop = rows.find(r => r.id === providerId);
    if (!shop) throw new Error("That print shop doesn't make this blank.");
    const type = TYPES.some(t => t.key === req.body.type) ? req.body.type : "tee";
    const blank = new Blank({
      name: typeLabel(type) === "Other" ? bp.title : `${bp.brand} ${bp.model}`.trim(),
      type, blueprintId: bp.id, blueprintTitle: bp.title, brand: bp.brand, model: bp.model, image: bp.image,
      providerId, providerTitle: shop.title, productionDays: shop.days ?? undefined, shipping: opts.shipping || undefined,
      allColors: opts.colors.map(title => ({ title, hex: "" })), colors: [],
      allSizes: opts.sizes, sizes: opts.sizes,
      variants: opts.variants, sort: await Blank.countDocuments(),
    });
    await blank.save();
    try { await fillCosts(blank); } catch (e) { return res.redirect(`/admin/blanks/${blank._id}?costError=${encodeURIComponent(errText(e))}`); }
    res.redirect(`/admin/blanks/${blank._id}?new=1`);
  } catch (e) {
    console.error("Add blank error:", e);
    res.status(500).send(`Couldn't add that blank: ${errText(e)}`);
  }
});

// Read costs (and color swatches) from Printify into a blank. Suggests prices for sizes that don't have one yet.
async function fillCosts(blank) {
  const { costs, hex } = await checkCosts(blank.blueprintId, blank.providerId, blank.colors, { every: true });
  const byId = new Map(costs.map(c => [c.id, c.cost]));
  blank.variants = blank.variants.map(v => ({ id: v.id, color: v.color, size: v.size, cost: byId.get(v.id) ?? v.cost }));
  blank.allColors = blank.allColors.map(c => ({ title: c.title, hex: hex[c.title] || c.hex || "" }));
  const bySize = costBySize(costs);
  for (const [size, cost] of Object.entries(bySize)) {
    if (!blank.prices.get(size)) blank.prices.set(size, Math.ceil((cost + 1200) / 100) * 100 - 1);  // cost + $12, ending in .99
  }
  blank.costsAt = new Date();
  await blank.save();
}

// ---- One blank: colors, sizes, prices ----
router.get("/blanks/:id", async (req, res) => {
  const blank = await Blank.findById(req.params.id).lean().catch(() => null);
  if (!blank) return res.redirect("/admin/blanks");
  const cost = {};
  (blank.variants || []).forEach(v => {
    if (!v.cost || (blank.colors.length && !blank.colors.includes(v.color))) return;
    cost[v.size] = Math.max(cost[v.size] || 0, v.cost);
  });
  const designCount = await Product.countDocuments({ "styles.blank": blank._id, $or: [{ "printifyImage.id": { $exists: true } }, { "versions.0": { $exists: true } }] });
  res.render("admin/blankEdit", {
    title: blank.name, blank, cost, sizes: sortSizes(blank.allSizes || []), TYPES,
    isNew: req.query.new === "1", saved: req.query.saved === "1", costError: req.query.costError || "", refreshed: req.query.refreshed === "1",
    designCount, resync: resyncJob.blankId === String(blank._id) ? resyncJob : null,
  });
});

// Apply the edit form (name, kind, colors, sizes, prices, shown or hidden) to a blank
function applyForm(blank, b) {
  blank.name = String(b.name || blank.name).trim().slice(0, 80) || blank.name;
  if (TYPES.some(t => t.key === b.type) || b.type === "other") blank.type = b.type;
  const allColors = blank.allColors.map(c => c.title);
  blank.colors = asList(b.colors).filter(c => allColors.includes(c));
  blank.sizes = sortSizes(asList(b.sizes).filter(s => blank.allSizes.includes(s)));
  for (const s of blank.allSizes) {
    const v = parseFloat(b[`price_${s}`]);
    if (Number.isFinite(v) && v > 0) blank.prices.set(s, Math.round(v * 100)); else blank.prices.delete(s);
  }
  blank.active = b.active === "1";
}

router.post("/blanks/:id", async (req, res) => {
  const blank = await Blank.findById(req.params.id).catch(() => null);
  if (!blank) return res.redirect("/admin/blanks");
  applyForm(blank, req.body);
  await blank.save();
  res.redirect(`/admin/blanks/${blank._id}?saved=1`);
});

router.post("/blanks/:id/costs", async (req, res) => {
  const blank = await Blank.findById(req.params.id).catch(() => null);
  if (!blank) return res.redirect("/admin/blanks");
  if (req.body && req.body.name) { applyForm(blank, req.body); await blank.save(); }  // save her picks first, then check those colors
  try { await fillCosts(blank); res.redirect(`/admin/blanks/${blank._id}?refreshed=1`); }
  catch (e) { res.redirect(`/admin/blanks/${blank._id}?costError=${encodeURIComponent(errText(e))}`); }
});

// Send every design on this blank to Printify again (new colors, prices) - runs in the background
router.post("/blanks/:id/resync", async (req, res) => {
  try { await startResync(req.params.id); res.redirect(`/admin/blanks/${req.params.id}#resync`); }
  catch (e) { res.redirect(`/admin/blanks/${req.params.id}?costError=${encodeURIComponent(errText(e))}`); }
});
router.get("/blanks/:id/resync/status", (req, res) => res.json(resyncJob));

router.post("/blanks/:id/delete", async (req, res) => {
  await Blank.findByIdAndDelete(req.params.id).catch(() => null);
  res.redirect("/admin/blanks?deleted=1");
});

// ---- Vinyl shirts: the blank shirts Elisha has on hand for vinyl (checkboxes, no counts; list lives in lib/offers.js) ----

router.get("/vinyl-shirts", async (req, res) => {
  res.render("admin/vinylShirts", { title: "Vinyl shirts", v: await vinylShirts(), saved: req.query.saved === "1" });
});

router.post("/vinyl-shirts", async (req, res) => {
  const b = req.body, cur = await vinylShirts();
  let colors = asList(b.colorName).map((name, i) => ({ name: name.trim().slice(0, 40), hex: /^#[0-9a-f]{6}$/i.test(asList(b.colorHex)[i] || "") ? asList(b.colorHex)[i] : colorHex(name) }))
    .filter(c => c.name);
  const add = String(b.newColor || "").trim().slice(0, 40);
  if (add && !colors.some(c => c.name.toLowerCase() === add.toLowerCase())) colors.push({ name: add, hex: /^#[0-9a-f]{6}$/i.test(b.newHex || "") ? b.newHex : colorHex(add) });
  const remove = asList(b.remove);
  colors = colors.filter(c => !remove.includes(c.name));
  const sizes = cur.sizes;
  const on = new Set(asList(b.on));
  const off = colors.flatMap(c => sizes.filter(sz => !on.has(`${c.name}|${sz}`)).map(sz => `${c.name}|${sz}`));
  await Setting.findOneAndUpdate({ key: "vinyl.shirts" }, { value: { colors, sizes, off }, updatedAt: new Date() }, { upsert: true });
  res.redirect("/admin/vinyl-shirts?saved=1");
});

// ---- One design: print file, which blanks it's printed on, placement, vinyl ----
const printFileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024, files: 1 },
  fileFilter: (req, f, cb) => cb(null, ["image/png", "image/jpeg"].includes(f.mimetype)) }).single("file");

router.post("/products/:id/print-file", (req, res) => {
  printFileUpload(req, res, async err => {
    try {
      if (err) throw new Error(err.code === "LIMIT_FILE_SIZE" ? "That file is over 60 MB." : err.message);
      if (!req.file) throw new Error("Use a PNG (best, with a see-through background) or a JPG.");
      const product = await Product.findById(req.params.id);
      if (!product) throw new Error("That shirt isn't there anymore.");
      const [url] = await savePhotos([req.file], `print-files/${product.name}`);
      const ver = req.query.version ? product.versions.find(v => v.key === req.query.version) : null;
      if (req.query.version && !ver) throw new Error("That text color isn't on this shirt anymore.");
      const target = ver || product;
      target.printFile = url;
      target.printifyImage = undefined;            // new file: upload it to Printify again on the next send
      await product.save();
      res.json({ url });
    } catch (e) { res.status(400).json({ error: errText(e) }); }
  });
});

async function stylesPage(res, product, extra = {}) {
  const [blanks, vinyl] = await Promise.all([Blank.find({ active: true }).sort({ sort: 1, createdAt: 1 }).lean(), vinylShirts()]);
  const areas = {};
  await Promise.all(blanks.map(async b => { areas[b._id] = await printArea(b.blueprintId, b.providerId).catch(() => ({ width: 3600, height: 4800 })); }));
  const styleOf = id => (product.styles || []).find(s => String(s.blank) === String(id));
  // designs already in her Printify stores, for "copy a design from Printify" (only ones on a blank we have)
  const designs = (await otherStoreDesigns().catch(() => []))
    .filter(d => blanks.some(b => b.blueprintId === d.blueprintId))
    .map(d => ({ id: d.id, title: d.title.length > 70 ? d.title.slice(0, 67) + "…" : d.title, shop: d.shop }));
  res.render("admin/productStyles", { title: `${product.name} - styles`, product, blanks, areas, vinyl, styleOf, typeLabel, designs, ...extra });
}

router.get("/products/:id/styles", async (req, res) => {
  const product = await Product.findById(req.params.id).lean().catch(() => null);
  if (!product) return res.redirect("/admin/products");
  await stylesPage(res, product, { saved: req.query.saved || "", problem: req.query.problem || "" });
});

router.post("/products/:id/styles", async (req, res) => {
  const product = await Product.findById(req.params.id).catch(() => null);
  if (!product) return res.redirect("/admin/products");
  const b = req.body;
  const num = (v, lo, hi, d) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  product.placement = { x: num(b.x, 0, 1, 0.5), y: num(b.y, 0, 1, 0.4), scale: num(b.scale, 0.05, 1.5, 0.8) };
  const chosen = asList(b.blanks);
  const keep = (product.styles || []).filter(s => chosen.includes(String(s.blank)));
  const dropped = (product.styles || []).filter(s => !chosen.includes(String(s.blank)));
  for (const id of chosen) if (!keep.some(s => String(s.blank) === id) && await Blank.exists({ _id: id })) keep.push({ blank: id, products: [] });
  // this design's own prices (blank = use the blank's price)
  for (const st of keep) {
    // prices live on the Edit page now; only change them here if a price table was on this page
    const fields = Object.entries(b).filter(([k]) => { const m = k.match(/^own_([0-9a-f]{24})_(.+)$/); return m && m[1] === String(st.blank); });
    if (fields.length) {
      const own = new Map();
      for (const [k, v] of fields) { const n = parseFloat(v); if (Number.isFinite(n) && n > 0) own.set(k.split("_").slice(2).join("_"), Math.round(n * 100)); }
      st.prices = own;
    }
    // this design's colors: only sent once the color list was on the page (a style ticked before saving has none yet)
    if (b[`colorsShown_${st.blank}`] === "1") {
      const blank = await Blank.findById(st.blank, { colors: 1 }).lean();
      const picked = asList(b[`colors_${st.blank}`]).filter(c => blank?.colors.includes(c));
      st.colors = blank && picked.length === blank.colors.length ? [] : picked;   // all of them = follow the blank
      const bs = await Blank.findById(st.blank, { sizes: 1 }).lean();
      const pickedSizes = asList(b[`sizes_${st.blank}`]).filter(z => bs?.sizes.includes(z));
      st.sizes = bs && pickedSizes.length === bs.sizes.length ? [] : pickedSizes;
    }
  }
  if (keep.some(st => b[`colorsShown_${st.blank}`] === "1" && !(st.colors || []).length && !asList(b[`colors_${st.blank}`]).length)) {
    return res.redirect(`/admin/products/${product._id}/styles?problem=${encodeURIComponent("Pick at least one color for each style (or untick the style).")}`);
  }
  if (keep.some(st => b[`colorsShown_${st.blank}`] === "1" && !asList(b[`sizes_${st.blank}`]).length)) {
    return res.redirect(`/admin/products/${product._id}/styles?problem=${encodeURIComponent("Pick at least one size for each style (or untick the style).")}`);
  }
  product.styles = keep;
  // text color names and swatches can be edited in place
  for (const v of product.versions || []) {
    const n = String(b[`vname_${v.key}`] || "").trim().slice(0, 30); if (n) v.name = n;
    if (/^#[0-9a-f]{6}$/i.test(b[`vhex_${v.key}`] || "")) v.hex = b[`vhex_${v.key}`];
    // shirt colors this ink goes on (all of them ticked = no limit)
    if (b[`vcolorsShown_${v.key}`] === "1") {
      const offered = asList(b[`vcolorsAll_${v.key}`]);
      const picked = asList(b[`vcolors_${v.key}`]).filter(c => offered.includes(c));
      v.shirtColors = picked.length === offered.length ? [] : picked;
    }
  }
  const vinyl = await vinylShirts();
  product.vinyl = { on: b.vinylOn === "1", colors: asList(b.vinylColors).filter(c => vinyl.colors.some(x => x.name === c)), color: String(b.vinylColor || "").trim().slice(0, 40) };
  await product.save();
  if (dropped.length) await deleteProducts(dropped.flatMap(s => [...(s.products || []), ...(s.versions || []).flatMap(v => v.products || [])]));

  if (b.send !== "1") return res.redirect(`/admin/products/${product._id}/styles?saved=1`);
  try {
    await sendToPrintify(product);
    const failed = product.styles.filter(s => s.error || (s.versions || []).some(v => v.error)).length;
    res.redirect(`/admin/products/${product._id}/styles?saved=${failed ? "partial" : "sent"}`);
  } catch (e) {
    res.redirect(`/admin/products/${product._id}/styles?problem=${encodeURIComponent(errText(e))}`);
  }
});

const slug = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "text";

// The design file, served from this site so the admin page can recolor it in the browser (other sites' images can't be read back)
router.get("/products/:id/design-file", async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).lean();
    const v = req.query.version ? (product?.versions || []).find(x => x.key === req.query.version) : null;
    const url = (v || product || {}).printFile || (v || product || {}).printifyImage?.src;
    if (!url || !/^https:\/\//.test(url)) return res.status(404).send("No design file.");
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) return res.status(502).send("Couldn't get the design file.");
    res.set("Content-Type", r.headers.get("content-type") || "image/png").set("Cache-Control", "no-store");
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.status(500).send(errText(e)); }
});

// Ink colors for one-color designs: makes the ink entry (with shirt colors that contrast with it); the page then
// recolors the design file in the browser and uploads it to this ink. The design's current file becomes its first ink.
const lum = hex => { const h = String(hex || "").replace("#", ""); if (h.length < 6) return 0.5;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
async function contrastColors(product, inkHex) {
  const blanks = await Blank.find({ _id: { $in: (product.styles || []).map(s => s.blank) } }, { allColors: 1, colors: 1 }).lean();
  const hex = new Map(); blanks.forEach(b => (b.allColors || []).forEach(c => { if (b.colors.includes(c.title) && c.hex) hex.set(c.title, c.hex); }));
  const L = lum(inkHex);
  return [...hex].filter(([, h]) => Math.abs(lum(h) - L) >= 0.4).map(([name]) => name);
}
router.post("/products/:id/ink-colors", async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) throw new Error("That shirt isn't there anymore.");
    const b = req.body || {};
    const name = String(b.name || "").trim().slice(0, 30), hexIn = /^#[0-9a-f]{6}$/i.test(b.hex || "") ? b.hex : "";
    if (!name || !hexIn) throw new Error("Give the ink a name and a color.");
    if (!(product.styles || []).length) throw new Error("Tick a style and Save first, so the site knows which shirt colors to offer.");
    let source = "";
    if (!product.versions.length) {
      if (!product.printFile && !product.printifyImage?.id) throw new Error("Add the design file first.");
      // the file she has becomes the first ink (named from its color, which the page measured)
      const oName = String(b.originalName || "Original").trim().slice(0, 30), oHex = /^#[0-9a-f]{6}$/i.test(b.originalHex || "") ? b.originalHex : "#888888";
      product.versions.push({ key: slug(oName) || "original", name: oName, hex: oHex, printFile: product.printFile, printifyImage: product.printifyImage, shirtColors: await contrastColors(product, oHex) });
      product.styles.forEach(st => { if ((st.products || []).length) st.versions = [{ key: product.versions[0].key, products: st.products, mockups: st.mockups, syncedAt: st.syncedAt }]; st.products = []; st.mockups = new Map(); });
      product.markModified("styles");
    }
    source = product.versions[0].key;
    let key = slug(name); while (product.versions.some(v => v.key === key)) key += "-2";
    product.versions.push({ key, name, hex: hexIn, shirtColors: await contrastColors(product, hexIn) });
    await product.save();
    res.json({ key, source });
  } catch (e) { res.status(400).json({ error: errText(e) }); }
});

// Text colors: add one (optionally straight from a Printify design), or remove one
router.post("/products/:id/text-colors", async (req, res) => {
  const product = await Product.findById(req.params.id).catch(() => null);
  if (!product) return res.redirect("/admin/products");
  const b = req.body, back = p => res.redirect(`/admin/products/${product._id}/styles${p ? "?problem=" + encodeURIComponent(p) : "?saved=1"}#text-colors`);
  try {
    if (b.remove) {
      const v = product.versions.find(x => x.key === b.remove);
      if (!v) return back();
      product.versions = product.versions.filter(x => x.key !== b.remove);
      const gone = product.styles.flatMap(st => (st.versions || []).filter(x => x.key === b.remove).flatMap(x => x.products || []));
      product.styles.forEach(st => { st.versions = (st.versions || []).filter(x => x.key !== b.remove); });
      product.markModified("styles");
      await product.save();
      await deleteProducts(gone);
      return back();
    }
    const name = String(b.name || "").trim().slice(0, 30);
    if (!name) return back("Give the text color a name, like Yellow.");
    // the first text color: the design she already has becomes "Original" so nothing is lost
    if (!product.versions.length && (product.printFile || product.printifyImage?.id)) {
      product.versions.push({ key: "original", name: "Original", hex: "#888888", printFile: product.printFile, printifyImage: product.printifyImage });
      product.styles.forEach(st => { if ((st.products || []).length) st.versions = [{ key: "original", products: st.products, mockups: st.mockups, syncedAt: st.syncedAt }]; st.products = []; st.mockups = new Map(); });
    }
    let key = slug(name); while (product.versions.some(v => v.key === key)) key += "-2";
    const v = { key, name, hex: /^#[0-9a-f]{6}$/i.test(b.hex || "") ? b.hex : "#888888" };
    if (b.designId) await copyDesign(v, b.designId, product, !product.printFile && !product.versions.length);
    product.versions.push(v);
    product.markModified("styles");
    await product.save();
    back();
  } catch (e) { back(errText(e)); }
});

// The main design straight from a design already in Printify (her Etsy store etc.)
// Exact preview: save the placement, send this style to Printify, and answer with Printify's fresh mockups
// (Printify draws them from the real print file, placement and shirt, so they show what will be printed)
router.post("/products/:id/preview", async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) throw new Error("That shirt isn't there anymore.");
    const b = req.body || {};
    const blank = await Blank.findById(b.blank).catch(() => null);
    if (!blank) throw new Error("Pick a style to preview.");
    const num = (v, lo, hi, d) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
    const pl = product.placement || {};
    product.placement = { x: num(b.x, 0, 1, pl.x ?? 0.5), y: num(b.y, 0, 1, pl.y ?? 0.4), scale: num(b.scale, 0.05, 1.5, pl.scale ?? 0.8) };
    if (!product.styles.some(s => String(s.blank) === String(blank._id))) product.styles.push({ blank: blank._id, products: [] });
    await product.save();
    const errors = await sendToPrintify(product, { onlyBlank: blank._id });
    if (errors.length) throw new Error(errors[0]);
    res.json(previewData(product, blank._id));
  } catch (e) { res.status(400).json({ error: errText(e) }); }
});

// Mockups for one style: { versions: [{ key, name, mockups: {color: url} }] } (one entry named "" without text colors)
function previewData(product, blankId) {
  const st = product.styles.find(s => String(s.blank) === String(blankId));
  const asObj = m => (m instanceof Map ? Object.fromEntries(m) : (m || {}));
  const t = Date.now();
  const bust = m => Object.fromEntries(Object.entries(asObj(m)).map(([c, u]) => [c, `${u}${u.includes("?") ? "&" : "?"}v=${t}`]));
  if ((product.versions || []).length) {
    return { versions: product.versions.map(v => ({ key: v.key, name: v.name, mockups: bust((st?.versions || []).find(x => x.key === v.key)?.mockups) })) };
  }
  return { versions: [{ key: "", name: "", mockups: bust(st?.mockups) }] };
}

router.post("/products/:id/design-from-printify", async (req, res) => {
  const product = await Product.findById(req.params.id).catch(() => null);
  if (!product) return res.redirect("/admin/products");
  try {
    if (!req.body.designId) throw new Error("Pick a design.");
    await copyDesign(product, req.body.designId, product, true);
    await product.save();
    res.redirect(`/admin/products/${product._id}/styles?saved=1`);
  } catch (e) { res.redirect(`/admin/products/${product._id}/styles?problem=${encodeURIComponent(errText(e))}`); }
});

// ---- Approvals: printed orders wait here as Printify drafts until Elisha sends or cancels them ----
router.get("/approvals", async (req, res) => {
  await checkShipments().catch(() => {});      // pick up any new tracking while she's looking
  const [waiting, recent] = await Promise.all([
    Order.find({ "printify.state": { $in: ["waiting", "error"] } }).sort({ createdAt: 1 }).lean(),
    Order.find({ "printify.state": { $in: ["sent", "shipped", "canceled"] } }).sort({ createdAt: -1 }).limit(15).lean(),
  ]);
  // Printify's mockup for each line, from the design's style
  const ids = [...new Set([...waiting, ...recent].flatMap(o => (o.printify.lines || []).map(l => String(l.productId))))];
  const products = await Product.find({ _id: { $in: ids } }, { styles: 1, images: 1 }).lean();
  const pic = l => {
    const p = products.find(x => String(x._id) === String(l.productId));
    const fromStyle = (p?.styles || []).map(s => ((l.version ? (s.versions || []).find(v => v.key === l.version)?.mockups : s.mockups) || {})[l.color]).find(Boolean);
    return fromStyle || p?.images?.[0] || "";
  };
  res.render("admin/approvals", { title: "Approvals", waiting, recent, pic, orderLabel, done: req.query.done || "", problem: req.query.problem || "" });
});

const approvalAction = fn => async (req, res) => {
  const order = await Order.findById(req.params.id).catch(() => null);
  if (!order?.printify) return res.redirect("/admin/approvals");
  try { const done = await fn(order, req.body); res.redirect(`/admin/approvals?done=${done}#o-${order._id}`); }
  catch (e) { res.redirect(`/admin/approvals?problem=${encodeURIComponent(errText(e))}#o-${order._id}`); }
};

router.post("/approvals/:id/approve", approvalAction(async o => { await approve(o); return "sent"; }));
router.post("/approvals/:id/cancel", approvalAction(async o => { await cancelDraft(o); return "canceled"; }));
router.post("/approvals/:id/retry", approvalAction(async (o, b) => {
  const pick = k => String(b[k] || "").trim().slice(0, 100);
  const address = b.line1 ? { name: pick("name"), line1: pick("line1"), line2: pick("line2"), city: pick("city"), state: pick("state").toUpperCase().slice(0, 2), postal_code: pick("postal_code"), country: "US" } : null;
  await redoDraft(o, address);
  return o.printify.state === "waiting" ? "redone" : "still";
}));

export default router;
