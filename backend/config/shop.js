// Shop settings in one place: collections, shirt colors, group pricing, mission builder options.
// Change these to change the site; no other file needs to know the numbers.

// Collections are matched against each product's category, tags, season and name (case-insensitive).
// "Just for fun" catches everything that doesn't match another collection.
export const COLLECTIONS = [
  // \bchrist\b so "Christmas" doesn't count as faith; Christmas shirts live only in Christmas (see collectionsFor)
  { id: "faith", name: "Mission & faith", match: /mission|\bchrist\b|faith|jesus|easter|church|scripture|temple|disciple/i,
    blurb: "Custom missionary shirts, P-Day shirts and faith tees for missionaries, families and church groups." },
  { id: "christmas", name: "Christmas", match: /christmas|nativity|wise men/i,
    blurb: "Christmas shirts that keep Christ in the season: the Nativity, the Wise Men and the names of Jesus." },
  { id: "mental-health", name: "Mental health", match: /mental|semicolon|press on/i,
    blurb: "Mental health awareness shirts: semicolon designs, PRESS ON and reminders for the hard days." },
  { id: "cats", name: "Cats", match: /\bcats?\b|animal/i,
    blurb: "Cat shirts for cat people, from cozy fall cats to cats dressed as ghosts." },
  { id: "muertos", name: "Día de los Muertos", match: /muertos/i,
    blurb: "Día de los Muertos shirts: colorful sugar skulls, marigolds and dancing skeletons." },
  { id: "halloween-fall", name: "Halloween & fall", match: /halloween|fall|autumn|witch/i,
    blurb: "Halloween and fall shirts: witches, ghosts, pumpkins and botanical skeletons." },
  { id: "wedding", name: "Wedding", match: /wedding|bride|bridal|matron/i,
    blurb: "Bride, bridal party and bachelorette shirts." },
  { id: "fun", name: "Just for fun", match: null,
    blurb: "Funny shirts and gifts, from Bigfoot to calling in sick." },
];

export function collectionsFor(product) {
  const text = [product.category, product.seasonalCategory, product.name, ...(product.tags || [])].join(" ");
  let ids = COLLECTIONS.filter(c => c.match && c.match.test(text)).map(c => c.id);
  // A Christmas shirt is a Christmas shirt, even when it's about Jesus (Names of Jesus, Nativity)
  if (ids.includes("christmas")) ids = ids.filter(id => id !== "faith");
  return ids.length ? ids : ["fun"];
}

// Swatch colors for the shirt color names she uses. Unknown names fall back to a neutral gray.
const COLOR_HEX = {
  "black": "#1d1d20", "white": "#f7f7f5", "navy blue heather": "#3c4664", "navy": "#26304d",
  "heather mauve": "#c3a2a8", "dark heather gray": "#4b4d52", "dark heather grey": "#4b4d52",
  "light heather gray": "#c9cacd", "atlantic green": "#3d6c68", "olive green": "#6b6b3e", "olive": "#6b6b3e",
  "red": "#b3262e", "maroon": "#6b1f2b", "marron": "#6b1f2b", "charity pink": "#f2a7c3", "pink": "#f2a7c3",
  "autumn": "#b5652c", "forest green": "#2f4d36", "heather gray": "#9a9ca1", "sand": "#d9c7a7",
  "gold": "#e0a526", "light blue": "#a9bde0", "kelly green": "#2e9e5b", "purple": "#7b5fb4", "natural": "#ece4d4",
  "heather peach": "#f2b08e", "orange": "#ec7a2c",
};
export const colorHex = name => COLOR_HEX[String(name || "").trim().toLowerCase()] || "#9a9ca1";
export const isDarkColor = name => {
  const h = colorHex(name).slice(1);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 < 140;
};

// Bulk pricing: applies to the whole cart by total shirt count. (Suggested tiers; Elisha sets the real ones.)
export const BULK_TIERS = [
  { min: 48, off: 0.20 },
  { min: 24, off: 0.15 },
  { min: 12, off: 0.10 },
];
export function bulkDiscount(totalShirts) {
  const tier = BULK_TIERS.find(t => totalShirts >= t.min);
  return tier ? tier.off : 0;
}
export const nextTier = totalShirts => [...BULK_TIERS].reverse().find(t => t.min > totalShirts) || null;

