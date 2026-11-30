// Site analytics kept in our own database: page views, shirts viewed, where visitors come from,
// add-to-cart and checkout. Admins and bots aren't counted. Read by the admin Analytics page.
// Page views come from a tiny beacon the page sends once a real browser has shown it for a moment
// (crawlers that pretend to be phones never run it); cart and checkout are counted on the server.
import crypto from "crypto";
import Visit from "../models/Visit.js";
import Order from "../models/Order.js";
import Product from "../models/product.js";
import Setting from "../models/Setting.js";

const TZ = "America/Denver";
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|facebookcatalog|facebot|meta-|headless|lighthouse|pingdom|uptime|curl|wget|python|axios|node-fetch|google|bing|yandex|baidu|semrush|ahrefs|petal|bytespider|meta-external|whatsapp|telegram|discord|slack|skype|linkedin|scanner|monitor/i;
const SKIP = /^\/(admin|api|auth|webhook|cart|checkout|customer|success)|\.\w{2,5}$/;

export const dayOf = d => new Date(d).toLocaleDateString("en-CA", { timeZone: TZ });

const SOURCES = [
  [/google\./, "Google"], [/bing\.|duckduckgo|yahoo\.|ecosia|search\.brave/, "Other search"],
  [/pinterest\.|pin\.it/, "Pinterest"], [/facebook\.|fb\.|messenger/, "Facebook"], [/instagram\./, "Instagram"],
  [/etsy\./, "Etsy"], [/tiktok\./, "TikTok"], [/threads\.(net|com)|^threads\./, "Threads"], [/^x\.|(^|\.)x\.com|twitter\.|^t\.co/, "X"],
  [/mail\.|outlook|gmail/, "Email"],
];
// Where the visitor came from: ?utm_source=... if the link had one, else the page that linked here
function source(req, referrer, utm) {
  utm = String(utm || "").toLowerCase();
  if (utm) return SOURCES.find(([re]) => re.test(utm + "."))?.[1] || utm.slice(0, 30);
  let host = "";
  try { host = new URL(referrer || "").hostname.replace(/^www\./, ""); } catch { return "Direct"; }
  if (!host || host === req.hostname.replace(/^www\./, "") || /(^|\.)venturecreations\.net$/.test(host)) return "";   // a click inside the site
  return SOURCES.find(([re]) => re.test(host))?.[1] || host.slice(0, 60);
}
const device = ua => /ipad|tablet|kindle|silk/i.test(ua) ? "Tablet" : /mobi|iphone|android/i.test(ua) ? "Phone" : "Computer";

function visitorId(req, day) {
  const secret = process.env.SESSION_SECRET || "vc";
  return crypto.createHash("sha256").update(`${secret}|${day}|${req.ip}|${req.get("user-agent") || ""}`).digest("base64url").slice(0, 16);
}

// Meta (Facebook/Instagram) checks the shop catalog, checkout link and photos from its own network with an ordinary-looking
// browser, so those visits are recognized by address (Meta's AS32934 ranges). Real shoppers come from phone/home networks.
const META_V4 = ["31.13.", "66.220.", "69.63.", "69.171.", "157.240.", "173.252.", "179.60.", "185.60.", "185.89.", "102.132.", "103.4.96.", "129.134.", "147.75.208.", "163.70.", "163.77.", "204.15.20.", "57.141.", "57.144."];
const isMeta = ip => { ip = String(ip || "").replace(/^::ffff:/, "").toLowerCase(); return ip.startsWith("2a03:2880:") || META_V4.some(p => ip.startsWith(p)); };
const skipVisitor = req => {
  const ua = req.get("user-agent") || "";
  return req.user?.role === "Admin" || !ua || BOT.test(ua) || isMeta(req.ip) || process.env.ANALYTICS_OFF === "1";
};
const save = (req, fields) => {
  const at = new Date(), day = dayOf(at);
  Visit.create({ at, day, device: device(req.get("user-agent") || ""), visitor: visitorId(req, day), ...fields })
    .catch(err => console.error("Analytics save failed:", err.message));
};

