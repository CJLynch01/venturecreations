// The email list: sign-ups (with a one-time 10% code), the welcome email, the "you left something" email
// for Stripe checkouts people didn't finish (only if they ticked the email box at checkout), and announcements.
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import ejs from "ejs";
import Subscriber from "../models/Subscriber.js";
import Setting from "../models/Setting.js";
import stripe from "../config/stripe.js";
import { sendMail, mailEnabled } from "./mailer.js";

const VIEWS = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../frontend/views");
export const siteBase = () => (process.env.CLIENT_URL || "https://venturecreations.net").replace(/\/$/, "");
export const unsubscribeUrl = s => `${siteBase()}/unsubscribe/${s.token}`;
export const validEmail = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(String(e || "").trim());

// The mailing address the law requires at the bottom of every marketing email (set on the admin Email page)
export async function postalAddress() {
  return (await Setting.findOne({ key: "email.postal" }).lean())?.value || "Venture Creations · Utah, USA";
}

// A one-time 10% code from Stripe (works once, for 90 days). The test site has no Stripe, so it gets a pretend one.
const COUPON = "vc-welcome-10";
async function welcomeCode() {
  if (!stripe) return "TEST10";
  try { await stripe.coupons.retrieve(COUPON); }
  catch (e) { await stripe.coupons.create({ id: COUPON, percent_off: 10, duration: "once", name: "10% off (welcome)" }); }
  for (let i = 0; i < 3; i++) {
    const code = "WELCOME-" + crypto.randomBytes(3).toString("hex").toUpperCase();
    try {
      await stripe.promotionCodes.create({ coupon: COUPON, code, max_redemptions: 1, expires_at: Math.floor(Date.now() / 1000) + 90 * 86400 });
      return code;
    } catch (e) { if (i === 2) throw e; }
  }
}

async function render(locals) {
  return ejs.renderFile(path.join(VIEWS, "email/list.ejs"), { postal: await postalAddress(), ...locals });
}
async function sendTo(sub, { subject, text, ...locals }) {
  const html = await render({ ...locals, unsubscribeUrl: unsubscribeUrl(sub) });
  await sendMail({ to: sub.email, subject, text: `${text}\n\nUnsubscribe: ${unsubscribeUrl(sub)}`, html,
    headers: { "List-Unsubscribe": `<${unsubscribeUrl(sub)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
  await Subscriber.updateOne({ _id: sub._id }, { lastEmailedAt: new Date() });
}

// Join the list. New sign-ups get a code and a welcome email; joining again just turns them back on.
// withCode=false for people who joined while buying (they just placed an order).
export async function subscribe(email, source, { withCode = true } = {}) {
  email = String(email || "").trim().toLowerCase();
  if (!validEmail(email)) throw Object.assign(new Error("That email doesn't look right."), { status: 400 });
  let sub = await Subscriber.findOne({ email });
  const isNew = !sub;
  if (!sub) sub = await Subscriber.create({ email, source, token: crypto.randomBytes(18).toString("base64url") });
  else if (sub.status !== "subscribed") { sub.status = "subscribed"; sub.unsubscribedAt = undefined; await sub.save(); }
  if (withCode && !sub.code) {
    try { sub.code = await welcomeCode(); await sub.save(); }
    catch (e) { console.error("Couldn't make a welcome code:", e.message); }   // they still join; the email just has no code
  }
  if (isNew && mailEnabled) {
    const shop = `${siteBase()}/shop?utm_source=email&utm_medium=welcome`;
    sendTo(sub, sub.code ? {
      subject: "Your 10% off code from Venture Creations",
      eyebrow: "Welcome", title: "Thanks for joining!",
      paragraphs: ["Here's 10% off your first order. We'll send new designs, holiday shirts and the occasional deal, never spam.",
        "Every shirt is made to order, and group orders get even bigger discounts."],
      code: sub.code, button: { label: "Shop the shirts", url: shop },
      text: `Thanks for joining! Your 10% off code: ${sub.code} (enter it at checkout). Shop: ${shop}`,
    } : {
      subject: "You're on the Venture Creations list",
      eyebrow: "Welcome", title: "Thanks for joining!",
      paragraphs: ["We'll send new designs, holiday shirts and the occasional deal, never spam."],
      button: { label: "See new shirts", url: shop },
      text: `Thanks for joining the Venture Creations list. Shop: ${shop}`,
    }).then(() => Subscriber.updateOne({ _id: sub._id }, { welcomedAt: new Date() }))
      .catch(e => console.error("Welcome email failed:", e.message));
  }
  return { sub, isNew };
}

export async function unsubscribe(token) {
  const sub = await Subscriber.findOne({ token });
  if (sub && sub.status !== "unsubscribed") { sub.status = "unsubscribed"; sub.unsubscribedAt = new Date(); await sub.save(); }
  return sub;
}

// A Stripe checkout ran out without paying. If they ticked "email me" at checkout, send one reminder with the link back.
export async function remindAbandoned(session) {
  const email = session.customer_details?.email || session.customer_email;
  const url = session.after_expiration?.recovery?.url;
  if (!email || !url || session.consent?.promotions !== "opt_in" || !mailEnabled) return false;
  const { sub } = await subscribe(email, "checkout", { withCode: false });
  if (sub.status !== "subscribed" || sub.recoveredSessions.includes(session.id)) return false;
  await sendTo(sub, {
    subject: "You left something at Venture Creations",
    eyebrow: "Still thinking it over?", title: "Your shirts are waiting",
    paragraphs: ["You started an order but didn't finish checking out. Your cart is saved, and the link below takes you right back.",
      "Questions about sizing or colors? Just reply to this email."],
    button: { label: "Finish my order", url }, text: `You left something in your cart. Finish your order: ${url}`,
  });
  await Subscriber.updateOne({ _id: sub._id }, { $push: { recoveredSessions: session.id } });
  return true;
}

// Announcements to everyone subscribed, one at a time (Gmail allows about 500 emails a day)
export const sendJob = { running: false, total: 0, sent: 0, failed: 0, subject: "", startedAt: null };
export async function sendAnnouncement({ subject, title, body, buttonLabel, buttonUrl }) {
  if (sendJob.running) throw new Error("An email is already sending.");
  if (!mailEnabled) throw new Error("Email isn't set up.");
  const subs = await Subscriber.find({ status: "subscribed" }).lean();
  Object.assign(sendJob, { running: true, total: subs.length, sent: 0, failed: 0, subject, startedAt: new Date() });
  const paragraphs = String(body || "").split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const button = buttonLabel && /^https?:\/\//.test(buttonUrl || "") ? { label: buttonLabel, url: buttonUrl } : null;
  (async () => {
    for (const s of subs) {
      try { await sendTo(s, { subject, title: title || subject, paragraphs, button, text: [title, ...paragraphs, button ? `${button.label}: ${button.url}` : ""].filter(Boolean).join("\n\n") }); sendJob.sent++; }
      catch (e) { sendJob.failed++; console.error("List email failed:", s.email, e.message); }
      await new Promise(r => setTimeout(r, 1200));
    }
    sendJob.running = false;
  })();
  return subs.length;
}
