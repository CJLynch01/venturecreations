// lib/designs.js - sending a design to Printify, and copying designs that are already in Printify.
import Blank from "../models/Blank.js";
import Product from "../models/product.js";
import { uploadDesign, syncStyle, otherStoreDesigns, uploadPreview, deleteProducts } from "./printify.js";

const msg = e => e?.message || String(e);

// Upload the design file(s) once, then make or update each style's Printify product(s).
// With text colors, every text color gets its own products on every style. onlyBlank limits it to one style.
export async function sendToPrintify(product, { onlyBlank = null } = {}) {
  if (!product.styles.length) throw new Error("Tick at least one style to print on.");
  const versions = product.versions || [];
  if (versions.length) {
    const missing = versions.filter(v => !v.printFile && !v.printifyImage?.id);
    if (missing.length) throw new Error(`Add the print file for ${missing.map(v => v.name).join(", ")} first (or remove that text color).`);
    for (const v of versions) if (!v.printifyImage?.id) { v.printifyImage = await uploadDesign(v.printFile, `${product.name}-${v.key}`); await product.save(); }
  } else {
    if (!product.printFile && !product.printifyImage?.id) throw new Error("Add the print file first.");
    if (!product.printifyImage?.id) { product.printifyImage = await uploadDesign(product.printFile, product.name); await product.save(); }
  }
  const styles = product.styles.filter(st => !onlyBlank || String(st.blank) === String(onlyBlank));
  const blanks = await Blank.find({ _id: { $in: styles.map(s => s.blank) } });
  for (const st of styles) {
    const blank = blanks.find(x => String(x._id) === String(st.blank));
    if (!blank) continue;
    const common = { product, blank, prices: st.prices || {}, colors: st.colors || [], sizes: st.sizes || [] };
    if (versions.length) {
      st.versions = st.versions || [];
      for (const v of versions) {
        let sv = st.versions.find(x => x.key === v.key);
        if (!sv) { st.versions.push({ key: v.key, products: [] }); sv = st.versions.at(-1); }
        try {
          // this ink's own shirt colors (white ink on dark shirts...), within the design's colors for the style
          const styleColors = (st.colors || []).length ? st.colors : blank.colors;
          const inkColors = (v.shirtColors || []).length ? styleColors.filter(c => v.shirtColors.includes(c)) : styleColors;
          if (!inkColors.length) {        // nothing to sell in this ink on this style: take its Printify products down
            await deleteProducts(sv.products || []);
            sv.products = []; sv.mockups = new Map(); sv.error = undefined; continue;
          }
          const r = await syncStyle({ ...common, colors: inkColors, imageId: v.printifyImage.id, existing: sv.products || [], textColor: v.name });
          sv.products = r.products; sv.mockups = r.mockups; sv.syncedAt = new Date(); sv.error = undefined;
        } catch (e) { sv.error = msg(e); }
      }
      st.syncedAt = new Date(); st.error = (st.versions.find(x => x.error) || {}).error;
    } else {
      try {
        const r = await syncStyle({ ...common, imageId: product.printifyImage.id, existing: st.products || [] });
        st.products = r.products; st.mockups = r.mockups; st.syncedAt = new Date(); st.error = undefined;
      } catch (e) { st.error = msg(e); }
    }
  }
  product.markModified("styles");
  await product.save();
  return styles.filter(s => s.error).map(s => s.error);
}

// Copy a Printify design's file (and, if asked, its placement) onto a shirt or one of its text colors
export async function copyDesign(target, designId, product, takePlacement) {
  const d = (await otherStoreDesigns()).find(x => x.id === designId);
  if (!d) throw new Error("That Printify design wasn't found.");
  const src = await uploadPreview(d.image.id);
  target.printifyImage = { id: d.image.id, src };
  target.printFile = src;
  if (takePlacement) product.placement = { x: d.image.x ?? 0.5, y: d.image.y ?? 0.4, scale: d.image.scale ?? 0.8 };
  return d;
}

// ---- "Update all designs on this blank": every design on a blank, sent again (background, one at a time) ----
export const resyncJob = { running: false, blankId: "", blankName: "", total: 0, done: 0, current: "", results: [] };

export async function startResync(blankId) {
  if (resyncJob.running) throw new Error("An update is already running.");
  const blank = await Blank.findById(blankId);
  if (!blank) throw new Error("Blank not found.");
  const products = await Product.find({ "styles.blank": blank._id, $or: [{ "printifyImage.id": { $exists: true } }, { "versions.0": { $exists: true } }] });
  Object.assign(resyncJob, { running: true, blankId: String(blank._id), blankName: blank.name, total: products.length, done: 0, current: "", results: [] });
  (async () => {
    for (const product of products) {
      resyncJob.current = product.name;
      try {
        const errors = await sendToPrintify(product, { onlyBlank: blank._id });
        resyncJob.results.push(errors.length ? { name: product.name, ok: false, note: errors[0] } : { name: product.name, ok: true });
      } catch (e) { resyncJob.results.push({ name: product.name, ok: false, note: msg(e) }); }
      resyncJob.done++;
    }
    resyncJob.running = false; resyncJob.current = "";
  })().catch(e => { resyncJob.running = false; resyncJob.results.push({ name: "Update", ok: false, note: msg(e) }); });
  return products.length;
}
