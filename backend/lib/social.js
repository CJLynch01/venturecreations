// lib/social.js - captions for each platform, and which shirts are due to be posted (or posted again).
import { PLATFORMS, SEASON_LEAD_DAYS } from "../config/social.js";
import { SEASONS, today } from "../config/seasons.js";
import { COLLECTIONS, collectionsFor } from "../config/shop.js";

const DAY = 864e5;
const mget = (m, k) => (m instanceof Map ? m.get(k) : m?.[k]);

// Hashtags: the shirt's own tags, its collections and season, then a few general ones
const COLLECTION_TAGS = {
  faith: ["faith", "christianshirt", "ldsmissionary"], christmas: ["christmas", "christmasshirt"],
  "mental-health": ["mentalhealthawareness", "semicolonproject"], cats: ["catlover", "catshirt"],
  muertos: ["diadelosmuertos", "sugarskull"], "halloween-fall": ["halloween", "halloweenshirt", "fallvibes"],
};
const hashWord = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
export function hashtags(p, n = 12) {
  const words = [
    ...(p.tags || []).map(hashWord),
    ...collectionsFor(p).flatMap(c => COLLECTION_TAGS[c] || []),
    hashWord(p.name).length <= 24 ? hashWord(p.name) : "",
    "graphictee", "tshirt", "shirtdesign", "smallbusiness", "venturecreations",
  ].filter(w => w && w.length > 2);
  return [...new Set(words)].slice(0, n).map(w => "#" + w);
}

const clip = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…");
const oneLine = s => String(s || "").replace(/\s+/g, " ").trim();

// Ready-to-post text for each platform. url = the shirt's page; price in dollars (lowest), from = "From $x"
export function captionsFor(p, { url, price, from }) {
  const name = p.name, desc = oneLine(p.description);
  const short = desc ? clip(desc, 220) : `${name}, a Venture Creations tee.`;
  const priceText = price ? `${from ? "From " : ""}$${Number(price).toFixed(2)}` : "";
  const coll = COLLECTIONS.filter(c => collectionsFor(p).includes(c.id)).pop();
  const tagged = (key, medium = "social") => `${url}${url.includes("?") ? "&" : "?"}utm_source=${key}&utm_medium=${medium}&utm_campaign=${encodeURIComponent(p.slug || "shirt")}`;
  const t = hashtags(p);
  return {
    pinterest: {
      title: clip(`${name} T-Shirt${coll && coll.id !== "fun" ? ` | ${coll.name}` : ""}`, 100),
      text: clip(`${short} ${priceText ? priceText + ", m" : "M"}ade to order in your size and color. ${t.slice(0, 5).join(" ")}`, 500),
      link: tagged("pinterest"),
    },
    instagram: { text: `${name} ✨\n\n${short}\n\n${priceText ? priceText + " · " : ""}Made to order. Shop the link in our bio!\n\n${t.join(" ")}` },
    facebook: { text: `${name}\n\n${short}\n\n${priceText ? priceText + " · " : ""}Made to order in your size and color.\nShop it here: ${tagged("facebook")}`, link: tagged("facebook") },
    tiktok: { text: `${name} ✨ ${clip(short, 120)} Link in bio! ${t.slice(0, 6).join(" ")}` },
    threads: { text: clip(`${name}: ${clip(short, 200)} ${priceText ? priceText + ". " : ""}${tagged("threads")}`, 500), link: tagged("threads") },
    x: { text: `${clip(`${name}: ${clip(short, 120)}`, 180)} ${t.slice(0, 2).join(" ")} ${tagged("x")}`, link: tagged("x") },
  };
}

// Ready-to-post text for a blog post. url = the post's page
export function captionsForPost(post, { url }) {
  const title = oneLine(post.title), summary = clip(oneLine(post.shortDescription || post.summary || ""), 240);
  const tagged = key => `${url}${url.includes("?") ? "&" : "?"}utm_source=${key}&utm_medium=social&utm_campaign=${encodeURIComponent("blog-" + (post.slug || "post"))}`;
  const t = [...new Set([...(post.hashtags || []).map(hashWord), "venturecreations", "smallbusiness"].filter(w => w && w.length > 2))].slice(0, 12).map(w => "#" + w);
  const lead = summary || title;
  return {
    pinterest: { title: clip(title, 100), text: clip(`${lead} Read the whole post on our blog. ${t.slice(0, 5).join(" ")}`, 500), link: tagged("pinterest") },
    instagram: { text: `${title} ✨\n\n${lead}\n\nThe whole post is on our blog: link in bio!\n\n${t.join(" ")}` },
    facebook: { text: `${title}\n\n${lead}\n\nRead it here: ${tagged("facebook")}`, link: tagged("facebook") },
    tiktok: { text: `${title} ✨ ${clip(lead, 140)} Full post: link in bio! ${t.slice(0, 6).join(" ")}` },
    threads: { text: clip(`${title}: ${clip(lead, 220)} ${tagged("threads")}`, 500), link: tagged("threads") },
    x: { text: `${clip(title, 150)} ${t.slice(0, 2).join(" ")} ${tagged("x")}`, link: tagged("x") },
  };
}

// The seasons a shirt belongs to (Halloween, Christmas...); none = post it any time of year
export const seasonsOf = p => SEASONS.filter(s => s.match(p));
export function inSeason(p, now = new Date()) {
  const mine = seasonsOf(p);
  if (!mine.length) return { seasonal: false, now: true, name: "" };
  const { y } = today(now);
  const hit = mine.find(s => {
    const [a, b] = s.range(y);
    const start = new Date(Date.UTC(y, Math.floor(a / 100) - 1, a % 100) - SEASON_LEAD_DAYS * DAY);
    const end = new Date(Date.UTC(y, Math.floor(b / 100) - 1, b % 100) + DAY);
    return now >= start && now < end;
  });
  return { seasonal: true, now: Boolean(hit), name: (hit || mine[0]).name };
}

// For one shirt: each platform's last post, when it's due again, and whether it's due now
export function statusFor(p, enabled = PLATFORMS.map(x => x.key), now = new Date()) {
  const log = p.social?.log || [];
  const season = inSeason(p, now);
  return PLATFORMS.filter(x => enabled.includes(x.key)).map(pl => {
    const mine = log.filter(l => l.platform === pl.key).sort((a, b) => new Date(b.at) - new Date(a.at));
    const last = mine[0] || null;
    const next = last ? new Date(new Date(last.at).getTime() + pl.every * DAY) : null;
    const due = season.now && (!next || next <= now);
    return { ...pl, last, count: mine.length, next, due, offSeason: !season.now, season: season.name };
  });
}

// Every shirt's due posts, most important first: never posted, in season, then the longest waiting
export function toPostList(products, enabled, now = new Date()) {
  const items = [];
  for (const p of products) {
    if (!(p.images || []).length) continue;
    for (const s of statusFor(p, enabled, now)) if (s.due) items.push({ product: p, platform: s, never: !s.last, wait: s.next ? now - s.next : Infinity, seasonal: inSeason(p, now).seasonal });
  }
  return items.sort((a, b) => (b.never - a.never) || (b.seasonal - a.seasonal) || (b.wait - a.wait));
}

export const savedCaption = (p, key, field = "text") => mget(p.social?.captions, field === "text" ? key : `${key}_${field}`) || "";
