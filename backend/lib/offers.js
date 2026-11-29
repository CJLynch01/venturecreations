// lib/offers.js - what a customer can buy for one design: printed styles (Printify blanks) and vinyl.
// Prices always come from here (the database), never from the browser.
// A shirt with no printed styles and vinyl off is "not set up yet" and sells the old way (its own colors, sizes, price).
import Blank from "../models/Blank.js";
import Setting from "../models/Setting.js";
import { colorHex } from "../config/shop.js";

const SIZE_ORDER = ["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];
const sortSizes = a => [...a].sort((x, y) => (SIZE_ORDER.indexOf(x) + 1 || 99) - (SIZE_ORDER.indexOf(y) + 1 || 99));
const mget = (m, k) => (m instanceof Map ? m.get(k) : m?.[k]);

const VINYL_DEFAULT = {
  colors: ["White", "Black", "Navy Blue Heather", "Heather Mauve", "Dark Heather Gray", "Atlantic Green"].map(name => ({ name, hex: colorHex(name) })),
  sizes: ["S", "M", "L", "XL", "2XL", "3XL"], off: [],
};
export async function vinylShirts() {
  const v = (await Setting.findOne({ key: "vinyl.shirts" }).lean())?.value;
  return v && Array.isArray(v.colors) ? { ...VINYL_DEFAULT, ...v } : VINYL_DEFAULT;
}

const hasVersions = p => (p.versions || []).length > 0;
// The Printify products of a style: one set, or one per text color
const styleProducts = (p, st) => hasVersions(p) ? (st.versions || []).flatMap(v => v.products || []) : (st.products || []);
export const isSetUp = p => Boolean((p.styles || []).some(s => styleProducts(p, s).length) || p.vinyl?.on);

// Everything the product page needs, given the blanks and vinyl list (load them once with loadContext)
export function offerFor(product, ctx) {
  const styles = [];
  for (const st of product.styles || []) {
    const b = ctx.blanks.get(String(st.blank));
    if (!b || !b.active || !styleProducts(product, st).length) continue;      // only styles that are in Printify
    // built in Printify (Styles & printing), then narrowed to what the shop offers (Edit page)
    const mySizes = ((st.sizes || []).length ? st.sizes : (b.sizes || [])).filter(z => !(st.shopSizes || []).length || st.shopSizes.includes(z));
    const priced = sortSizes((b.sizes || []).filter(z => mySizes.includes(z))).map(size => ({ size, price: mget(st.prices, size) || mget(b.prices, size) })).filter(s => s.price);
    const hex = Object.fromEntries((b.allColors || []).map(c => [c.title, c.hex]));
    const mine = ((st.colors || []).length ? st.colors : (b.colors || [])).filter(c => !(st.shopColors || []).length || st.shopColors.includes(c));
    // Only color + size combinations that are really in this design's Printify products can be bought
    // (a color turned on for the blank later isn't, until the design is sent again)
    const colorsFor = (products, mockups) => {
      const inPrintify = new Set(products.flatMap(p => p.variantIds || []));
      const has = (color, size) => (b.variants || []).some(v => v.color === color && v.size === size && inPrintify.has(v.id));
      return (b.colors || []).filter(name => mine.includes(name)).map(name => ({ name, hex: hex[name] || colorHex(name), photo: mget(product.colorPhotos, name) || mget(mockups, name) || "",
        sizes: priced.filter(s => has(name, s.size)).map(s => s.size) })).filter(c => c.sizes.length);
    };
    let colors, versions = null;
    if (hasVersions(product)) {
      versions = product.versions.map(v => {
        const sv = (st.versions || []).find(x => x.key === v.key);
        return sv && (sv.products || []).length ? { key: v.key, name: v.name, hex: v.hex || "#888888", colors: colorsFor(sv.products, sv.mockups) } : null;
      }).filter(v => v && v.colors.length);
      if (!versions.length) continue;
      colors = versions[0].colors;
    } else colors = colorsFor(st.products || [], st.mockups);
    const all = versions ? versions.flatMap(v => v.colors) : colors;
    const sizes = priced.filter(s => all.some(c => c.sizes.includes(s.size)));
    if (!sizes.length || !colors.length) continue;
    styles.push({ key: String(b._id), name: b.name, type: b.type, how: "printed", colors, sizes, versions,
      days: b.productionDays });
  }
  if (product.vinyl?.on && product.price) {
    const v = ctx.vinyl, off = new Set(v.off || []);
    const colors = (product.vinyl.colors || []).map(name => v.colors.find(c => c.name === name)).filter(Boolean)
      .map(c => ({ name: c.name, hex: c.hex, photo: mget(product.colorPhotos, c.name) || "", sizes: v.sizes.filter(s => !off.has(`${c.name}|${s}`)) }))
      .filter(c => c.sizes.length);
    const sizes = sortSizes([...new Set(colors.flatMap(c => c.sizes))]).map(size => ({ size, price: Math.round(product.price * 100) }));
    if (colors.length) styles.push({ key: "vinyl", name: "Vinyl", type: "vinyl", how: "vinyl", vinylColor: product.vinyl.color || "", colors, sizes });
  }
  return styles;
}

export async function loadContext(products) {
  const ids = [...new Set(products.flatMap(p => (p.styles || []).map(s => String(s.blank))))];
  const [blanks, vinyl] = await Promise.all([ids.length ? Blank.find({ _id: { $in: ids } }).lean() : [], vinylShirts()]);
  return { blanks: new Map(blanks.map(b => [String(b._id), b])), vinyl };
}

// Checks a choice and returns its price in dollars (null if it isn't for sale)
export function priceOf(styles, styleKey, color, size, version = "") {
  const st = styles.find(s => s.key === styleKey);
  if (!st) return null;
  // designs with text colors: the text color has to be one that's for sale, and its colors are the ones that count
  const ver = st.versions ? st.versions.find(v => v.key === version) : null;
  if (st.versions && !ver) return null;
  const c = (ver ? ver.colors : st.colors).find(x => x.name === color);
  const s = st.sizes.find(x => x.size === size);
  if (!c || !s || !c.sizes.includes(size)) return null;
  return { price: s.price / 100, style: st, version: ver, photo: c.photo };
}

// Lowest price shown on cards and in search results
export function fromPrice(styles) {
  const all = styles.flatMap(s => s.sizes.map(x => x.price));
  return all.length ? Math.min(...all) / 100 : null;
}
