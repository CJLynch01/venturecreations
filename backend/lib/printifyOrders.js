// lib/printifyOrders.js - paid orders with printed shirts.
// After payment the site builds the order in Printify as a DRAFT (nothing printed, nothing charged) and emails
// the shop. Elisha checks it in Admin > Approvals and either sends it to production or cancels it.
// Once it's at Printify, the site checks for tracking every hour and emails the customer when it ships.
import Blank from "../models/Blank.js";
import Order from "../models/Order.js";
import Product from "../models/product.js";
import PendingCheckout from "../models/PendingCheckout.js";
import { printifyCall, websiteShop, printifyEnabled } from "./printify.js";
import { sendMail, mailEnabled, shopAddress } from "./mailer.js";
import { orderLabel } from "./orders.js";
import { guessCarrier, trackingFor } from "./tracking.js";

const siteBase = () => (process.env.CLIENT_URL || "https://venturecreations.net").replace(/\/$/, "");
const money = c => "$" + (Number(c || 0) / 100).toFixed(2);

// Which Printify product and variant a printed choice is
async function printifyLine(product, blankId, color, size, version = "") {
  const st = (product.styles || []).find(s => String(s.blank) === String(blankId));
  const blank = st && await Blank.findById(blankId).lean();
  const v = blank?.variants.find(x => x.color === color && x.size === size);
  // designs with text colors: that text color's own Printify products
  const products = (product.versions || []).length ? ((st?.versions || []).find(x => x.key === version)?.products || []) : (st?.products || []);
  const p = v && products.find(x => (x.variantIds || []).includes(v.id));
  return p ? { printifyProductId: p.id, variantId: v.id } : null;
}

// At checkout: remember exactly what was bought (Stripe only keeps the line names)
export async function recordCheckout(sessionId, cart, social = "") {
  const lines = [];
  for (const l of cart.lines) {
    const line = { productId: l.product._id, name: l.product.name, styleName: l.styleName || "", how: l.how || "",
      color: l.color, size: l.size, quantity: l.quantity, price: l.each, version: l.version || "", versionName: l.versionName || "" };
    if (l.how === "printed") Object.assign(line, await printifyLine(l.product, l.style, l.color, l.size, l.version || "") || {});
    lines.push(line);
  }
  await PendingCheckout.create({ sessionId, lines, social });
}

const splitName = n => { const parts = String(n || "").trim().split(/\s+/); return { first_name: parts[0] || "Customer", last_name: parts.slice(1).join(" ") || "-" }; };

async function makeDraft(order) {
  const shop = await websiteShop();
  if (!shop) throw new Error("The website's Printify store isn't picked (Admin > Printify).");
  const missing = order.printify.lines.filter(l => !l.printifyProductId);
  if (missing.length) throw new Error(`Not in Printify yet: ${missing.map(l => `${l.name} (${l.color}, ${l.size})`).join("; ")}. Send the design to Printify, then click Try again.`);
  const a = order.shippingAddress || {};
  if (!a.line1 || !a.city || !a.postal_code) throw new Error("The shipping address is incomplete. Fix it, then try again.");
  const draft = await printifyCall("POST", `/shops/${shop.id}/orders.json`, {
    external_id: `${order._id}-${Date.now().toString(36)}`,
    label: orderLabel(order),
    line_items: order.printify.lines.map(l => ({ product_id: l.printifyProductId, variant_id: l.variantId, quantity: l.quantity })),
    shipping_method: 1,
    send_shipping_notification: false,          // the site emails the customer itself
    address_to: { ...splitName(a.name), email: order.email || "", country: a.country || "US", region: a.state || "",
      address1: a.line1, address2: a.line2 || "", city: a.city, zip: a.postal_code },
  });
  const full = await printifyCall("GET", `/shops/${shop.id}/orders/${draft.id}.json`).catch(() => null);
  order.printify.orderId = draft.id;
  order.printify.cost = full?.total_price ?? null;
  order.printify.shippingCost = full?.total_shipping ?? null;
  order.printify.state = "waiting";
  order.printify.error = undefined;
  order.printify.draftedAt = new Date();
}

// Called by the Stripe webhook right after the order is saved
export async function startPrintify(order) {
  const pending = await PendingCheckout.findOne({ sessionId: order.stripeSessionId }).lean();
  if (!pending) return;
  const printed = pending.lines.filter(l => l.how === "printed");
  order.hasVinyl = pending.lines.some(l => l.how === "vinyl");
  // Better names on the order lines (Stripe's names are cut to fit); quantities stay as Stripe charged them
  if (!printed.length) { await order.save(); return; }
  order.printify = { lines: printed.map(({ productId, name, styleName, version, versionName, color, size, quantity, printifyProductId, variantId }) =>
    ({ productId, name, styleName, version, versionName, color, size, quantity, printifyProductId, variantId })) };
  try {
    if (!printifyEnabled()) throw new Error("Printify isn't connected (PRINTIFY_TOKEN).");
    await makeDraft(order);
  } catch (e) {
    order.printify.state = "error";
    order.printify.error = e.message;
  }
  await order.save();
  await notifyShop(order).catch(e => console.error(`Approval email failed for ${orderLabel(order)}:`, e.message));
}

