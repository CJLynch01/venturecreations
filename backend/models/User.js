import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
  googleId: { type: String },   // empty for people who sign in with an email link
  name: String,
  email: { type: String, required: true, unique: true },
  role: { type: String, enum: ["Admin", "Customer"], default: "Customer" },
  cart: [
    {
      productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
      quantity: { type: Number, default: 1 },
      size: String,
      color: String,
      style: String,   // printed blank id, "vinyl", or empty for shirts sold the old way
      version: String, // text color key, for designs that come in several lettering colors
      // Mission shirt builder details (empty for regular shirts)
      custom: {
        mission: String,
        place: String,
        things: [String]
      }
    }
  ]
});

const User = mongoose.model("User", userSchema);
export default User;