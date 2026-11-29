// lib/backfill.js - move the shirts already on the site to the new setup (printed styles in the website's Printify store).
// Designs come from her other Printify stores (Etsy...), which are only read, never changed.
import Product from "../models/product.js";
import Blank from "../models/Blank.js";
import { otherStoreDesigns, uploadPreview, syncStyle } from "./printify.js";
import { isSetUp } from "./offers.js";
import { missionStyleOf, isPersonalized } from "../config/shop.js";

// Words that show up in lots of titles (and Etsy keywords) don't say which design it is, so they don't count
const STOP = new Set(("t shirt shirts tee tees tshirt unisex gift gifts graphic the a an of and for with in on my is this to your women men womens mens " +
  "im it its be didn think thought i you me we us our are was were " +
  "jesus christ church lds mormon latter saints saint god lord faith christian religious " +
  "fun funny cute retro vintage cozy design print printed apparel unique perfect comfort colors color new " +
  "colorful halloween christmas holiday fall autumn spooky floral flowers collection copy night season seasonal").split(/\s+/));
const words = s => String(s || "").toLowerCase().replace(/[^a-z0-9áéíóúñ]+/g, " ").split(" ").filter(w => w.length > 1 && !STOP.has(w));
function score(siteName, title) {
  const a = new Set(words(siteName)), b = new Set(words(title));
  if (!a.size) return 0;
  let hit = 0; a.forEach(w => { if (b.has(w)) hit++; });
  if (hit < 2 && a.size > 1) return 0;          // one shared word ("happy") isn't enough
  return hit / a.size;
}

export const isCustom = p => Boolean(missionStyleOf(p) || isPersonalized(p));

// One row per site shirt: its best guess from Printify and the blank it would go on
export async function backfillPlan() {
  const [products, designs, blanks] = await Promise.all([
    Product.find().sort({ name: 1 }).lean(), otherStoreDesigns(), Blank.find({ active: true }).lean()]);
  const blankFor = d => blanks.find(b => b.blueprintId === d.blueprintId && b.providerId === d.providerId)
    || blanks.find(b => b.blueprintId === d.blueprintId) || null;
  const rows = products.map(p => {
    const ranked = designs.map(d => ({ d, s: score(p.name, d.title) })).sort((x, y) => y.s - x.s);
    const top = ranked[0] && ranked[0].s >= 0.5 ? ranked[0] : null;
    return { product: p, custom: isCustom(p), setUp: isSetUp(p), best: top?.d || null, s: top?.s || 0 };
  });
  // One Printify design belongs to one shirt: the closest match keeps it, a tie keeps it for nobody (she picks)
  const byDesign = new Map();
  rows.filter(r => r.best && !r.custom && !r.setUp).forEach(r => { const k = r.best.id; byDesign.set(k, [...(byDesign.get(k) || []), r]); });
  for (const group of byDesign.values()) {
    const top = Math.max(...group.map(r => r.s));
    const winners = group.filter(r => r.s === top);
    group.forEach(r => { if (winners.length > 1 || r.s < top) r.best = null; });
  }
  rows.forEach(r => { r.blank = r.best ? blankFor(r.best) : null; });
  return { rows, designs: designs.map(d => ({ ...d, blank: blankFor(d) })), blanks };
}

// ---- "Update all designs on this blank": send every design on a blank to Printify again ----
// (after turning colors on or off, or changing prices). Background, one at a time.
export const resyncJob = { running: false, blankId: "", blankName: "", total: 0, done: 0, current: "", results: [] };

export async function startResync(blankId) {
  if (resyncJob.running) throw new Error("An update is already running.");
  const blank = await Blank.findById(blankId);
  if (!blank) throw new Error("Blank not found.");
  const products = await Product.find({ "styles.blank": blank._id, "printifyImage.id": { $exists: true } });
  Object.assign(resyncJob, { running: true, blankId: String(blank._id), blankName: blank.name, total: products.length, done: 0, current: "", results: [] });
  (async () => {
    for (const product of products) {
      resyncJob.current = product.name;
      const st = product.styles.find(s => String(s.blank) === String(blank._id));
      try {
        const r = await syncStyle({ product, blank, imageId: product.printifyImage.id, existing: st.products || [], prices: st.prices || {}, colors: st.colors || [] });
        st.products = r.products; st.mockups = r.mockups; st.syncedAt = new Date(); st.error = undefined;
        resyncJob.results.push({ name: product.name, ok: true });
      } catch (e) {
        st.error = e.message;
        resyncJob.results.push({ name: product.name, ok: false, note: e.message });
      }
      product.markModified("styles");
      await product.save().catch(() => {});
      resyncJob.done++;
    }
    resyncJob.running = false; resyncJob.current = "";
  })().catch(e => { resyncJob.running = false; resyncJob.results.push({ name: "Update", ok: false, note: e.message }); });
  return products.length;
}

// ---- the job (runs in the background; one at a time) ----
export const job = { running: false, total: 0, done: 0, current: "", results: [], startedAt: null };

export function startBackfill(items) {
  if (job.running) throw new Error("A backfill is already running.");
  Object.assign(job, { running: true, total: items.length, done: 0, current: "", results: [], startedAt: new Date() });
  (async () => {
    const designs = await otherStoreDesigns().catch(() => []);
    for (const it of items) {
      let name = it.productId;
      try {
        const product = await Product.findById(it.productId);
        if (!product) throw new Error("Shirt not found.");
        name = product.name; job.current = name;
        if (isCustom(product)) throw new Error("Custom shirts are made to order by hand; skipped.");
        const d = designs.find(x => x.id === it.designId);
        if (!d) throw new Error("That Printify design wasn't found.");
        const blank = await Blank.findOne({ blueprintId: d.blueprintId, providerId: d.providerId, active: true }) || await Blank.findOne({ blueprintId: d.blueprintId, active: true });
        if (!blank) throw new Error(`No blank set up for this kind of shirt yet (Printify blueprint ${d.blueprintId}). Add it under Blanks.`);

        // the design file and where it sits, copied from Printify
        const src = await uploadPreview(d.image.id);
        product.printifyImage = { id: d.image.id, src };
        if (!product.printFile) product.printFile = src;
        product.placement = { x: d.image.x ?? 0.5, y: d.image.y ?? 0.4, scale: d.image.scale ?? 0.8 };

        // the style, keeping this shirt's own price (bigger sizes keep the blank's extra) if asked
        let st = product.styles.find(s => String(s.blank) === String(blank._id));
        if (!st) { product.styles.push({ blank: blank._id, products: [] }); st = product.styles.at(-1); }
        if (it.keepPrice && product.price) {
          const bp = s => blank.prices.get(s) || 0;
          const base = Math.min(...blank.sizes.map(bp).filter(Boolean));
          st.prices = new Map(blank.sizes.filter(bp).map(s => [s, Math.round(product.price * 100) + (bp(s) - base)]));
        }
        await product.save();

        const r = await syncStyle({ product, blank, imageId: d.image.id, existing: st.products || [], prices: st.prices || {}, colors: st.colors || [] });
        st.products = r.products; st.mockups = r.mockups; st.syncedAt = new Date(); st.error = undefined;
        product.markModified("styles");
        await product.save();
        job.results.push({ name, ok: true, note: `${blank.name}, ${r.products.length} Printify product${r.products.length > 1 ? "s" : ""}` });
      } catch (e) {
        job.results.push({ name, ok: false, note: e.message });
      }
      job.done++;
    }
    job.running = false; job.current = "";
  })().catch(e => { job.running = false; job.results.push({ name: "Backfill", ok: false, note: e.message }); });
}
