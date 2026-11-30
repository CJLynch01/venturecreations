import mongoose from 'mongoose';

const productSchema = new mongoose.Schema({
  name: String,
  price: Number,
  sizes: [String],
  colors: [String],
  category: String,
  stock: Number,
  images: [String],
  colorPhotos: { type: Map, of: String, default: {} },   // shirt color -> one of the photos above, shown when a customer picks that color
  description: { type: String, maxlength: 5000 },   // shown on the product page and to search engines
  etsyUrl: { type: String, maxlength: 500 },         // this shirt's Etsy listing, for shoppers outside the U.S.

  seasonalCategory: {
    type: String,
    required: false,
    enum: ['None', 'Christmas', 'Easter', 'Fall', 'Summer', 'Back to School'],
    default: 'None'
  },
  tags: {
    type: [String],
    default: []
  },

  // ---- Printed by Printify ----
  printFile: String,                                  // the design file sent to the printer (PNG, ideally transparent)
  printifyImage: { id: String, src: String },          // that file once uploaded to Printify
  placement: { x: { type: Number, default: 0.5 }, y: { type: Number, default: 0.4 }, scale: { type: Number, default: 0.8 } },  // Printify's front print area: center x/y 0-1, scale = share of its width
  // Text colors: the same design in different lettering colors (P-Day in yellow, pink...), each its own print file.
  // Empty = one design (printFile / printifyImage above). Placement is shared.
  versions: [{
    _id: false,
    key: String,                                       // short id, e.g. "yellow"
    name: String,                                      // what customers see: "Yellow"
    hex: String,                                       // swatch
    printFile: String,
    printifyImage: { id: String, src: String },
    shirtColors: { type: [String], default: [] },     // shirt colors this ink goes on (empty = all of the style's colors)
  }],
  styles: [{
    _id: false,
    blank: { type: mongoose.Schema.Types.ObjectId, ref: 'Blank' },
    // with text colors: each version's own Printify products and mockups
    versions: [{ _id: false, key: String, products: [{ _id: false, id: String, variantIds: [Number] }], mockups: { type: Map, of: String, default: {} }, syncedAt: Date, error: String }],
    products: [{ _id: false, id: String, variantIds: [Number] }],   // Printify allows 100 variants per product, so big blanks use several
    mockups: { type: Map, of: String, default: {} },               // color -> Printify mockup picture
    prices: { type: Map, of: Number, default: {} },                // this design's own price per size (cents); empty = the blank's price
    colors: { type: [String], default: [] },                       // this design's colors on this blank; empty = all of the blank's colors
    sizes: { type: [String], default: [] },                        // this design's sizes on this blank; empty = all of the blank's sizes
    // What the shop offers, set on the Edit page, out of what's built in Printify (empty = everything built).
    // Separate from the two above, which decide what gets built in Printify on Styles & printing.
    shopColors: { type: [String], default: [] },
    shopSizes: { type: [String], default: [] },
    syncedAt: Date,
    error: String,
  }],

  // ---- Social page: the pictures picked for posts (in order), her own caption edits, and what was posted when ----
  social: {
    photos: { type: [String], default: [] },
    captions: { type: Map, of: String, default: {} },        // "instagram", "pinterest_title"...; empty = the written-for-her one
    fit: { type: String, default: "fill" },                   // "fill" crops to the platform's shape, "whole" shows the whole photo
    nameOnPin: { type: Boolean, default: true },              // the shirt's name across the bottom of the first Pinterest picture
    log: [{ platform: String, at: { type: Date, default: Date.now }, link: String, _id: false }],
    videos: [{ url: String, name: String, size: Number, at: { type: Date, default: Date.now }, _id: false }],   // short videos to post (Reels, TikTok, video pins)
  },

  // ---- Vinyl (made by Elisha); off unless she turns it on ----
  vinyl: {
    on: { type: Boolean, default: false },
    colors: { type: [String], default: [] },          // shirt colors offered, from her Vinyl shirts list
    color: { type: String, default: '' },             // the vinyl itself, e.g. "White" or "Gold glitter"
  }

}, {timestamps: true });

export default mongoose.model('Product', productSchema);