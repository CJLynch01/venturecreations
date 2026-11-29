import mongoose from "mongoose";

// What was in the cart when a Stripe checkout started, in a form Printify can use.
// Stripe only keeps the line names, so the webhook reads this to know the exact Printify product and variant.
const pendingCheckoutSchema = new mongoose.Schema({
  sessionId: { type: String, required: true, unique: true },
  lines: [{
    _id: false,
    productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
    name: String, styleName: String, how: String,      // how: "printed", "vinyl" or "" (sold the old way)
    color: String, size: String, quantity: Number, price: Number, version: String, versionName: String,
    printifyProductId: String, variantId: Number,       // printed lines only
  }],
  social: String,                                      // social platform the buyer came from (Pinterest...), if any
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 14 },   // gone after two weeks
});

export default mongoose.model("PendingCheckout", pendingCheckoutSchema);