// Express middleware: counts add-to-cart and checkout steps once they succeed
export function trackVisits(req, res, next) {
  if (req.method !== "POST" || skipVisitor(req)) return next();
  const kind = /^\/cart\/(add|custom|group)$/.test(req.path) ? "cart" : req.path === "/checkout/create-checkout-session" ? "checkout" : null;
  if (kind) res.on("finish", async () => {
    if (res.statusCode !== 200) return;
    const extra = {};
    if (kind === "cart") {
      try {
        const b = req.body || {};
        const p = /^[a-f0-9]{24}$/.test(String(b.productId || "")) ? await Product.findById(b.productId, { name: 1 }).lean() : null;
        const bits = [b.size, b.color].filter(Boolean).map(String);
        extra.item = `${p?.name || (req.path.endsWith("/group") ? "Group order" : "A shirt")}${bits.length ? " · " + bits.join(" · ") : ""} × ${Number(b.quantity) || 1}`.slice(0, 200);
        const r = req.get("referer"); if (r) extra.from = new URL(r).pathname.slice(0, 200);
      } catch {}
    }
    save(req, { kind, path: req.path, ref: socialOf(req), ...extra });
  });
  next();
}

// POST /v from the page beacon: { p: path + search, r: document.referrer }
export function recordView(req, res) {
  res.status(204).end();
  const b = req.body && typeof req.body === "object" ? req.body : {};
  if (skipVisitor(req) || b.w) return;
  let url;
  try { url = new URL(String(b.p || ""), "https://x"); } catch { return; }
  const path = url.pathname.slice(0, 120);
  if (!path.startsWith("/") || SKIP.test(path)) return;
  const q = path === "/search" ? String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 60) : "";
  const ref = source(req, String(b.r || ""), url.searchParams.get("utm_source"));
  if (SOCIAL.includes(ref) && req.session) req.session.social = { ref, at: Date.now() };
  save(req, { kind: "page", path, ref, q: q || undefined });
}

// The social platforms on the Social page, as they're named in visits
export const SOCIAL = ["Pinterest", "Instagram", "Facebook", "TikTok", "Threads", "X"];
// The platform this visitor came from in the last 30 days, if any (sales from it count for that platform)
export const socialOf = req => { const s = req.session?.social; return s && Date.now() - s.at < 30 * 864e5 ? s.ref : ""; };

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

// The latest add-to-carts and checkouts, each with where that visitor came from that day (their first page view)
export async function recentCarts(n = 15) {
  const events = await Visit.find({ kind: { $in: ["cart", "checkout"] } }).sort({ at: -1 }).limit(n).lean();
  return Promise.all(events.map(async e => {
    const first = e.visitor ? await Visit.findOne({ kind: "page", day: e.day, visitor: e.visitor }).sort({ at: 1 }).lean() : null;
    return { at: e.at, kind: e.kind, item: e.item || "", from: e.from || "", device: e.device || "", source: e.ref || first?.ref || "", landed: first?.path || "" };
  }));
}

// One time: remove the Facebook catalog robot visits counted before they were filtered out (computer + Facebook, through Nov 29, 2026)
export async function removeOldMetaVisitsOnce() {
  if (await Setting.findOne({ key: "analytics.metaCleanup" }).lean()) return;
  const r = await Visit.deleteMany({ kind: "page", ref: "Facebook", device: "Computer", day: { $lte: "2026-11-29" } });
  await Setting.updateOne({ key: "analytics.metaCleanup" }, { $set: { value: { removed: r.deletedCount, at: new Date() } } }, { upsert: true });
  console.log(`Analytics: removed ${r.deletedCount} old Facebook robot visits`);
}