// "An order is waiting for your OK" to the shop's Gmail (and NOTIFY_EMAILS if set on Render)
async function notifyShop(order) {
  if (!mailEnabled) return;
  const to = [shopAddress(), ...String(process.env.NOTIFY_EMAILS || "").split(",")].map(s => s.trim()).filter(Boolean);
  if (!to.length) return;
  const p = order.printify, label = orderLabel(order), link = `${siteBase()}/admin/approvals#o-${order._id}`;
  const lines = p.lines.map(l => `${l.quantity} x ${l.name}${l.styleName ? ` (${l.styleName})` : ""}${l.versionName ? `, ${l.versionName} ink` : ""}, ${l.color}, ${l.size}`);
  const ok = p.state === "waiting";
  const text = [
    ok ? `Order ${label} is ready to send to Printify. Nothing is printed or charged until you approve it.` : `Order ${label} needs a look before it can go to Printify:`,
    ok ? "" : p.error, "",
    ...lines, "",
    `Customer paid: ${money(Math.round((order.total || 0) * 100))}`,
    ok ? `Printify will charge: ${money((p.cost || 0) + (p.shippingCost || 0))} (shirts ${money(p.cost)}, shipping ${money(p.shippingCost)})` : "",
    order.hasVinyl ? "This order also has vinyl shirts for you to make." : "", "",
    `Approve or cancel it here: ${link}`,
  ].filter(x => x !== "").join("\n");
  const esc = s => s.replace(/[<>&"]/g, ch => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[ch]);
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5">${esc(text).split("\n").join("<br>")
    .replace(esc(link), `<a href="${esc(link)}">Open Approvals</a>`)}</div>`;
  await sendMail({ to: to.join(", "), subject: ok ? `Approve order ${label} for Printify` : `Order ${label} needs a look`, text, html });
}

// ---- Elisha's buttons ----
export async function approve(order) {
  if (order.printify?.state !== "waiting") throw new Error("This order isn't waiting for approval.");
  const shop = await websiteShop();
  await printifyCall("POST", `/shops/${shop.id}/orders/${order.printify.orderId}/send_to_production.json`);
  order.printify.state = "sent"; order.printify.sentAt = new Date();
  await order.save();
}

export async function cancelDraft(order) {
  if (!["waiting", "error"].includes(order.printify?.state)) throw new Error("Only orders that haven't gone to Printify can be canceled here.");
  if (order.printify.orderId) {
    const shop = await websiteShop();
    await printifyCall("POST", `/shops/${shop.id}/orders/${order.printify.orderId}/cancel.json`).catch(e => { if (e.status !== 404) throw e; });
  }
  order.printify.state = "canceled"; order.printify.canceledAt = new Date();
  await order.save();
}

// New address (or a fixed problem): cancel the old draft and make a new one
export async function redoDraft(order, address) {
  if (!["waiting", "error"].includes(order.printify?.state)) throw new Error("This order already went to Printify.");
  if (address) order.shippingAddress = { ...(order.shippingAddress?.toObject?.() || order.shippingAddress || {}), ...address };
  if (order.printify.orderId) {
    const shop = await websiteShop();
    await printifyCall("POST", `/shops/${shop.id}/orders/${order.printify.orderId}/cancel.json`).catch(() => {});
    order.printify.orderId = undefined;
  }
  // a design that was missing from Printify may have been sent since: look the lines up again
  for (const l of order.printify.lines) {
    if (l.printifyProductId) continue;
    const product = await Product.findById(l.productId).lean();
    const blank = product && (product.styles || []).length ? await Blank.findOne({ _id: { $in: product.styles.map(s => s.blank) }, name: l.styleName }).lean() : null;
    if (blank) Object.assign(l, await printifyLine(product, blank._id, l.color, l.size, l.version || "") || {});
  }
  try { await makeDraft(order); } catch (e) { order.printify.state = "error"; order.printify.error = e.message; }
  await order.save();
}

// ---- Tracking: hourly, and whenever someone opens Approvals ----
export async function checkShipments() {
  if (!printifyEnabled()) return;
  const shop = await websiteShop().catch(() => null);
  if (!shop) return;
  const open = await Order.find({ "printify.state": "sent" });
  for (const order of open) {
    try {
      const p = await printifyCall("GET", `/shops/${shop.id}/orders/${order.printify.orderId}.json`);
      order.printify.checkedAt = new Date();
      if (p.status === "canceled") order.printify.state = "canceled";
      const s = (p.shipments || [])[0];
      if (s?.number) {
        order.printify.state = "shipped";
        if (!order.hasVinyl) { order.status = "shipped"; order.shippedAt = order.shippedAt || new Date(); }
        order.trackingNumber = order.trackingNumber || s.number;
        order.carrier = order.carrier || (/(usps|ups|fedex)/i.exec(s.carrier || "")?.[1]?.toLowerCase() ?? guessCarrier(s.number));
        await order.save();
        await emailShipped(order, s).catch(e => console.error(`Shipping email failed for ${orderLabel(order)}:`, e.message));
      } else await order.save();
    } catch (e) { console.error(`Printify check failed for ${orderLabel(order)}:`, e.message); }
  }
}

async function emailShipped(order, shipment) {
  if (!mailEnabled || !order.email) return;
  const t = trackingFor(order), label = orderLabel(order);
  const url = shipment.url || t?.url || "";
  const text = [`Good news: your Venture Creations order ${label} is on its way!`, "",
    ...order.printify.lines.map(l => `${l.quantity} x ${l.name}, ${l.color}, ${l.size}`), "",
    `Tracking: ${t ? t.carrier + " " : ""}${shipment.number}`, url, "",
    order.hasVinyl ? "Any vinyl shirts in your order ship separately; we'll email when they go out." : "",
    "Questions? Just reply to this email."].filter(x => x !== "").join("\n");
  await sendMail({ to: order.email, subject: `Your order ${label} has shipped`, text });
}

export function startShipmentChecks() {
  if (!printifyEnabled()) return;
  setTimeout(() => checkShipments().catch(() => {}), 60 * 1000);
  setInterval(() => checkShipments().catch(() => {}), 60 * 60 * 1000);
}
