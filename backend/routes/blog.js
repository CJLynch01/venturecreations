// routes/blog.js - the blog (public pages), writing posts, and each post's Share page
// (pictures sized for every platform, captions with the post's link, and what was posted where).
import express from "express";
import BlogPost from "../models/BlogPost.js";
import { ensureAdmin } from "../middleware/auth.js";
import { uploadsEnabled } from "../lib/uploads.js";
import { allProducts } from "../lib/catalog.js";
import { formatPost, plainText, shirtSlugsIn } from "../lib/blogFormat.js";
import { PLATFORMS, PLATFORM } from "../config/social.js";
import { captionsForPost, statusFor } from "../lib/social.js";
import { siteUrl, absolute } from "../lib/seo.js";
import { socialStats } from "../lib/analytics.js";
import { enabledPlatforms } from "./socialRoutes.js";

const router = express.Router();
const PUBLIC = { draft: { $ne: true } };
const isAdmin = req => req.user?.role === "Admin";
const httpsBase = req => siteUrl(req).replace(/^http:\/\/(?!localhost|10\.|192\.)/, "https://");
const asList = v => (Array.isArray(v) ? v : v == null ? [] : [v]).map(String);
const okUrl = u => /^(https:\/\/|\/)/.test(u);

// The shirts a post shows: the ones picked on the form, plus any written in the post as [[shirt-link]]
async function shirtsFor(post) {
  const all = await allProducts();
  const bySlug = new Map(all.map(p => [p.slug, p]));
  const picked = (post.products || []).map(id => all.find(p => String(p._id) === String(id))).filter(Boolean);
  const inline = shirtSlugsIn(post.content).map(s => bySlug.get(s)).filter(Boolean);
  return { all, bySlug, picked, inline, every: [...new Set([...inline, ...picked])] };
}

// ========== ADMIN ROUTES ========== //

router.get("/admin/blog", ensureAdmin, async (req, res) => {
  try {
    const posts = await BlogPost.find().sort({ createdAt: -1 }).lean();
    const enabled = await enabledPlatforms();
    for (const p of posts) p.toShare = statusFor({ social: p.social, name: "", tags: [] }, enabled).filter(s => !s.last).length;
    res.render("admin/blogDashboard", { title: "Blog", posts, saved: req.query.saved || "", page: "blogDashboard" });
  } catch (err) {
    console.error("Error loading blog dashboard:", err);
    res.status(500).send("Server error");
  }
});

// "What to Pack!" -> "what-to-pack"; adds -2, -3... when another post already has it
async function uniqueSlug(title, exceptId) {
  const base = String(title).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "post";
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!(await BlogPost.exists({ slug, _id: { $ne: exceptId } }))) return slug;
  }
}