// Everything the Analytics page shows, for the last `days` days (with the period before for comparison)
export async function analyticsData(days, productNames) {
  const now = new Date();
  const start = new Date(now.getTime() - (days - 1) * 864e5);
  const startDay = dayOf(start), prevStartDay = dayOf(new Date(start.getTime() - days * 864e5));
  const inRange = { day: { $gte: startDay } }, inPrev = { day: { $gte: prevStartDay, $lt: startDay } };

  const count = (match, field) => Visit.aggregate([{ $match: match }, { $group: { _id: field ? `$${field}` : null, n: { $sum: 1 }, v: { $addToSet: "$visitor" } } },
    { $project: { n: 1, v: { $size: "$v" } } }, { $sort: { v: -1, n: -1 } }]);
  const visitors = async match => (await Visit.aggregate([{ $match: match }, { $group: { _id: { d: "$day", v: "$visitor" } } }, { $count: "n" }]))[0]?.n || 0;

  const [byDay, pages, sources, devices, searches, totals, prevTotals, uniq, prevUniq, carts, checkouts, prevCarts, orders, prevOrders, shirtViewers] = await Promise.all([
    Visit.aggregate([{ $match: { ...inRange, kind: "page" } }, { $group: { _id: "$day", n: { $sum: 1 }, v: { $addToSet: "$visitor" } } }, { $project: { n: 1, v: { $size: "$v" } } }]),
    count({ ...inRange, kind: "page" }, "path"),
    count({ ...inRange, kind: "page", ref: { $nin: ["", null] } }, "ref"),
    count({ ...inRange, kind: "page" }, "device"),
    count({ ...inRange, kind: "page", q: { $nin: ["", null] } }, "q"),
    Visit.countDocuments({ ...inRange, kind: "page" }),
    Visit.countDocuments({ ...inPrev, kind: "page" }),
    visitors({ ...inRange, kind: "page" }),
    visitors({ ...inPrev, kind: "page" }),
    count({ ...inRange, kind: "cart" }),
    count({ ...inRange, kind: "checkout" }),
    count({ ...inPrev, kind: "cart" }),
    Order.find({ createdAt: { $gte: new Date(startDay + "T00:00:00-07:00") } }).lean(),
    Order.countDocuments({ createdAt: { $gte: new Date(prevStartDay + "T00:00:00-07:00"), $lt: new Date(startDay + "T00:00:00-07:00") } }),
    visitors({ ...inRange, kind: "page", path: /^\/shop\/[^/]+$/ }),
  ]);

  // Every day in the range, including quiet ones
  const map = new Map(byDay.map(d => [d._id, d]));
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = dayOf(new Date(now.getTime() - i * 864e5));
    series.push({ day: d, visitors: map.get(d)?.v || 0, views: map.get(d)?.n || 0 });
  }

  const shirts = pages.filter(p => /^\/shop\/[^/]+$/.test(p._id)).map(p => ({ name: productNames.get(p._id) || p._id.replace("/shop/", ""), path: p._id, views: p.n, visitors: p.v })).slice(0, 10);
  const NAMED = { "/": "Home", "/shop": "Shop", "/custom": "Custom shirts", "/mission": "Custom shirts", "/groups": "Group orders",
    "/search": "Search results", "/blog": "Blog", "/contact": "Contact", "/cart": "Cart", "/success": "Order thank-you page" };
  const label = p => NAMED[p] || productNames.get(p) || (p.startsWith("/blog/") ? "Blog: " + p.slice(6).replace(/-/g, " ") : p);
  const cartN = carts[0]?.n || 0, checkoutN = checkouts[0]?.n || 0;

  return {
    days, startDay,
    series,
    totals: {
      visitors: uniq, prevVisitors: prevUniq, views: totals, prevViews: prevTotals,
      carts: cartN, prevCarts: prevCarts[0]?.n || 0, orders: orders.length, prevOrders,
      sales: orders.reduce((a, o) => a + (o.total || 0), 0), conversion: pct(orders.length, uniq),
    },
    funnel: [
      { label: "Visited the site", n: uniq },
      { label: "Looked at a shirt", n: shirtViewers },
      { label: "Added to cart", n: carts[0]?.v || 0 },
      { label: "Started checkout", n: checkouts[0]?.v || 0 },
      { label: "Paid", n: orders.length },
    ],
    shirts,
    pages: pages.slice(0, 10).map(p => ({ label: label(p._id), path: p._id, views: p.n, visitors: p.v })),
    sources: sources.slice(0, 8).map(s => ({ label: s._id, visitors: s.v })),
    devices: devices.map(d => ({ label: d._id, visitors: d.v })),
    searches: searches.slice(0, 10).map(s => ({ label: s._id, n: s.n })),
    checkoutN,
  };
}

