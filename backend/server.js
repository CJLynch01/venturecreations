// Environment setup
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, ".env") });

// Core modules
import express from "express";
import mongoose from "mongoose";
import session from "express-session";
import passport from "./config/passport.js";
import MongoStore from "connect-mongo";

// Models
import Product from "./models/product.js";
import BlogPost from "./models/BlogPost.js";

// Shop settings and cart
import * as SHOP from "./config/shop.js";
import { cartCount, clearCart, addItem } from "./lib/cart.js";
import { seasonMiddleware, seasonFirst } from "./config/seasons.js";
import { trackingFor, CARRIERS } from "./lib/tracking.js";
import { trackVisits, recordView } from "./lib/analytics.js";
import Order from "./models/Order.js";
import { invoiceData, keyMatches } from "./lib/invoice.js";
import { nextOrderNumber } from "./lib/orders.js";
import { withSlugs, siteUrl, absolute, productPath, productSummary, productJsonLd, breadcrumbJsonLd, storeJsonLd } from "./lib/seo.js";

// Routes
import productRoutes from "./routes/productRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import printifyRoutes from "./routes/printifyRoutes.js";
import socialRoutes from "./routes/socialRoutes.js";
import emailRoutes from "./routes/emailRoutes.js";
import cartRoutes from "./routes/cartRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import customerRoutes from "./routes/customerRoutes.js";
import checkoutRoutes from "./routes/checkout.js";
import blogRoutes from "./routes/blog.js";
import contactFormRoutes from "./routes/contactForm.js";
import webhookRoutes from "./routes/webhook.js";
import { isSetUp, offerFor, loadContext, fromPrice } from "./lib/offers.js";
import { variantsOf } from "./lib/variants.js";
import { startShipmentChecks } from "./lib/printifyOrders.js";
import { tidyBlankNames } from "./lib/printify.js";
import rateLimit from "express-rate-limit";

const app = express();
const PORT = process.env.PORT || 3000;
const PRODUCTION = process.env.NODE_ENV === "production";

// Render sits in front of the app: trust its proxy so each shopper's real IP is used for
// rate limits (otherwise every visitor shares one limit) and secure cookies work over https
app.set("trust proxy", 1);
app.disable("x-powered-by");

// Basic browser security headers
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  });
  if (PRODUCTION) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});
// The test site shows a banner and has checkout turned off
const TEST_SITE = process.env.TEST_SITE === "1";

// Rate limiters
const cartLimiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });
const checkoutLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const searchLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

// Webhook must be registered before express.json() parses the body
app.use("/webhook", webhookRoutes);

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "../frontend/public")));

app.use(
  session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({
      mongoUrl: process.env.MONGO_URI,
      collectionName: "sessions",
    }),
    cookie: {
      maxAge: 1000 * 60 * 60 * 24 * 14,   // two weeks, so a guest's cart is still there when they come back
      httpOnly: true,                      // page scripts can't read the login cookie
      sameSite: "lax",                     // other sites can't post forms (cart, admin) with it
      secure: PRODUCTION,                  // https only on the live site
    },
  })
);

app.use(passport.initialize());
app.use(passport.session());

// Current holiday season (decoration + seasonal shirts first); preview others with ?season=christmas
app.use(seasonMiddleware);

// Everything every page needs: who's signed in, the cart badge, shop settings
app.use(async (req, res, next) => {
  res.locals.user = req.user;
  res.locals.shop = SHOP;
  res.locals.testSite = TEST_SITE;
  res.locals.path = req.path;
  try { res.locals.cartCount = await cartCount(req); } catch (err) { console.error("Cart count failed:", err); res.locals.cartCount = 0; }
  // Search and link-preview defaults; pages fill in res.locals.seo with their own title, description and photo
  res.locals.siteUrl = siteUrl(req);
  res.locals.absolute = src => absolute(req, src);
  res.locals.productPath = productPath;
  res.locals.trackingFor = trackingFor;
  res.locals.carriers = CARRIERS;
  // Search Console / Bing Webmaster ownership codes, pasted into Render as env vars
  res.locals.siteVerify = { google: process.env.GOOGLE_SITE_VERIFICATION || "", bing: process.env.BING_SITE_VERIFICATION || "", pinterest: process.env.PINTEREST_SITE_VERIFICATION || "", facebook: process.env.FACEBOOK_DOMAIN_VERIFICATION || "" };
  res.locals.seo = { canonical: siteUrl(req) + req.path, noindex: /^\/(cart|checkout|customer|auth|admin|search|success)/.test(req.path) };
  next();
});

