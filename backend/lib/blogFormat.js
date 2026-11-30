// lib/blogFormat.js - turns a post's plain text into the page. A blank line starts a new paragraph, and:
//   ## Heading   ### Smaller heading   - list item   **bold**   [words](https://link)
//   [[shirt-link]] on its own line puts that shirt's card in the post (the part after /shop/ in its address)
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const inline = s => esc(s)
  .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
  .replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/)[^)\s"]+)\)/g, (m, t, u) => `<a href="${u}"${u.startsWith("/") ? "" : ' rel="noopener"'}>${t}</a>`);

// [{ html }] and [{ shirt: "slug" }] in order
export function formatPost(text) {
  const blocks = [];
  let para = [], list = [];
  const flushPara = () => { if (para.length) blocks.push({ html: `<p>${para.map(inline).join("<br>")}</p>` }); para = []; };
  const flushList = () => { if (list.length) blocks.push({ html: `<ul>${list.map(i => `<li>${inline(i)}</li>`).join("")}</ul>` }); list = []; };
  for (const raw of String(text || "").replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    let m;
    if (!line) { flushPara(); flushList(); continue; }
    if ((m = line.match(/^\[\[\s*([a-z0-9-]+)\s*\]\]$/i))) { flushPara(); flushList(); blocks.push({ shirt: m[1].toLowerCase() }); continue; }
    if ((m = line.match(/^(#{2,3})\s+(.+)$/))) { flushPara(); flushList(); const h = m[1].length === 2 ? "h2" : "h3"; blocks.push({ html: `<${h}>${inline(m[2])}</${h}>` }); continue; }
    if ((m = line.match(/^[-*•]\s+(.+)$/))) { flushPara(); list.push(m[1]); continue; }
    flushList(); para.push(line);
  }
  flushPara(); flushList();
  return blocks;
}

// Plain words for summaries and search ("## " and links taken out)
export const plainText = text => String(text || "").replace(/\[\[[^\]]*\]\]/g, " ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
  .replace(/^#{2,3}\s+/gm, "").replace(/\*\*/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
// Shirt links written in the post as [[slug]]
export const shirtSlugsIn = text => [...String(text || "").matchAll(/^\s*\[\[\s*([a-z0-9-]+)\s*\]\]\s*$/gim)].map(m => m[1].toLowerCase());