// Social report: for each platform, visitors it sent, shirts they looked at, carts, checkouts, orders and sales
// (an order counts for the platform the buyer came from in the 30 days before), plus the shirts it sent people to.
export async function socialStats(days, productNames = new Map(), pathFilter = null) {
  const start = new Date(Date.now() - (days - 1) * 864e5), startDay = dayOf(start);
  const base = { day: { $gte: startDay }, ref: { $in: SOCIAL } };
  const pageMatch = { ...base, kind: "page", ...(pathFilter ? { path: pathFilter } : {}) };
  const [pages, events, shirts, orders] = await Promise.all([
    Visit.aggregate([{ $match: pageMatch }, { $group: { _id: "$ref", n: { $sum: 1 }, v: { $addToSet: "$visitor" } } }, { $project: { n: 1, v: { $size: "$v" } } }]),
    pathFilter ? [] : Visit.aggregate([{ $match: { ...base, kind: { $in: ["cart", "checkout"] } } }, { $group: { _id: { r: "$ref", k: "$kind" }, n: { $sum: 1 } } }]),
    Visit.aggregate([{ $match: { ...pageMatch, path: pathFilter || /^\/shop\/[^/]+$/ } }, { $group: { _id: { p: "$path", r: "$ref" }, n: { $sum: 1 }, v: { $addToSet: "$visitor" } } }, { $project: { n: 1, v: { $size: "$v" } } }]),
    Order.find({ createdAt: { $gte: new Date(startDay + "T00:00:00-07:00") }, socialSource: { $in: SOCIAL } }, { socialSource: 1, total: 1, items: 1 }).lean(),
  ]);
  const rows = SOCIAL.map(name => {
    const pg = pages.find(p => p._id === name);
    const ev = k => events.find(e => e._id.r === name && e._id.k === k)?.n || 0;
    const os = orders.filter(o => o.socialSource === name);
    return { name, visitors: pg?.v || 0, views: pg?.n || 0, carts: ev("cart"), checkouts: ev("checkout"),
      orders: os.length, sales: os.reduce((a, o) => a + (o.total || 0), 0) };
  });
  const byShirt = new Map();
  const rowFor = k => byShirt.get(k) || byShirt.set(k, { path: k, name: productNames.get(k) || k.replace("/shop/", ""), visitors: 0, views: 0, orders: 0, shirts: 0, sales: 0, from: {} }).get(k);
  const bump = (row, ref, field, n) => { row[field] += n; const f = (row.from[ref] ||= { visitors: 0, views: 0, orders: 0, sales: 0 }); f[field] = (f[field] || 0) + n; };
  for (const s of shirts) { const row = rowFor(s._id.p); bump(row, s._id.r, "visitors", s.v); bump(row, s._id.r, "views", s.n); }
  // Orders per shirt: an order line's name starts with the shirt's name ("Nativity — Bella Canvas 3001 · M · Black")
  const byName = [...productNames.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const o of orders) {
    const counted = new Set();
    for (const it of o.items || []) {
      const hit = byName.find(([, n]) => it.name === n || String(it.name || "").startsWith(n + " — "));
      if (!hit || (pathFilter && hit[0] !== String(pathFilter))) continue;
      const row = rowFor(hit[0]);
      if (!counted.has(hit[0])) { bump(row, o.socialSource, "orders", 1); counted.add(hit[0]); }
      row.shirts += it.quantity || 1;
      bump(row, o.socialSource, "sales", (it.price || 0));
    }
  }
  return { days, rows, total: rows.reduce((a, r) => ({ visitors: a.visitors + r.visitors, orders: a.orders + r.orders, sales: a.sales + r.sales }), { visitors: 0, orders: 0, sales: 0 }),
    shirts: [...byShirt.values()].sort((a, b) => (b.sales - a.sales) || (b.orders - a.orders) || (b.visitors - a.visitors)).slice(0, 15) };
}
