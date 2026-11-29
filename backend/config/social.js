// config/social.js - the social platforms on each shirt's Social page: picture size, how many pictures a post
// can have, how often to post the shirt again, and the page to post from. Change the numbers here.
export const PLATFORMS = [
  { key: "pinterest", name: "Pinterest", w: 1000, h: 1500, max: 5, every: 30, link: true, chars: 500, titleChars: 100,
    note: "Tall pictures do best. One picture links straight to the shirt; 2 to 5 make a carousel.",
    open: "https://www.pinterest.com/pin-builder/" },
  { key: "instagram", name: "Instagram", w: 1080, h: 1350, max: 20, every: 45, link: false, chars: 2200,
    note: "Up to 20 pictures in one post. Links don't work in captions, so it says \"link in bio\".",
    open: "https://www.instagram.com/" },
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