function postFromForm(b) {
  const cover = String(b.coverImageUrl || "").trim();
  return {
    title: String(b.title || "").trim().slice(0, 140),
    topic: String(b.topic || "").trim().slice(0, 60),
    shortDescription: String(b.description || "").trim().slice(0, 160),
    content: String(b.content || "").trim(),
    coverImageUrl: /^(https:\/\/|\/)/.test(cover) ? cover : "",
    hashtags: String(b.hashtags || "").split(",").map(t => t.trim().replace(/^#/, "")).filter(Boolean),
    products: asList(b.products).filter(id => /^[a-f0-9]{24}$/.test(id)).slice(0, 24),
    draft: b.action === "draft",
  };
}

async function renderPostForm(res, post, error = "") {
  const topics = (await BlogPost.distinct("topic")).filter(Boolean).sort();
  const shirts = (await allProducts()).filter(p => p.images?.length).map(p => ({ id: String(p._id), name: p.name, slug: p.slug, img: p.images[0] }))
    .sort((a, b) => a.name.localeCompare(b.name));
  res.status(error ? 400 : 200).render("admin/postForm", {
    title: post._id ? "Edit post" : "Write a post", post, error, topics, shirts, uploadsEnabled: uploadsEnabled(),
  });
}
const postProblem = p => !p.title ? "Give the post a title." : !p.content ? "The post is empty." : "";

router.get("/admin/blog/new", ensureAdmin, async (req, res) => {
  try { await renderPostForm(res, {}); }
  catch (err) { console.error("Error loading post form:", err); res.status(500).send("Server error"); }
});

router.post("/admin/blog", ensureAdmin, async (req, res) => {
  try {
    const post = postFromForm(req.body);
    const problem = postProblem(post);
    if (problem) return renderPostForm(res, post, problem);
    await BlogPost.create({ ...post, slug: await uniqueSlug(post.title) });
    res.redirect(`/admin/blog?saved=${post.draft ? "draft" : "added"}`);
  } catch (err) {
    console.error("Error creating blog post:", err);
    res.status(500).send("Error creating blog post");
  }
});

router.get("/admin/blog/edit/:id", ensureAdmin, async (req, res) => {
  try {
    const post = await BlogPost.findById(req.params.id).lean();
    if (!post) return res.status(404).send("Post not found");
    await renderPostForm(res, post);
  } catch (err) { console.error("Error loading edit form:", err); res.status(500).send("Server error"); }
});

// The link (slug) stays the same so shared links and Google keep working.
// A draft's first publish gets today's date, so it shows as new on the blog.
router.post("/admin/blog/edit/:id", ensureAdmin, async (req, res) => {
  try {
    const existing = await BlogPost.findById(req.params.id);
    if (!existing) return res.status(404).send("Post not found");
    const post = postFromForm(req.body);
    const problem = postProblem(post);
    if (problem) return renderPostForm(res, { ...post, _id: existing._id, slug: existing.slug }, problem);
    if (existing.draft && !post.draft) existing.createdAt = new Date();
    Object.assign(existing, post, { updatedAt: new Date() });
    if (!existing.slug) existing.slug = await uniqueSlug(post.title, existing._id);
    await existing.save();
    res.redirect(`/admin/blog?saved=${post.draft ? "draft" : "updated"}`);
  } catch (err) {
    console.error("Error updating blog post:", err);
    res.status(500).send("Error updating post");
  }
});

router.post("/admin/blog/delete/:id", ensureAdmin, async (req, res) => {
  try {
    await BlogPost.findByIdAndDelete(req.params.id);
    res.redirect("/admin/blog?saved=removed");
  } catch (err) { console.error("Error deleting post:", err); res.status(500).send("Error deleting post"); }
});

// ---- Share page: one place to post the blog post everywhere ----
function picturesForPost(post, shirts) {
  const out = [];
  const add = (src, label, mockup = false) => { if (src && !out.some(x => x.src === src)) out.push({ src, label, mockup }); };
  if (post.coverImageUrl) add(post.coverImageUrl, "Cover");
  for (const p of shirts) (p.images || []).slice(0, 4).forEach(src => add(src, p.name));
  return out.slice(0, 60);
}

router.get("/admin/blog/:id/social", ensureAdmin, async (req, res) => {
  try {
    const post = await BlogPost.findById(req.params.id).lean();
    if (!post) return res.status(404).send("Post not found");
    const enabled = await enabledPlatforms();
    const url = `${httpsBase(req)}/blog/${post.slug}`;
    const auto = captionsForPost({ ...post, summary: plainText(post.content).slice(0, 240) }, { url });
    const caps = post.social?.captions || {};
    const platforms = statusFor({ social: post.social, name: "", tags: [] }, enabled).map(s => ({
      ...s,
      title: s.key === "pinterest" ? (caps.pinterest_title || auto.pinterest.title) : "",
      text: caps[s.key] || auto[s.key].text,
      edited: Boolean(caps[s.key] || (s.key === "pinterest" && caps.pinterest_title)),
      link: auto[s.key].link || "",
      autoText: auto[s.key].text, autoTitle: auto[s.key].title || "",
    }));
    const { every } = await shirtsFor(post);
    const pictures = picturesForPost(post, every);
    // The cover always comes first (a new cover replaces an old one in the picks)
    let picked = (post.social?.photos || []).filter(u => pictures.some(x => x.src === u));
    if (post.coverImageUrl) picked = [post.coverImageUrl, ...picked.filter(u => u !== post.coverImageUrl)];
    picked = picked.slice(0, 5);
    const stats = await socialStats(90, new Map([[`/blog/${post.slug}`, post.title]]), `/blog/${post.slug}`).catch(() => null);
    res.render("admin/productSocial", {
      title: `Share · ${post.title}`, kind: "post", socialBase: `/admin/blog/${post._id}/social`,
      product: { _id: post._id, name: post.title, slug: "blog-" + post.slug }, post, url, platforms, pictures,
      picked: picked.length ? picked : pictures.slice(0, Math.min(5, pictures.length)).map(p => p.src),
      fit: post.social?.fit || "fill", nameOnPin: post.social?.titleOnPin !== false,
      season: { seasonal: false }, saved: req.query.saved || "", stats,
      videos: [], uploadsEnabled: false, videoMax: 0,
    });
  } catch (e) { console.error("Post share page:", e); res.status(500).send("Couldn't load the Share page."); }
});

router.post("/admin/blog/:id/social", ensureAdmin, async (req, res) => {
  try {
    const post = await BlogPost.findById(req.params.id);
    if (!post) return res.status(404).send("Post not found");
    const b = req.body, social = { ...(post.social || {}) };
    social.photos = asList(b.photos).filter(okUrl).slice(0, 5);
    social.fit = b.fit === "whole" ? "whole" : "fill";
    social.titleOnPin = b.nameOnPin === "1";   // post title on the Pinterest picture (on unless she turns it off)
    const caps = { ...(social.captions || {}) };
    for (const pl of PLATFORMS) {
      if (b[`cap_${pl.key}`] != null) {
        if (b[`cap_${pl.key}_edited`] === "1" && String(b[`cap_${pl.key}`]).trim()) caps[pl.key] = String(b[`cap_${pl.key}`]).slice(0, 5000);
        else delete caps[pl.key];
      }
      if (pl.key === "pinterest" && b.title_pinterest != null) {
        if (b.title_pinterest_edited === "1" && String(b.title_pinterest).trim()) caps.pinterest_title = String(b.title_pinterest).slice(0, 100);
        else delete caps.pinterest_title;
      }
    }
    social.captions = caps;
    post.social = social; post.markModified("social");
    await post.save();
    res.redirect(`/admin/blog/${post._id}/social?saved=1`);
  } catch (e) { console.error("Post share save:", e); res.status(500).send("Couldn't save."); }
});

router.post("/admin/blog/:id/social/posted", ensureAdmin, async (req, res) => {
  const key = String(req.body.platform || "");
  if (!PLATFORM[key]) return res.status(400).send("Unknown platform");
  const link = String(req.body.link || "").trim();
  await BlogPost.updateOne({ _id: req.params.id }, { $push: { "social.log": { platform: key, at: new Date(), link: /^https:\/\//.test(link) ? link.slice(0, 500) : "" } } });
  res.redirect(req.body.back === "list" ? "/admin/social?saved=posted" : `/admin/blog/${req.params.id}/social?saved=posted#${key}`);
});
router.post("/admin/blog/:id/social/undo", ensureAdmin, async (req, res) => {
  const key = String(req.body.platform || "");
  const post = await BlogPost.findById(req.params.id);
  if (post && PLATFORM[key]) {
    const log = post.social?.log || [];
    const lastIdx = log.map((l, i) => [l, i]).filter(([l]) => l.platform === key).sort((a, b) => new Date(b[0].at) - new Date(a[0].at))[0]?.[1];
    if (lastIdx != null) { log.splice(lastIdx, 1); post.markModified("social"); await post.save(); }
  }
  res.redirect(`/admin/blog/${req.params.id}/social#${key}`);
});

// ========== PUBLIC ROUTES ========== //

router.get("/blog", async (req, res) => {
  try {
    const posts = await BlogPost.find(PUBLIC).sort({ createdAt: -1 });
    res.render("blog/blog", { posts, page: "blog" });
  } catch (err) {
    console.error("Error loading blog posts:", err);
    res.status(500).send("Error loading posts");
  }
});

router.get("/blog/:slug", async (req, res) => {
  try {
    const post = await BlogPost.findOne({ slug: req.params.slug }).lean();
    if (!post || (post.draft && !isAdmin(req))) return res.status(404).render("404");
    const { bySlug, picked, inline } = await shirtsFor(post);
    // Shirts written next to each other in the post show as one row of cards
    const blocks = [];
    for (const b of formatPost(post.content)) {
      if (b.shirt) {
        const p = bySlug.get(b.shirt); if (!p) continue;
        const last = blocks[blocks.length - 1];
        if (last?.shirts) last.shirts.push(p); else blocks.push({ shirts: [p] });
      } else blocks.push(b);
    }
    const shown = new Set(inline.map(p => String(p._id)));
    const more = picked.filter(p => !shown.has(String(p._id)));
    const url = `${httpsBase(req)}/blog/${post.slug}`;
    const description = (post.shortDescription || plainText(post.content)).slice(0, 155);
    const image = post.coverImageUrl ? absolute(req, post.coverImageUrl) : (picked[0] || inline[0])?.images?.[0];
    const jsonLd = { "@context": "https://schema.org", "@type": "BlogPosting", headline: post.title, description, url,
      datePublished: new Date(post.createdAt).toISOString(), dateModified: new Date(post.updatedAt || post.createdAt).toISOString(),
      author: { "@type": "Person", name: post.author || "Elisha" }, publisher: { "@type": "Organization", name: "Venture Creations" },
      ...(image ? { image } : {}) };
    const seo = res.locals.seo || (res.locals.seo = {});
    Object.assign(seo, { description, image: image || undefined, type: "article", jsonld: [...(seo.jsonld || []), jsonLd], ...(post.draft ? { noindex: true } : {}) });
    res.render("blog/show", { post, title: post.title, blocks, more, url, image });
  } catch (err) {
    console.error("Error loading post:", err);
    res.status(500).send("Error loading blog post");
  }
});

// ========== API ROUTES (for React) ========== //

router.get("/api/blog", async (req, res) => {
  try {
    const posts = await BlogPost.find(PUBLIC, { social: 0 }).sort({ createdAt: -1 });
    res.json(posts);
  } catch (err) {
    console.error("Error loading blog posts:", err);
    res.status(500).json({ error: "Error loading posts" });
  }
});

router.get("/api/blog/:slug", async (req, res) => {
  try {
    const post = await BlogPost.findOne({ slug: req.params.slug, ...PUBLIC }, { social: 0 });
    if (!post) return res.status(404).json({ error: "Post not found" });
    res.json(post);
  } catch (err) {
    console.error("Error loading post:", err);
    res.status(500).json({ error: "Error loading post" });
  }
});

export default router;
