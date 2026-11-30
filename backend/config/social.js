// config/social.js - the social platforms on each shirt's Social page: picture size, how many pictures a post
// can have, how often to post the shirt again, and the page to post from. Change the numbers here.
export const PLATFORMS = [
  { key: "pinterest", name: "Pinterest", w: 1000, h: 1500, max: 5, every: 30, link: true, chars: 500, titleChars: 100,
    note: "Tall pictures do best. One picture per pin, with the link. Post the other pictures as their own pins on later days (Pinterest only allows swipe-through carousels in paid ads).",
    open: "https://www.pinterest.com/pin-builder/" },
  { key: "instagram", name: "Instagram", w: 1080, h: 1350, max: 20, every: 45, link: false, chars: 2200,
    note: "Post from @venturecreations.shop. Up to 20 pictures in one post. Links don't work in captions, so it says \"link in bio\".",
    open: "https://www.instagram.com/venturecreations.shop/" },
  { key: "facebook", name: "Facebook", w: 1080, h: 1350, max: 10, every: 45, link: true, chars: 2000,
    note: "Pictures plus the link to the shirt.",
    open: "https://www.facebook.com/" },
  { key: "tiktok", name: "TikTok", w: 1080, h: 1920, max: 35, every: 45, link: false, chars: 2200,
    note: "Photo post (swipe through). Full-screen tall pictures.",
    open: "https://www.tiktok.com/tiktokstudio/upload" },
  { key: "threads", name: "Threads", w: 1080, h: 1350, max: 10, every: 30, link: true, chars: 500,
    note: "Short post with pictures and the link.",
    open: "https://www.threads.net/" },
  { key: "x", name: "X (Twitter)", w: 1080, h: 1350, max: 4, every: 21, link: true, chars: 280,
    note: "Up to 4 pictures. 280 characters, link included.",
    open: "https://x.com/compose/post" },
];
export const PLATFORM = Object.fromEntries(PLATFORMS.map(p => [p.key, p]));

// Seasonal shirts (Halloween, Christmas...) only come up to post during their season, starting this many days early
export const SEASON_LEAD_DAYS = 21;

// Meta (Facebook + Instagram) places for the admin dashboard, opened in the Venture Creations business portfolio
export const META_BUSINESS_ID = "2887724684958591";
export const META_LINKS = [
  { name: "Instagram", url: "https://www.instagram.com/venturecreations.shop/", note: "@venturecreations.shop" },
  { name: "Facebook Page", url: "https://www.facebook.com/profile.php?id=61573874249602", note: "Venture Creations" },
  { name: "Post & messages", url: `https://business.facebook.com/latest/home?business_id=${META_BUSINESS_ID}`, note: "Business Suite: posts, inbox, comments" },
  { name: "Shop", url: `https://business.facebook.com/commerce?business_id=${META_BUSINESS_ID}`, note: "Commerce Manager: shop status, orders view" },
  { name: "Catalog & feed", url: `https://business.facebook.com/commerce?business_id=${META_BUSINESS_ID}`, note: "Catalog → Data sources → Update now" },
  { name: "Insights", url: `https://business.facebook.com/latest/insights?business_id=${META_BUSINESS_ID}`, note: "reach, views, followers" },
  { name: "People", url: `https://business.facebook.com/latest/settings/business_users?business_id=${META_BUSINESS_ID}`, note: "who has access" },
  { name: "Account health", url: `https://business.facebook.com/business-support-home/${META_BUSINESS_ID}/`, note: "restrictions and reviews" },
];
