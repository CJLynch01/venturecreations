// routes/printifyRoutes.js - admin: Printify connection and Blanks (the shirts we sell Printify-printed designs on).
// Mounted at /admin. Everything is admin-only.
import express from "express";
import { ensureAdmin } from "../middleware/auth.js";
import Blank from "../models/Blank.js";
import {
  printifyEnabled, clearPrintifyCache, shops, channelName, websiteShop, setWebsiteShop,
  TYPES, typeLabel, searchCatalog, blueprint, compareShops, shopOptions, checkCosts, costBySize, sortSizes,
} from "../lib/printify.js";

const router = express.Router();
router.use(["/printify", "/blanks"], ensureAdmin);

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
  res.render("admin/blankEdit", {
    title: blank.name, blank, cost, sizes: sortSizes(blank.allSizes || []), TYPES,
    isNew: req.query.new === "1", saved: req.query.saved === "1", costError: req.query.costError || "", refreshed: req.query.refreshed === "1",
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

router.post("/blanks/:id/delete", async (req, res) => {
  await Blank.findByIdAndDelete(req.params.id).catch(() => null);
  res.redirect("/admin/blanks?deleted=1");
});

export default router;
