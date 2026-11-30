import mongoose from "mongoose";

// The email list: people who asked for new designs and deals (pop-up, footer, after checkout, or at Stripe checkout).
// Every email to them has a one-click unsubscribe link (token).
const subscriberSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  status: { type: String, enum: ["subscribed", "unsubscribed"], default: "subscribed" },
  source: { type: String, default: "site" },          // popup, footer, thanks, checkout, admin
  token: { type: String, required: true, unique: true },
  code: String,                                       // their one-time welcome code (Stripe promotion code)
  welcomedAt: Date,
  recoveredSessions: { type: [String], default: [] }, // Stripe checkouts we've already sent a "you left something" email for
  unsubscribedAt: Date,
  lastEmailedAt: Date,
}, { timestamps: true });

export default mongoose.model("Subscriber", subscriberSchema);
