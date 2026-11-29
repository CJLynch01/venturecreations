import mongoose from 'mongoose';

const productSchema = new mongoose.Schema({
  name: String,
  price: Number,
  sizes: [String],
  colors: [String],
  category: String,
  stock: Number,
  images: [String],
  description: { type: String, maxlength: 5000 },   // shown on the product page and to search engines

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
  styles: [{
    _id: false,
    blank: { type: mongoose.Schema.Types.ObjectId, ref: 'Blank' },
    products: [{ _id: false, id: String, variantIds: [Number] }],   // Printify allows 100 variants per product, so big blanks use several
    mockups: { type: Map, of: String, default: {} },               // color -> Printify mockup picture
    prices: { type: Map, of: Number, default: {} },                // this design's own price per size (cents); empty = the blank's price
    colors: { type: [String], default: [] },                       // this design's colors on this blank; empty = all of the blank's colors
    syncedAt: Date,
    error: String,
  }],

  // ---- Vinyl (made by Elisha); off unless she turns it on ----
  vinyl: {
    on: { type: Boolean, default: false },
    colors: { type: [String], default: [] },          // shirt colors offered, from her Vinyl shirts list
    color: { type: String, default: '' },             // the vinyl itself, e.g. "White" or "Gold glitter"
  }

}, {timestamps: true });

export default mongoose.model('Product', productSchema);