// Count shopper visits for the admin Analytics page (no cookies; admins and bots skipped)
app.use(trackVisits);
app.post("/v", rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false }), recordView);

// View Engine
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "../frontend/views"));

// Routes
app.use("/auth", authRoutes);
app.use("/api/products", productRoutes);
app.use("/admin", adminRoutes);
app.use("/admin", printifyRoutes);
app.use("/admin", socialRoutes);
app.use("/", emailRoutes);
app.use("/cart", cartLimiter, cartRoutes);
app.use("/customer", customerRoutes);
app.use("/checkout", checkoutLimiter, checkoutRoutes);
app.use("/", blogRoutes)
app.use("/contact", contactFormRoutes)

// Products with their collections attached
async function allProducts() {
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
const missionProduct = products => products.find(p => SHOP.MISSION_MATCH.test(`${p.category} ${p.name}`));

// Public Pages
app.get("/", async (req, res) => {
  const products = await allProducts();
  // Each collection's picture: its newest shirt not already used by another collection
  const used = new Set();
  const collections = SHOP.COLLECTIONS.map(c => {
    const inC = products.filter(p => p.collections.includes(c.id) && p.images?.length);
    const cover = inC.find(p => !used.has(String(p._id))) || inC[0];
    if (cover) used.add(String(cover._id));
    return { ...c, cover };
  }).filter(c => c.cover);
  const mission = missionProduct(products);
  // Top photos: shirts she tags "featured" come first, then the newest
  const featured = p => (p.tags || []).some(t => /featured/i.test(t));
  const season = res.locals.season;
  const hero = seasonFirst([...products.filter(featured), ...products.filter(p => !featured(p))], season).filter(p => p !== mission && p.images?.length).slice(0, 4);
  // This season's shirts, and the next holiday's when it's close (Christmas during Thanksgiving)
  const seasonal = season ? products.filter(season.match).slice(0, 8) : [];
  const upcoming = season?.upcoming ? products.filter(season.upcoming.match).slice(0, 8) : [];
  Object.assign(res.locals.seo, {
    canonical: siteUrl(req) + "/",
    description: "Custom shirts for every venture: custom missionary shirts, Christmas and faith tees, mental health, cats, Día de los Muertos and Halloween shirts, made to order with group discounts.",
    image: hero[0]?.images?.[0], jsonld: [storeJsonLd(req)],
  });
  res.render("home", { title: "Custom shirts for every venture", products: products.slice(0, 8), hero, collections, mission, seasonal, upcoming, page: "home" });
});

app.get("/shop", async (req, res) => {
  const products = await allProducts();
  const active = SHOP.COLLECTIONS.find(c => c.id === req.query.c) ? req.query.c : "all";
  const counts = Object.fromEntries(SHOP.COLLECTIONS.map(c => [c.id, products.filter(p => p.collections.includes(c.id)).length]));
  const list = seasonFirst(active === "all" ? products : products.filter(p => p.collections.includes(active)), res.locals.season);
  const coll = SHOP.COLLECTIONS.find(c => c.id === active);
  Object.assign(res.locals.seo, {
    canonical: siteUrl(req) + "/shop" + (coll ? `?c=${coll.id}` : ""),
    description: coll ? coll.blurb : "Shop every Venture Creations shirt: custom missionary shirts, faith, Christmas, mental health, cats, Día de los Muertos, Halloween and funny tees.",
    image: list[0]?.images?.[0],
  });
  res.render("shop", { title: coll ? `${coll.name} shirts` : "Shop all shirts", products: list, total: products.length, active, counts, page: "shop" });
});

app.get("/shop/:key", async (req, res) => {
  try {
    // Shirts live at readable addresses (/shop/nativity); old /shop/<id> links forward there
    const products = await allProducts();
    const key = String(req.params.key);
    const product = products.find(p => p.slug === key) || (/^[0-9a-f]{24}$/i.test(key) ? products.find(p => String(p._id) === key.toLowerCase()) : null);
    if (!product) return res.status(404).render("404");
    // The custom mission shirts have their own page
    const style = SHOP.missionStyleOf(product);
    if (style) return res.redirect(301, style.id === "original" ? "/custom" : `/custom?style=${style.id}`);
    if (key !== product.slug) return res.redirect(301, productPath(product));
    const related = products.filter(p => String(p._id) !== String(product._id) && SHOP.collectionsFor(product).some(c => p.collections.includes(c))).slice(0, 4);
    const coll = SHOP.COLLECTIONS.find(c => SHOP.collectionsFor(product).includes(c.id));
    Object.assign(res.locals.seo, {
      description: productSummary(product), image: product.images?.[0], type: "product", price: product.price,
      jsonld: [productJsonLd(req, product), breadcrumbJsonLd(req, [{ name: "Shop", path: "/shop" }, ...(coll ? [{ name: coll.name, path: `/shop?c=${coll.id}` }] : []), { name: product.name, path: productPath(product) }])],
    });
    res.render("shop/product", { title: product.name, product, related, page: "shop", offer: product.offer || [] });
  } catch (err) {
    if (err.name === "CastError") return res.status(404).render("404");
    console.error("Error loading product:", err);
    res.status(500).send("Failed to load product.");
  }
});

// Custom shirts (mission styles and the custom temple). /custom is the menu link; /mission keeps old links working.
app.get(["/mission", "/custom"], async (req, res) => {
  const products = await allProducts();
  // Every custom mission style that has a product in the shop
  const styles = SHOP.MISSION_STYLES.map(s => ({ ...s, product: products.find(p => s.match.test(p.name)) })).filter(s => s.product);
  if (!styles.length) return res.status(404).render("404");
  const active = styles.find(s => s.id === req.query.style) || styles[0];
  const canonical = siteUrl(req) + "/custom" + (active.id === styles[0].id ? "" : `?style=${active.id}`);
  const ld = productJsonLd(req, active.product);
  ld.offers.url = canonical;
  Object.assign(res.locals.seo, {
    canonical,
    description: active.id === "temple"
      ? "Custom LDS temple shirts: any temple, hand-drawn on a black tee, solid or outline, made to order."
      : active.things
      ? "Custom missionary shirts: your mission's state or country in the middle, four things that describe the mission, and the mission name, hand-drawn and made to order."
      : "Custom missionary flag shirts with the flag of the country where they serve and the mission name, made to order.",
    image: active.product.images?.[0], type: "product", price: active.product.price, jsonld: [ld],
  });
  res.render("mission", { title: active.id === "temple" ? "Custom LDS temple shirts" : active.things ? "Custom missionary shirts" : "Custom missionary flag shirts", styles, active, page: "mission" });
});

app.get("/groups", async (req, res) => {
  const products = await allProducts();
  Object.assign(res.locals.seo, { description: "Group shirts for youth conferences, treks, mission prep, reunions and homecomings. Prices drop at 12, 24 and 48 shirts." });
  res.render("groups", { title: "Group orders", products, mission: missionProduct(products), reqStyle: req.query.style || (req.query.mission === "1" ? "original" : ""), page: "groups" });
});

// Shipping and return policy (linked in the footer; Facebook, Google and Pinterest shops point to it)
app.get(["/returns", "/shipping"], (req, res) => {
  Object.assign(res.locals.seo, { description: "Venture Creations shipping and returns: $4.99 shipping plus $2 per extra shirt, free over $100. Made-to-order shirts; damaged, misprinted or wrong items replaced or refunded within 30 days." });
  res.render("returns", { title: "Shipping & returns", page: "returns" });
});

app.get("/privacy", (req, res) => {
  Object.assign(res.locals.seo, { description: "Venture Creations privacy policy: what we collect to make and ship your shirts, who it's shared with, and your choices. We never sell your information." });
  res.render("privacy", { title: "Privacy policy", page: "privacy" });
});

app.get("/terms", (req, res) => {
  Object.assign(res.locals.seo, { description: "Venture Creations terms and conditions: orders and payment, made-to-order shirts, custom and group shirts, and our designs." });
  res.render("terms", { title: "Terms & conditions", page: "terms" });
});

// Checkout link for the Facebook and Instagram shop. Meta sends ?products=<item id>:<qty>,... using the ids in
// /feeds/products.xml: a size/color id goes straight into the cart; a whole-shirt id (or a personalized shirt)
// needs choices, so it opens the shirt's page (one) or a short list (several).
app.get("/meta-checkout", async (req, res) => {
  const origin = /instagram/i.test(String(req.query.cart_origin || "")) ? "instagram" : "facebook";
  if (req.session) req.session.social = { ref: origin === "instagram" ? "Instagram" : "Facebook", at: Date.now() };
  const wanted = String(req.query.products || "").split(",").map(s => s.trim().split(":"))
    .filter(([id]) => /^[a-f0-9]{24}(-[a-f0-9]{10})?$/i.test(id)).slice(0, 20)
    .map(([id, q]) => ({ id, pid: id.slice(0, 24), qty: Math.max(1, Math.min(99, parseInt(q, 10) || 1)) }));
  const found = wanted.length ? withSlugs(await Product.find({ _id: { $in: [...new Set(wanted.map(w => w.pid))] } })) : [];
  const ctx = found.some(isSetUp) ? await loadContext(found.filter(isSetUp)) : null;
  const tag = `utm_source=${origin}&utm_medium=shop`;
  const choose = [];
  let added = 0;
  for (const w of wanted) {
    const p = found.find(x => String(x._id) === w.pid);
    if (!p) continue;
    const v = w.id.length > 24 && !SHOP.isPersonalized(p) && !SHOP.missionStyleOf(p)
      ? variantsOf(p, isSetUp(p) ? offerFor(p, ctx) : []).find(x => x.id === w.id) : null;
    if (v) {
      try { await addItem(req, { productId: p._id, style: v.style, version: v.version, color: v.color, size: v.size, quantity: w.qty }); added++; continue; }
      catch (e) { /* no longer for sale as sent: let them choose */ }
    }
    choose.push({ ...w, product: p, url: `${productPath(p)}?${tag}` });
  }
  if (!choose.length && added) return res.redirect(`/cart?${tag}`);
  if (!added && choose.length === 1) return res.redirect(choose[0].url);
  res.locals.seo.noindex = true;
  res.render("metaCheckout", { title: "Finish your order", items: choose, added });
});

// Search Bar
app.get("/search", searchLimiter, async (req, res) => {
  const query = String(req.query.q || "").slice(0, 60);
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  try {
    const results = query ? await Product.find({
      $or: [
        { name: { $regex: escaped, $options: "i" } },
        { category: { $regex: escaped, $options: "i" } },
        { tags: { $regex: escaped, $options: "i" } },
        { seasonalCategory: { $regex: escaped, $options: "i" } }
      ]
    }) : [];

    res.render("searchResults", { title: `Search: ${query}`, query, results, page: "search" });
  } catch (err) {
    console.error("Search error:", err);
    res.status(500).send("Something went wrong during the search.");
  }
});

// Invoice for one order: the shop's admins, the customer who's signed in, or anyone with the emailed link
app.get("/invoice/:id", async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).lean().catch(() => null);
    if (!order) return res.status(404).render("404");
    const isAdmin = req.user?.role === "Admin";
    const isOwner = req.user && order.userId && String(order.userId) === String(req.user._id);
    if (!isAdmin && !isOwner && !keyMatches(order, req.query.k)) return res.status(404).render("404");
    const o = { ...order, status: order.status || "paid" };
    const d = invoiceData(o);
    res.render("invoice", { ...d, o: { ...o, lines: d.lines }, isAdmin, sent: ["1", "fail"].includes(req.query.sent) ? req.query.sent : "" });
  } catch (err) {
    console.error("Invoice error:", err);
    res.status(500).send("Couldn't load the invoice.");
  }
});

