// routes/emailRoutes.js - the email list: sign-up (pop-up, footer, thank-you page), one-click unsubscribe,
// and the admin Email page (the list, the mailing address, and sending an announcement).
import express from "express";
import rateLimit from "express-rate-limit";
import { ensureAdmin } from "../middleware/auth.js";
import Subscriber from "../models/Subscriber.js";
import Setting from "../models/Setting.js";
import { subscribe, unsubscribe, postalAddress, sendAnnouncement, sendJob } from "../lib/emailList.js";
import { mailEnabled } from "../lib/mailer.js";

const router = express.Router();
const signupLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false });

// Sign up. Returns the 10% code to show right away (it's emailed too).
router.post("/subscribe", signupLimiter, async (req, res) => {
  try {
    if (req.body.website) return res.json({ ok: true });                  // bots fill the hidden field
    const source = ["popup", "footer", "thanks"].includes(req.body.source) ? req.body.source : "site";
    const { sub, isNew } = await subscribe(req.body.email, source);
    if (req.session) req.session.subscribed = true;
    res.json({ ok: true, code: sub.code || "", again: !isNew });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.status ? e.message : "That didn't go through. Try again in a moment." });
  }
});

// One-click unsubscribe: the link in every email (GET shows the page; POST is the email app's one-click button)
router.get("/unsubscribe/:token", async (req, res) => {
  // ?back=1 is the page after "keep me on the list", so it only shows the status
  const sub = req.query.back === "1" ? await Subscriber.findOne({ token: req.params.token }).lean().catch(() => null)
    : await unsubscribe(req.params.token).catch(() => null);
  res.locals.seo.noindex = true;
  res.render("unsubscribe", { title: "Unsubscribed", sub });
});
router.post("/unsubscribe/:token", async (req, res) => { await unsubscribe(req.params.token).catch(() => null); res.sendStatus(200); });
router.post("/unsubscribe/:token/rejoin", async (req, res) => {
  const sub = await Subscriber.findOne({ token: req.params.token });
  if (sub) await Subscriber.updateOne({ _id: sub._id }, { status: "subscribed", $unset: { unsubscribedAt: 1 } });
  res.redirect(`/unsubscribe/${req.params.token}?back=1`);
});

// ---- Admin: Email page ----
router.get("/admin/email", ensureAdmin, async (req, res) => {
  const [subs, postal] = await Promise.all([Subscriber.find().sort({ createdAt: -1 }).lean(), postalAddress()]);
  const postalSet = Boolean((await Setting.findOne({ key: "email.postal" }).lean())?.value);
  res.render("admin/email", { title: "Email list", subs, postal, postalSet, job: sendJob, mailEnabled, saved: req.query.saved || "", error: req.query.error || "" });
});
router.post("/admin/email/postal", ensureAdmin, async (req, res) => {
  const v = String(req.body.postal || "").trim().slice(0, 200);
  await Setting.updateOne({ key: "email.postal" }, { $set: { value: v, updatedAt: new Date() } }, { upsert: true });
  res.redirect("/admin/email?saved=postal");
});
router.post("/admin/email/add", ensureAdmin, async (req, res) => {
  try { await subscribe(req.body.email, "admin"); res.redirect("/admin/email?saved=added"); }
  catch (e) { res.redirect("/admin/email?error=" + encodeURIComponent(e.message)); }
});
router.post("/admin/email/send", ensureAdmin, async (req, res) => {
  try {
    if (!(await Setting.findOne({ key: "email.postal" }).lean())?.value) throw new Error("Add the mailing address first (the law requires it on every email).");
    const subject = String(req.body.subject || "").trim().slice(0, 150);
    if (!subject || !String(req.body.body || "").trim()) throw new Error("Add a subject and a message.");
    await sendAnnouncement({ subject, title: String(req.body.title || "").trim().slice(0, 150), body: String(req.body.body).slice(0, 8000),
      buttonLabel: String(req.body.buttonLabel || "").trim().slice(0, 40), buttonUrl: String(req.body.buttonUrl || "").trim().slice(0, 500) });
    res.redirect("/admin/email?saved=sending");
  } catch (e) { res.redirect("/admin/email?error=" + encodeURIComponent(e.message)); }
});
router.get("/admin/email/status", ensureAdmin, (req, res) => res.json(sendJob));
router.get("/admin/email/list.csv", ensureAdmin, async (req, res) => {
  const subs = await Subscriber.find().sort({ createdAt: 1 }).lean();
  const q = s => `"${String(s ?? "").replace(/"/g, '""')}"`;
  res.type("text/csv").set("Content-Disposition", 'attachment; filename="venture-creations-email-list.csv"')
    .send(["email,status,joined,source,code", ...subs.map(s => [s.email, s.status, new Date(s.createdAt).toISOString().slice(0, 10), s.source, s.code || ""].map(q).join(","))].join("\n"));
});

export default router;
