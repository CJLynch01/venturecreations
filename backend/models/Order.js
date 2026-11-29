import mongoose from "mongoose";

const orderSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  stripeSessionId: { type: String, required: true, unique: true },
  items: [
    {
      name: String,
      quantity: Number,
      price: Number,
      size: String,
      color: String,
    }
  ],
  total: Number,
  number: Number,           // VC-1001, VC-1002... shown on the receipt and invoice
  email: String,            // where the receipt and shipping emails go (from Stripe checkout)
  subtotal: Number,         // shirts before discount, shipping and tax
  discount: Number,
  shipping: Number,
  tax: Number,
  receiptSentAt: Date,
  socialSource: String,     // social platform the buyer came from in the 30 days before buying (Pinterest, Instagram...)
  source: { type: String, default: "site" },   // "site" (Stripe checkout) or "manual" (New invoice page)
  paid: { type: Boolean, default: true },      // manual invoices can start unpaid
  paymentMethod: String,                       // Stripe, Cash, Venmo, Etsy...
  notes: String,
  shippingAddress: {
    name: String,
    line1: String,
    line2: String,
    city: String,
    state: String,
    postal_code: String,
    country: String,
  },
  status: { type: String, default: "paid" },   // paid -> printed -> shipped
  printedAt: Date,
  shippedAt: Date,
  carrier: String,          // usps, ups or fedex (lib/tracking.js)
  trackingNumber: String,
  // Printed shirts: a draft in Printify waits for Elisha's OK before anything is printed or charged
  printify: {
    state: String,            // waiting (draft ready) -> sent -> shipped; or canceled / error
    orderId: String,          // Printify's order id
    lines: [{ _id: false, productId: mongoose.Schema.Types.ObjectId, name: String, styleName: String, version: String, versionName: String, color: String, size: String,
      quantity: Number, printifyProductId: String, variantId: Number }],
    cost: Number,             // what Printify charges for the shirts, cents
    shippingCost: Number,     // what Printify charges to ship, cents
    error: String,
    draftedAt: Date, sentAt: Date, canceledAt: Date, checkedAt: Date,
  },
  hasVinyl: Boolean,          // part of the order is made by hand
  createdAt: { type: Date, default: Date.now },
});

const Order = mongoose.model("Order", orderSchema);
export default Order;
