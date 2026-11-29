import mongoose from "mongoose";

// A blank = one kind of shirt we sell Printify-printed designs on (e.g. Bella+Canvas 3001 tee from Monster Digital).
// Designs get offered on one or more blanks; the blank decides the colors, sizes and prices.
const blankSchema = new mongoose.Schema({
  name: { type: String, required: true, maxlength: 80 },          // what customers see, e.g. "Classic tee"
  type: { type: String, default: "tee" },                          // tee, sweatshirt, hoodie, kids, baby... (shop filter)
  blueprintId: { type: Number, required: true },                   // Printify catalog item
  blueprintTitle: String, brand: String, model: String, image: String,
  providerId: { type: Number, required: true },                    // Printify print shop
  providerTitle: String,
  allColors: [{ _id: false, title: String, hex: String }],         // everything this shop offers
  colors: [String],                                                // the ones we sell
  allSizes: [String],
  sizes: [String],
  variants: [{ _id: false, id: Number, color: String, size: String, cost: Number }],  // Printify variant ids; cost in cents when known
  prices: { type: Map, of: Number, default: {} },                  // our price per size, in cents
  shipping: { first: Number, additional: Number },                 // Printify US shipping, cents
  productionDays: Number,
  costsAt: Date,                                                   // when costs were last checked
  active: { type: Boolean, default: true },
  sort: { type: Number, default: 0 },
}, { timestamps: true });

export default mongoose.model("Blank", blankSchema);
