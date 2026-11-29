// lib/printify.js - talking to Printify (https://developers.printify.com). Uses PRINTIFY_TOKEN, set on Render.
// Reading is cached (catalog for a day, the rest for 10 minutes) to stay well under Printify's rate limits.
// The only thing that writes to Printify is checkCosts(): Printify's API has no prices in its catalog, so it makes a
// throwaway draft product in the WEBSITE store, reads what Printify would charge, and deletes it straight away.
import zlib from "zlib";
import Setting from "../models/Setting.js";

const API = "https://api.printify.com/v1";
export const printifyEnabled = () => Boolean(process.env.PRINTIFY_TOKEN);

const cache = new Map();
export const clearPrintifyCache = () => cache.clear();

export const printifyCall = (...args) => call(...args);   // for lib/printifyOrders.js

async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${process.env.PRINTIFY_TOKEN}`, "User-Agent": "VentureCreations-Site", Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    const err = new Error(res.status === 401 ? "Printify didn't accept the token (expired or wrong?)."
      : res.status === 403 ? "The Printify token is missing a permission for this."
      : res.status === 429 ? "Printify says too many requests - try again in a minute."
      : `Printify answered ${res.status}. ${text}`);
    err.status = res.status;
    throw err;
  }
  const raw = await res.text();
  return raw ? JSON.parse(raw) : null;
}

async function get(path, ttl = 10 * 60 * 1000) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const data = await call("GET", path);
  cache.set(path, { at: Date.now(), data });
  return data;
}
const DAY = 24 * 3600 * 1000;

// ---- sizes ----
const SIZE_ORDER = ["NB", "0-3M", "3-6M", "6-12M", "12M", "12-18M", "18M", "18-24M", "24M", "2T", "3T", "4T", "5T", "5/6T",
  "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL", "6XL"];
export const sizeRank = s => { const i = SIZE_ORDER.indexOf(String(s).toUpperCase().replace(/\s+/g, "")); return i < 0 ? 50 : i; };
export const sortSizes = list => [...list].sort((a, b) => sizeRank(a) - sizeRank(b) || String(a).localeCompare(String(b)));

// ---- stores ----
export async function shops() {
  return (await get("/shops.json")).map(s => ({ id: s.id, title: s.title, channel: s.sales_channel }));
}
export const channelName = c => ({ etsy: "Etsy", shopify: "Shopify", custom_integration: "Website (API)", disconnected: "Not connected" })[c] || c || "Other";

// The store the website uses. Never the Etsy one: products made there could end up listed on Etsy.
export async function websiteShop() {
  const id = (await Setting.findOne({ key: "printify.shopId" }).lean())?.value;
  if (!id) return null;
  const s = (await shops()).find(x => String(x.id) === String(id));
  return s && s.channel !== "etsy" ? s : null;
}
export async function setWebsiteShop(id) {
  const s = (await shops()).find(x => String(x.id) === String(id));
  if (!s) throw new Error("That store isn't in your Printify account.");
  if (s.channel === "etsy") throw new Error("That's the Etsy store - the website needs its own store so nothing lands on Etsy.");
  await Setting.findOneAndUpdate({ key: "printify.shopId" }, { value: s.id, updatedAt: new Date() }, { upsert: true });
  return s;
}

// ---- catalog ----
export const TYPES = [
  { key: "tee", label: "T-shirts", words: /\b(tee|t-shirt|t shirt)\b/i, not: /\b(kids?|youth|toddlers?|baby|infant|long sleeve|tank)\b/i },
  { key: "sweatshirt", label: "Sweatshirts", words: /\b(sweatshirt|crewneck|crew neck)\b/i, not: /\b(kids?|youth|toddlers?|baby|infant)\b/i },
  { key: "hoodie", label: "Hoodies", words: /\bhood(ie|ed)?\b/i, not: /\b(kids?|youth|toddlers?|baby|infant)\b/i },
  { key: "longsleeve", label: "Long sleeve", words: /\blong sleeve\b/i, not: /\b(kids?|youth|toddlers?|baby|infant)\b/i },
  { key: "kids", label: "Kids", words: /\b(kids?|youth)\b/i },
  { key: "baby", label: "Baby & toddler", words: /\b(baby|toddlers?|infant|bodysuit|onesie)\b/i },
  { key: "tank", label: "Tanks", words: /\btank\b/i, not: /\b(kids?|youth|toddlers?|baby|infant)\b/i },
];
export const typeLabel = k => TYPES.find(t => t.key === k)?.label || "Other";
// Printify writes some brands with a plus ("Bella+Canvas"); show them the way the shop writes them ("Bella Canvas")
// ("Comfort Colors® Print on Demand" -> "Comfort Colors")
export const brandName = s => String(s || "").replace(/\s*\+\s*/g, " ").replace(/[®™]/g, "").replace(/\s*print on demand\s*/i, " ").replace(/\s+/g, " ").trim();

// Blanks saved before brandName existed: "Bella+Canvas 3001" -> "Bella Canvas 3001" (runs once at start-up)
export async function tidyBlankNames() {
  const { default: Blank } = await import("../models/Blank.js");
  for (const b of await Blank.find({ brand: /\+|®|™|print on demand/i })) {
    const nice = brandName(b.brand);
    if (b.brand && b.name.includes(b.brand)) b.name = b.name.replace(b.brand, nice);
    b.brand = nice;
    await b.save();
  }
}

export async function searchCatalog({ type, q } = {}) {
  const all = await get("/catalog/blueprints.json", DAY);
  const t = TYPES.find(x => x.key === type);
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter(b => {
    const text = `${b.title} ${b.brand} ${b.model}`;
    if (t && (!t.words.test(text) || (t.not && t.not.test(text)))) return false;
    return words.every(w => text.toLowerCase().includes(w));
  }).slice(0, 90).map(b => ({ id: b.id, title: b.title, brand: brandName(b.brand), model: b.model, image: b.images?.[0] }));
}

export async function blueprint(id) {
  const b = await get(`/catalog/blueprints/${Number(id)}.json`, DAY);
  return { id: b.id, title: b.title, brand: brandName(b.brand), model: b.model, image: b.images?.[0], images: b.images || [] };
}

async function providerInfo(id) {
  try { return await get(`/catalog/print_providers/${Number(id)}.json`, DAY); } catch { return null; }
}

async function variantsOf(bpId, ppId) {
  return (await get(`/catalog/blueprints/${Number(bpId)}/print_providers/${Number(ppId)}/variants.json`, DAY)).variants || [];
}

async function usShipping(bpId, ppId) {
  try {
    const s = await get(`/catalog/blueprints/${Number(bpId)}/print_providers/${Number(ppId)}/shipping.json`, DAY);
    const us = (s.profiles || []).filter(p => (p.countries || []).includes("US"));
    if (!us.length) return null;
    return { first: Math.min(...us.map(p => p.first_item?.cost ?? Infinity)), additional: Math.min(...us.map(p => p.additional_items?.cost ?? Infinity)) };
  } catch { return null; }
}

// Every print shop that makes this blank: where it is, print time, US shipping, colors and sizes (US shops first)
export async function compareShops(bpId) {
  const list = await get(`/catalog/blueprints/${Number(bpId)}/print_providers.json`, DAY);
  const rows = await Promise.all(list.map(async p => {
    const [info, variants, ship] = await Promise.all([providerInfo(p.id), variantsOf(bpId, p.id).catch(() => []), usShipping(bpId, p.id)]);
    const colors = new Set(variants.map(v => v.options?.color).filter(Boolean));
    const sizes = sortSizes([...new Set(variants.map(v => v.options?.size).filter(Boolean))]);
    return { id: p.id, title: p.title, country: info?.location?.country || "", region: info?.location?.region || "",
      days: p.production_time?.average ?? null, shipping: ship, colors: colors.size, sizes, variants: variants.length,
      front: variants.some(v => (v.placeholders || []).some(x => x.position === "front")) };
  }));
  return rows.filter(r => r.variants && r.front)
    .sort((a, b) => (a.country === "US" ? 0 : 1) - (b.country === "US" ? 0 : 1) || (a.shipping?.first ?? 1e9) - (b.shipping?.first ?? 1e9));
}

// Colors and sizes one shop offers for a blank, plus each variant's id (needed later to make products)
export async function shopOptions(bpId, ppId) {
  const variants = await variantsOf(bpId, ppId);
  return {
    variants: variants.map(v => ({ id: v.id, color: v.options?.color || "", size: v.options?.size || "" })),
    colors: [...new Set(variants.map(v => v.options?.color).filter(Boolean))].sort(),
    sizes: sortSizes([...new Set(variants.map(v => v.options?.size).filter(Boolean))]),
    shipping: await usShipping(bpId, ppId),
  };
}

// ---- what Printify charges (throwaway draft) ----

// A plain light-gray square PNG, made here so the site doesn't depend on any outside image
function placeholderPng(size = 1200) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, 0xd0)]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function placeholderImageId() {
  const saved = (await Setting.findOne({ key: "printify.placeholderImage" }).lean())?.value;
  if (saved) return saved;
  const up = await call("POST", "/uploads/images.json", { file_name: "vc-price-check.png", contents: placeholderPng().toString("base64") });
  await Setting.findOneAndUpdate({ key: "printify.placeholderImage" }, { value: up.id, updatedAt: new Date() }, { upsert: true });
  return up.id;
}

// Printify allows 100 variants per product, so check every size of as many colors as fit (wanted colors first)
function pickVariants(variants, wantColors = []) {
  const byColor = new Map();
  variants.forEach(v => { if (!byColor.has(v.color)) byColor.set(v.color, []); byColor.get(v.color).push(v); });
  const order = [...wantColors.filter(c => byColor.has(c)), ...[...byColor.keys()].filter(c => !wantColors.includes(c))];
  const out = [];
  for (const c of order) { const vs = byColor.get(c); if (out.length + vs.length > 100) continue; out.push(...vs); }
  return out;
}

// One throwaway draft: make it, read what Printify charges for these variants, delete it (even if reading fails)
async function draftCosts(shop, bpId, ppId, picked, meta) {
  const imageId = await placeholderImageId();
  const draft = await call("POST", `/shops/${shop.id}/products.json`, {
    title: "Price check - deleted automatically", description: "Temporary product the website uses to read prices.",
    blueprint_id: Number(bpId), print_provider_id: Number(ppId),
    variants: picked.map(v => ({ id: v.id, price: 9999, is_enabled: true })),
    print_areas: [{ variant_ids: picked.map(v => v.id), placeholders: [{ position: "front", images: [{ id: imageId, x: 0.5, y: 0.5, scale: 0.5, angle: 0 }] }] }],
  });
  try {
    const p = await call("GET", `/shops/${shop.id}/products/${draft.id}.json`);
    const hex = {};
    (p.options || []).filter(o => o.type === "color").forEach(o => (o.values || []).forEach(v => { if (v.colors?.[0]) hex[v.title] = v.colors[0]; }));
    const costs = (p.variants || []).filter(v => meta.has(v.id) && v.cost).map(v => ({ ...meta.get(v.id), cost: v.cost }));
    return { costs, hex };
  } finally {
    await call("DELETE", `/shops/${shop.id}/products/${draft.id}.json`).catch(e => console.error("Couldn't delete Printify price-check draft", draft.id, e.message));
  }
}

// What Printify charges. Returns { costs: [{id, color, size, cost}], hex: {color: "#..."} }.
// every=false: one draft (a sample, for comparing shops). every=true: as many drafts as it takes to cover every
// wanted color (all colors if none are picked), since Printify allows only 100 variants per product.
export async function checkCosts(bpId, ppId, wantColors = [], { every = false } = {}) {
  const shop = await websiteShop();
  if (!shop) throw new Error("Pick the website store on the Printify page first (prices are checked there, never in the Etsy store).");
  const opts = await shopOptions(bpId, ppId);
  const meta = new Map(opts.variants.map(v => [v.id, v]));
  if (!every) {
    const picked = pickVariants(opts.variants, wantColors);
    if (!picked.length) throw new Error("This shop has no shirts to check.");
    return draftCosts(shop, bpId, ppId, picked, meta);
  }
  let left = opts.variants.filter(v => !wantColors.length || wantColors.includes(v.color));
  if (!left.length) throw new Error("This shop has no shirts to check.");
  const out = { costs: [], hex: {} };
  for (let round = 0; left.length && round < 12; round++) {
    const picked = pickVariants(left, []);
    if (!picked.length) picked.push(...left.slice(0, 100));       // a single color with over 100 sizes (never for shirts)
    const r = await draftCosts(shop, bpId, ppId, picked, meta);
    out.costs.push(...r.costs); Object.assign(out.hex, r.hex);
    const done = new Set(picked.map(v => v.id));
    left = left.filter(v => !done.has(v.id));
  }
  return out;
}

// Highest cost per size (colors can differ by a few cents; using the highest keeps profit honest)
export function costBySize(costs, colors) {
  const out = {};
  costs.filter(c => !colors?.length || colors.includes(c.color)).forEach(c => { out[c.size] = Math.max(out[c.size] || 0, c.cost); });
  return out;
}

// ---- Real products (one design on one blank) ----

// Size of the front print area for a blank at a print shop, so the admin placement box has the right shape
export async function printArea(bpId, ppId) {
  const v = (await variantsOf(bpId, ppId)).find(x => (x.placeholders || []).some(p => p.position === "front"));
  const p = v?.placeholders.find(x => x.position === "front");
  return p ? { width: p.width, height: p.height } : { width: 3600, height: 4800 };
}

// Hand the design file to Printify (by its public link); returns { id, src }
export async function uploadDesign(url, name) {
  const up = await call("POST", "/uploads/images.json", { file_name: `${String(name || "design").replace(/[^\w.-]+/g, "-").slice(0, 60)}.png`, url });
  return { id: up.id, src: up.preview_url || url };
}

// Make or update this design's Printify product(s) on one blank. Colors x sizes over 100 are split into several
// products (Printify's limit); customers never see that. Returns { products, mockups } to save on the style.
export async function syncStyle({ product, blank, imageId, existing = [], prices = {}, colors = [], sizes = [], textColor = "" }) {
  const shop = await websiteShop();
  if (!shop) throw new Error("Pick the website store on the Printify page first.");
  // the design's own colors (if she picked some), always within the blank's colors
  const mine = (colors || []).length ? colors : blank.colors;
  const mySizes = (sizes || []).length ? sizes : blank.sizes;
  const wanted = blank.variants.filter(v => blank.colors.includes(v.color) && mine.includes(v.color) && blank.sizes.includes(v.size) && mySizes.includes(v.size));
  if (!wanted.length) throw new Error(`No colors or sizes picked for ${blank.name}.`);
  const own = size => (prices instanceof Map ? prices.get(size) : prices?.[size]);
  const priceOf = size => own(size) || (blank.prices instanceof Map ? blank.prices.get(size) : blank.prices?.[size]);
  const sellable = wanted.filter(v => priceOf(v.size));
  if (!sellable.length) throw new Error(`${blank.name} has no colors with prices yet.`);
  const groups = pickGroups(sellable);
  const pl = product.placement || {};
  const out = { products: [], mockups: {} };
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const body = {
      title: `${product.name} - ${blank.name}${textColor ? ` - ${textColor} text` : ""}${groups.length > 1 ? ` (${i + 1})` : ""}`,
      description: product.description || product.name,
      blueprint_id: blank.blueprintId, print_provider_id: blank.providerId,
      variants: g.map(v => ({ id: v.id, price: priceOf(v.size), is_enabled: true })),
      print_areas: [{ variant_ids: g.map(v => v.id), placeholders: [{ position: "front", images: [{ id: imageId, x: pl.x ?? 0.5, y: pl.y ?? 0.4, scale: pl.scale ?? 0.8, angle: 0 }] }] }],
    };
    const old = existing[i]?.id;
    let p;
    if (old) {
      // An update has to list every variant the Printify product has (it keeps the whole blueprint, the ones we
      // don't sell switched off), in both "variants" and the print area, or Printify refuses it (error 8251)
      const cur = await call("GET", `/shops/${shop.id}/products/${old}.json`).catch(e => { if (e.status === 404) return null; throw e; });
      if (cur) {
        const mine = new Set(g.map(v => v.id));
        const allIds = (cur.variants || []).map(v => v.id);
        g.forEach(v => { if (!allIds.includes(v.id)) allIds.push(v.id); });
        const curPrice = new Map((cur.variants || []).map(v => [v.id, v.price]));
        const update = { ...body,
          variants: allIds.map(id => mine.has(id)
            ? { id, price: priceOf(g.find(v => v.id === id).size), is_enabled: true }
            : { id, price: curPrice.get(id) || 9999, is_enabled: false }),
          print_areas: [{ ...body.print_areas[0], variant_ids: allIds }] };
        p = await call("PUT", `/shops/${shop.id}/products/${old}.json`, update);
      }
      // cur missing = Printify removed it (inactivity): make it again below
    }
    if (!p) p = await call("POST", `/shops/${shop.id}/products.json`, body);
    out.products.push({ id: p.id, variantIds: g.map(v => v.id) });
    if (!(p.images || []).length) p = await call("GET", `/shops/${shop.id}/products/${p.id}.json`).catch(() => p);   // mockups
    const colorOf = new Map(g.map(v => [v.id, v.color]));
    (p.images || []).forEach(img => {
      const c = (img.variant_ids || []).map(id => colorOf.get(id)).find(Boolean);
      if (c && (!out.mockups[c] || img.is_default)) out.mockups[c] = img.src;
    });
  }
  // leftover products from when the blank had more colors
  for (const extra of existing.slice(groups.length)) {
    await call("DELETE", `/shops/${shop.id}/products/${extra.id}.json`).catch(() => {});
  }
  return out;
}

// Whole colors per product, up to 100 variants each
function pickGroups(variants) {
  const byColor = new Map();
  variants.forEach(v => { if (!byColor.has(v.color)) byColor.set(v.color, []); byColor.get(v.color).push(v); });
  const groups = [[]];
  for (const vs of byColor.values()) {
    if (groups.at(-1).length + vs.length > 100) groups.push([]);
    groups.at(-1).push(...vs);
  }
  return groups.filter(g => g.length);
}

export async function deleteProducts(list = []) {
  const shop = await websiteShop();
  if (!shop) return;
  for (const p of list) await call("DELETE", `/shops/${shop.id}/products/${p.id}.json`).catch(() => {});
}

// ---- Backfill: designs already in her other Printify stores (Etsy etc.), read only ----
// Each one: the store, title, which shirt and print shop, the front design (upload id + placement) and a mockup.
export async function otherStoreDesigns() {
  const site = await websiteShop();
  const out = [];
  for (const s of (await shops()).filter(x => !site || x.id !== site.id)) {
    for (let page = 1; page <= 10; page++) {
      const r = await get(`/shops/${s.id}/products.json?limit=50&page=${page}`);
      for (const p of r.data || []) {
        const front = (p.print_areas || []).flatMap(a => a.placeholders || []).find(ph => ph.position === "front" && (ph.images || []).length);
        const img = front?.images?.[0];
        if (!img?.id) continue;
        out.push({ shop: s.title, channel: s.channel, id: p.id, title: p.title, blueprintId: p.blueprint_id, providerId: p.print_provider_id,
          image: { id: img.id, x: img.x, y: img.y, scale: img.scale, angle: img.angle || 0 },
          mockup: (p.images || []).find(i => i.is_default)?.src || p.images?.[0]?.src || "" });
      }
      if (!r.next_page_url || !(r.data || []).length) break;
    }
  }
  return out;
}

// A preview link for an uploaded design (shown in admin as the print file)
export async function uploadPreview(id) {
  const u = await get(`/uploads/${id}.json`, DAY).catch(() => null);
  return u?.preview_url || "";
}