// Stripe success/cancel routes
app.get('/success', async (req, res) => {
  // Signed-in carts are cleared by the Stripe webhook; a guest's cart lives in the session
  if (!req.user) { try { await clearCart(req); res.locals.cartCount = 0; } catch (err) { console.error(err); } }
  res.render('shop/success', { title: "Thank you", message: 'Your payment went through. Thank you! Your receipt is on its way to your email, and we\'ll email you again when your order ships.' });
});

app.get('/cancel', (req, res) => res.redirect('/cart'));

// For search engines: the list of every page and shirt, and which areas to skip
app.get("/sitemap.xml", async (req, res) => {
  const site = siteUrl(req);
  const products = await allProducts();
  const posts = await BlogPost.find({}, { slug: 1, updatedAt: 1, createdAt: 1 }).catch(() => []);
  const day = d => new Date(d || Date.now()).toISOString().slice(0, 10);
  const urls = [
    { loc: "/", pri: "1.0" }, { loc: "/shop", pri: "0.9" }, { loc: "/custom", pri: "0.9" }, { loc: "/groups", pri: "0.7" },
    { loc: "/blog", pri: "0.5" }, { loc: "/contact", pri: "0.4" }, { loc: "/returns", pri: "0.3" }, { loc: "/privacy", pri: "0.2" }, { loc: "/terms", pri: "0.2" },
    ...SHOP.MISSION_STYLES.slice(1).filter(s => products.some(p => s.match.test(p.name))).map(s => ({ loc: `/custom?style=${s.id}`, pri: "0.8" })),
    ...SHOP.COLLECTIONS.filter(c => products.some(p => p.collections.includes(c.id))).map(c => ({ loc: `/shop?c=${c.id}`, pri: "0.7" })),
    ...products.filter(p => !SHOP.missionStyleOf(p)).map(p => ({ loc: productPath(p), pri: "0.8", mod: day(p.updatedAt || p.createdAt) })),
    ...posts.filter(p => p.slug).map(p => ({ loc: `/blog/${p.slug}`, pri: "0.5", mod: day(p.updatedAt || p.createdAt) })),
  ];
  const esc = s => s.replace(/&/g, "&amp;");
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map(u => `  <url><loc>${esc(site + u.loc)}</loc>${u.mod ? `<lastmod>${u.mod}</lastmod>` : ""}<priority>${u.pri}</priority></url>`).join("\n") + "\n</urlset>\n");
});