// Her Etsy shop: linked from the home page and the footer
export const ETSY_URL = "https://www.etsy.com/shop/VentureCreationShop";
// Outside the U.S., orders go through Etsy (it ships worldwide and handles VAT): the shirt's own listing
// (set on its Edit page, or matched below by its shop link), else the Etsy shop's front page.
export const ETSY_LISTINGS = {
  "this-is-my-p-day-shirt": 1806031616, "this-is-my-happy-place-lds-temple": 1579095450, "let-god-prevail": 1599707077,
  "im-a-disciple-of-jesus-christ": 1612884163, "stand-as-a-witness": 1572697760, "adulting-aint-easy": 1343907848,
  "dad-joke-loading": 1534746162, "weightlifting-skulls": 1534620772, "semi-colon-butterflies": 1535357890,
  "i-called-in-sick-for-this": 1565034054, "skeleton-heart-hands": 1340538273, "even-witches-like-shoes": 4574806277,
  "happy-halloween-wreath": 4574784672, "dadcula": 4569836909, "autumn-farm-pumpkin-patch": 4569759171,
  "halloween-black-cat-pumpkins": 4569335313, "cats-dressed-as-ghosts": 4563400029, "the-witches-garden": 4560936175,
  "moonlit-witch": 4563418211, "dia-de-los-muertos-sugar-skull": 4563390605, "mandala-sugar-skull": 4569332972,
  "marigold-sugar-skull": 4569325729,
};
export const hasEtsy = p => Boolean(p?.etsyUrl || ETSY_LISTINGS[p?.slug]);
export const etsyFor = p => p?.etsyUrl || (ETSY_LISTINGS[p?.slug] ? `https://www.etsy.com/listing/${ETSY_LISTINGS[p.slug]}` : ETSY_URL);
export const INSTAGRAM_URL = "https://www.instagram.com/venturecreations.shop/";
export const FACEBOOK_URL = "https://www.facebook.com/profile.php?id=61573874249602";

export const FREE_SHIPPING_OVER = 100;   // dollars
export const SHIPPING_FLAT = 4.99;       // the first shirt
export const SHIPPING_EACH_EXTRA = 2.00; // each additional shirt (Printify charges about $2.09 per extra shirt)
export const SHIPPING_DAYS = [5, 10];    // made to order + delivery, in business days (shown at checkout)
// Shipping for an order: free at $100+ (after any group discount), else $4.99 + $2 for each extra shirt.
// The cart shows it and checkout charges exactly this.
export const shippingFor = (shirts, afterDiscount) =>
  shirts <= 0 || afterDiscount >= FREE_SHIPPING_OVER ? 0 : Math.round((SHIPPING_FLAT + SHIPPING_EACH_EXTRA * (shirts - 1)) * 100) / 100;
export const TAX_ESTIMATE = 0.0725;      // shown as an estimate only; Stripe calculates the real tax

// Custom mission shirt: the state or country in the middle, four things the customer types in
// (two on each side) and the mission name in script. Elisha draws the art.
// Custom mission shirts, ordered on /mission. Each style is the product whose name matches.
//   original: state or country in the middle, four things around it, mission name underneath
//   flag:     the country's flag with the mission name
//   temple:   a hand-drawn temple; the customer names the temple and the style
// Each style says what its two text boxes ask for and how the order labels the second one.
export const MISSION_STYLES = [
  { id: "original", name: "The Original", match: /custom missionary shirt/i, things: true, mission: true,
    blurb: "Your state or country in the middle with a heart on the mission, two things on each side, and the mission name underneath.",
    nameLabel: "Mission name", namePh: "Mesa, Arizona Mission", placeLabel: "State or country (goes in the middle)", placePh: "Arizona", placeTag: "center",
    needName: "Type the mission name first.", needPlace: "Type the state or country." },
  { id: "flag", name: "Missionary Flag", match: /missionary flag/i, things: false, mission: true,
    blurb: "The flag of the country where they serve, with the mission name.",
    nameLabel: "Mission name", namePh: "England London Mission", placeLabel: "Country (for the flag)", placePh: "England", placeTag: "flag",
    needName: "Type the mission name first.", needPlace: "Type the country for the flag." },
  { id: "temple", name: "Custom LDS Temple", match: /custom lds temple/i, things: false, mission: false,
    blurb: "Any temple, drawn by hand on a black tee. Pick the temple and whether you'd like it solid or in outline.",
    nameLabel: "Temple", namePh: "Salt Lake Temple", placeLabel: "Style", placePh: "Solid or outline", placeTag: "style",
    needName: "Type the temple you'd like.", needPlace: "Type solid or outline." },
];
export const missionStyleOf = p => MISSION_STYLES.find(s => s.match.test(p?.name || "")) || null;
export const MISSION_MATCH = MISSION_STYLES[0].match;   // The Original
// Products tagged "personalize" get a text box on their page (e.g. the Missionary Flag shirt: country and mission name)
export const isPersonalized = p => (p.tags || []).some(t => /personali[sz]e/i.test(t));
// Size chart shown on product pages (inches). Sample numbers for a Bella+Canvas 3001; swap in her blank's chart.
export const SIZE_CHART = {
  sizes: ["S", "M", "L", "XL", "2XL"],
  rows: [["Body width", 18, 20, 22, 24, 26], ["Body length", 28, 29, 30, 31, 32]],
  note: "Unisex fit, true to size. Size up for a looser look.",
};

// How much holiday animation: 0.5 = a little, 1 = medium, 1.8 = a lot
export const SEASON_INTENSITY = 1;
