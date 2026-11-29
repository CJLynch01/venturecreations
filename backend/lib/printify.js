// lib/printify.js - read-only Printify connection (step 1 of selling "Printed" shirts through Printify).
// Uses PRINTIFY_TOKEN (a personal access token, set on Render). Nothing here creates, changes or orders anything.
// Results are cached for 10 minutes so the admin page doesn't eat into Printify's rate limit.

const API = "https://api.printify.com/v1";

// The blanks we sell, matched in Printify's catalog by brand + model. The print shop we use for them.
export const BLANKS = [
  { key: "bella-3001", label: "Bella+Canvas 3001", brand: /bella/i, model: /\b3001\b/ },
  { key: "cc-1717", label: "Comfort Colors 1717", brand: /comfort colors/i, model: /\b1717\b/ },
];
export const PROVIDER = /monster digital/i;

export const printifyEnabled = () => Boolean(process.env.PRINTIFY_TOKEN);

const cache = new Map();
async function get(path, { ttl = 10 * 60 * 1000 } = {}) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const res = await fetch(API + path, {
    headers: { Authorization: `Bearer ${process.env.PRINTIFY_TOKEN}`, "User-Agent": "VentureCreations-Site", Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 200);
    const err = new Error(res.status === 401 ? "Printify didn't accept the token (expired or wrong?)."
      : res.status === 403 ? "The token is missing a permission (scope) for this."
      : res.status === 429 ? "Printify says too many requests - try again in a minute."
      : `Printify answered ${res.status}. ${text}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  cache.set(path, { at: Date.now(), data });
  return data;
}

export const clearPrintifyCache = () => cache.clear();

// Products in a shop (Printify pages these; 50 at a time is its max)
async function shopProducts(shopId) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const r = await get(`/shops/${shopId}/products.json?limit=50&page=${page}`);
    all.push(...(r.data || []));
    if (!r.next_page_url || !(r.data || []).length) break;
  }
  return all;
}

const SIZE_ORDER = ["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];
const sizeRank = s => { const i = SIZE_ORDER.indexOf(String(s).toUpperCase()); return i < 0 ? 99 : i; };

// Everything the admin Printify page shows. Each part fails on its own so one bad call doesn't blank the page.
export async function printifyOverview() {
  const out = { enabled: printifyEnabled(), shops: [], blanks: [], errors: [] };
  if (!out.enabled) return out;

  try {
    out.shops = (await get("/shops.json")).map(s => ({ id: s.id, title: s.title, channel: s.sales_channel }));
  } catch (e) { out.errors.push(`Stores: ${e.message}`); return out; }

  // Costs per size come from products already in Printify (the catalog itself doesn't list costs)
  const products = [];
  for (const s of out.shops) {
    try { products.push(...(await shopProducts(s.id)).map(p => ({ ...p, shopTitle: s.title }))); }
    catch (e) { out.errors.push(`Products in ${s.title}: ${e.message}`); }
  }

  let catalog = [];
  try { catalog = await get("/catalog/blueprints.json", { ttl: 24 * 3600 * 1000 }); }
  catch (e) { out.errors.push(`Catalog: ${e.message}`); }

  for (const b of BLANKS) {
    const bp = catalog.find(x => b.brand.test(x.brand || "") && b.model.test(x.model || ""));
    const blank = { ...b, found: Boolean(bp), blueprintId: bp?.id, title: bp?.title, provider: null, colors: [], sizes: [], costs: [], shipping: null, products: 0 };
    out.blanks.push(blank);
    if (!bp) continue;
    try {
      const providers = await get(`/catalog/blueprints/${bp.id}/print_providers.json`);
      const pp = providers.find(p => PROVIDER.test(p.title || ""));
      if (!pp) { blank.providerNames = providers.map(p => p.title); continue; }
      blank.provider = { id: pp.id, title: pp.title };

      const v = await get(`/catalog/blueprints/${bp.id}/print_providers/${pp.id}/variants.json`);
      const variants = v.variants || [];
      blank.colors = [...new Set(variants.map(x => x.options?.color).filter(Boolean))].sort();
      blank.sizes = [...new Set(variants.map(x => x.options?.size).filter(Boolean))].sort((a, c) => sizeRank(a) - sizeRank(c));

      // Color swatches from any of her products on this blank (the catalog doesn't give hex codes)
      const mine = products.filter(p => p.blueprint_id === bp.id && p.print_provider_id === pp.id);
      blank.products = mine.length;
      const hex = {};
      mine.forEach(p => (p.options || []).filter(o => o.type === "color").forEach(o => (o.values || []).forEach(val => { if (val.colors?.[0]) hex[val.title] = val.colors[0]; })));
      blank.hex = hex;

      // Cost per size: the lowest cost Printify charges for that size across her products
      const bySize = {};
      mine.forEach(p => (p.variants || []).forEach(x => {
        const size = String(x.title || "").split(" / ").map(t => t.trim()).find(t => sizeRank(t) < 99);
        if (!size || !x.cost) return;
        bySize[size] = Math.min(bySize[size] ?? Infinity, x.cost);
      }));
      blank.costs = Object.entries(bySize).sort((a, c) => sizeRank(a[0]) - sizeRank(c[0])).map(([size, cost]) => ({ size, cost }));

      try {
        const ship = await get(`/catalog/blueprints/${bp.id}/print_providers/${pp.id}/shipping.json`);
        const us = (ship.profiles || []).find(p => (p.countries || []).includes("US"));
        if (us) blank.shipping = { first: us.first_item?.cost, additional: us.additional_items?.cost, handlingDays: ship.handling_time?.value };
      } catch (e) { out.errors.push(`${b.label} shipping: ${e.message}`); }
    } catch (e) { out.errors.push(`${b.label}: ${e.message}`); }
  }
  return out;
}