// Product feed (Google Shopping format): Pinterest catalogs, Facebook/Instagram Shops, Google Merchant Center and
// TikTok Shop all read this one link and turn every shirt into a shoppable product with its price and photos.
app.get("/feeds/products.xml", async (req, res) => {
  const site = siteUrl(req).replace(/^http:\/\/(?!localhost|10\.|192\.)/, "https://");
  const x = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const pic = src => /^https?:\/\//.test(src) ? src : site + (src.startsWith("/") ? src : "/" + src);
  const products = (await allProducts()).filter(p => (p.images || []).length && (p.displayPrice ?? p.price) > 0 && !SHOP.missionStyleOf(p));
  // One item per buyable size/color/style/ink, grouped by shirt (item_group_id), so shops can show the choices
  // and send the exact one back to /meta-checkout
  const items = products.flatMap(p => {
    const coll = SHOP.COLLECTIONS.filter(c => p.collections.includes(c.id)).map(c => c.name);
    const common = (v) => `
    <title>${x(p.name + " T-Shirt")}</title>
    <description>${x(productSummary(p))}</description>
    <link>${x(site + productPath(p))}</link>
    <g:image_link>${x(pic(v.image || p.images[0]))}</g:image_link>
${[...(v.image ? p.images.slice(0, 9) : p.images.slice(1, 10))].map(src => `    <g:additional_image_link>${x(pic(src))}</g:additional_image_link>`).join("\n")}
    <g:availability>in stock</g:availability>
    <g:condition>new</g:condition>
    <g:price>${Number(v.price).toFixed(2)} USD</g:price>
    <g:brand>Venture Creations</g:brand>
    <g:google_product_category>212</g:google_product_category>
    <g:product_type>${x(["Shirts", ...coll].join(" > "))}</g:product_type>
    <g:age_group>adult</g:age_group>
    <g:gender>unisex</g:gender>
    <g:identifier_exists>no</g:identifier_exists>`;
    // FEED_VARIANTS=1 lists every size/color as its own item; off by default (2026-11-30, back to one item per shirt:
    // shoppers pick size and color on the shirt's page)
    const vs = process.env.FEED_VARIANTS === "1" ? variantsOf(p, p.offer || []) : [];
    if (!vs.length) return [`  <item>
    <g:id>${x(p._id)}</g:id>${common({ price: p.displayPrice ?? p.price })}
    ${(p.offerColors || p.colors || []).length ? `<g:color>${x((p.offerColors || p.colors).slice(0, 3).join("/"))}</g:color>` : ""}
  </item>`];
    // Shops need every color/size/ink in a group to be different, and style isn't one of their choices:
    // a shirt offered in two styles becomes one product per style ("... T-Shirt – Comfort Colors 1717")
    const styles = [...new Set(vs.map(v => v.style))];
    const group = v => styles.length > 1 ? `${p._id}-${v.style ? v.style.slice(-6) : "x"}` : String(p._id);
    const titled = v => styles.length > 1 && v.styleName ? `${p.name} T-Shirt – ${v.styleName}` : `${p.name} T-Shirt`;
    return vs.map(v => `  <item>
    <g:id>${x(v.id)}</g:id>
    <g:item_group_id>${x(group(v))}</g:item_group_id>${common(v).replace(`<title>${x(p.name + " T-Shirt")}</title>`, `<title>${x(titled(v))}</title>`)}
    ${v.color ? `<g:color>${x(v.color)}</g:color>` : ""}
    ${v.size ? `<g:size>${x(v.size)}</g:size>` : ""}
    ${v.styleName ? `<g:custom_label_0>${x(v.styleName)}</g:custom_label_0>` : ""}
    ${v.versionName ? `<g:pattern>${x(v.versionName + " ink")}</g:pattern>` : ""}
  </item>`);
  });
  res.type("application/xml").set("Cache-Control", "public, max-age=3600").send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>
  <title>Venture Creations</title><link>${x(site)}</link><description>Venture Creations shirts</description>
${items.join("\n")}
</channel></rss>
`);
});

app.get("/robots.txt", (req, res) => {
  res.type("text/plain").send(TEST_SITE
    ? "User-agent: *\nDisallow: /\n"
    : `User-agent: *\nDisallow: /admin\nDisallow: /cart\nDisallow: /checkout\nDisallow: /customer\nDisallow: /auth\nDisallow: /search\nDisallow: /success\n\nSitemap: ${siteUrl(req)}/sitemap.xml\n`);
});

// 404 handler
app.use((req, res) => {
  res.locals.seo = { noindex: true };
  res.status(404).render("404", { title: "Page not found" });
});

// Orders from before order numbers existed get VC numbers, oldest first (runs once; later starts find none)
async function numberOldOrders() {
  const old = await Order.find({ number: { $exists: false } }, { _id: 1 }).sort({ createdAt: 1 }).lean();
  for (const o of old) await Order.updateOne({ _id: o._id, number: { $exists: false } }, { number: await nextOrderNumber() });
  if (old.length) console.log(`Numbered ${old.length} older orders`);
}

// Connect to DB and start server
mongoose
  .connect(process.env.MONGO_URI, process.env.MONGO_URI?.startsWith("mongodb+srv") ? { tls: true, tlsAllowInvalidCertificates: false } : {})
  .then(() => {
    console.log("MongoDB Connected");
    numberOldOrders().catch(err => console.error("Order numbering failed:", err.message));
    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}${TEST_SITE ? " (test site)" : ""}`);
    });
    startShipmentChecks();   // Printify orders: look for tracking every hour
    tidyBlankNames().catch(err => console.error("Couldn't tidy blank names:", err.message));
  })
  .catch((err) => console.error("MongoDB connection error:", err));
