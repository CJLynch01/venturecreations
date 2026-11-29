// lib/variants.js - every buyable version of a shirt (style, ink, color, size) with its own id and price.
// Used by the product feed (Facebook, Instagram, Google, Pinterest want each size and color listed) and by the
// Facebook/Instagram checkout link, which sends those ids back so the exact shirt goes straight into the cart.
import crypto from "crypto";

const code = parts => crypto.createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 10);
export const variantId = (productId, style, version, color, size) => `${productId}-${code([style, version, color, size])}`;

// offer = offerFor(product, ctx) (empty for shirts sold the old way)
export function variantsOf(p, offer = []) {
  const pid = String(p._id), out = [];
  const add = (v) => out.push({ ...v, id: variantId(pid, v.style, v.version, v.color, v.size) });
  if (offer.length) {
    for (const st of offer) {
      const priceOf = size => (st.sizes.find(s => s.size === size)?.price || 0) / 100;
      const sets = st.versions ? st.versions.map(v => ({ key: v.key, name: v.name, colors: v.colors })) : [{ key: "", name: "", colors: st.colors }];
      for (const set of sets) for (const c of set.colors) for (const size of c.sizes) {
        const price = priceOf(size);
        if (price > 0) add({ style: st.key, styleName: st.name, how: st.how, version: set.key, versionName: set.name, color: c.name, size, price, image: c.photo || "" });
      }
    }
    return out;
  }
  // Shirts sold the old way: their own colors and sizes at one price
  const colors = (p.colors || []).length ? p.colors : [""], sizes = (p.sizes || []).length ? p.sizes : [""];
  const photos = p.colorPhotos instanceof Map ? Object.fromEntries(p.colorPhotos) : (p.colorPhotos || {});
  if (!(p.price > 0) || (!(p.colors || []).length && !(p.sizes || []).length)) return out;
  for (const color of colors) for (const size of sizes)
    add({ style: "", styleName: "", how: "", version: "", versionName: "", color, size, price: Number(p.price), image: photos[color] || "" });
  return out;
}
