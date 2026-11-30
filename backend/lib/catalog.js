// lib/catalog.js - every shirt ready for a shop card: link, collections, what's for sale and the lowest price.
import Product from "../models/product.js";
import * as SHOP from "../config/shop.js";
import { withSlugs } from "./seo.js";
import { isSetUp, offerFor, loadContext, fromPrice } from "./offers.js";

// Products with their collections attached
export async function allProducts() {
  const products = withSlugs(await Product.find().sort({ createdAt: -1 }));
  // Set-up shirts (printed styles / vinyl): attach what's for sale and the lowest price for cards and search engines
  const ready = products.filter(isSetUp);
  const ctx = ready.length ? await loadContext(ready) : null;
  return products.map(p => {
    const offer = ctx && isSetUp(p) ? offerFor(p, ctx) : [];
    const low = fromPrice(offer);
    return Object.assign(p, {
      collections: SHOP.collectionsFor(p), offer, displayPrice: low ?? p.price,
      priceFrom: offer.some(s => s.sizes.some(x => x.price / 100 !== low)),
      offerColors: offer.length ? [...new Set(offer.flatMap(s => s.colors.map(c => c.name)))] : null,
      offerHex: Object.fromEntries(offer.flatMap(s => s.colors.map(c => [c.name, c.hex]))),
    });
  });
}
