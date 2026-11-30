import express from 'express';
import stripe from '../config/stripe.js';
import { getCart } from '../lib/cart.js';
import { missionStyleOf, shippingFor, SHIPPING_DAYS } from '../config/shop.js';
import { recordCheckout } from '../lib/printifyOrders.js';
import { socialOf } from '../lib/analytics.js';

const router = express.Router();

// What she needs to print, written into the Stripe line item so it shows on the order
function lineName(l) {
  const bits = [l.styleName, l.versionName && `${l.versionName} ink`, l.size, l.color].filter(Boolean);
  if (l.custom) {
    bits.push(`"${l.custom.mission}"`);
    if (l.custom.place) bits.push(`${missionStyleOf(l.product)?.placeTag || 'center'}: ${l.custom.place}`);
    if (l.custom.things.length) bits.push(`things: ${l.custom.things.join(', ')}`);
  }
  return `${l.product.name}${bits.length ? ' — ' + bits.join(' · ') : ''}`.slice(0, 250);
}

// The cart is read on the server, so prices, sizes and custom text can't be changed by the browser
router.post('/create-checkout-session', async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Checkout is turned off on the test site.' });
  try {
    const cart = await getCart(req);
    if (!cart.lines.length) return res.status(400).json({ error: 'Your cart is empty.' });

    const base = process.env.CLIENT_URL || `${req.protocol}://${req.get('host')}`;
    // Stripe needs a full https address for the photo; photos stored in the site itself start with "/"
    const photo = src => !src ? null : src.startsWith('/') ? (base.startsWith('https://') ? base + src : null) : src;
    const lineItems = cart.lines.map(l => ({
      price_data: {
        currency: 'usd',
        product_data: { name: lineName(l), ...(photo(l.image || l.product.images?.[0]) ? { images: [photo(l.image || l.product.images[0])] } : {}) },
        // Group discount is taken off each shirt so Stripe's total matches the cart
        unit_amount: Math.round(l.each * (1 - cart.off) * 100),
      },
      quantity: l.quantity,
    }));
    const subtotalCents = lineItems.reduce((sum, li) => sum + li.price_data.unit_amount * li.quantity, 0);

    // Shipping is worked out for this order (same as the cart): free at $100+, else $4.99 + $2 per extra shirt
    const shirts = cart.lines.reduce((a, l) => a + l.quantity, 0);
    const shipCents = Math.round(shippingFor(shirts, subtotalCents / 100) * 100);
    const shippingOptions = [{ shipping_rate_data: {
      type: 'fixed_amount',
      fixed_amount: { amount: shipCents, currency: 'usd' },
      display_name: shipCents === 0 ? 'Free shipping (orders $100+)' : shirts > 1 ? `Standard shipping (${shirts} shirts)` : 'Standard shipping',
      delivery_estimate: { minimum: { unit: 'business_day', value: SHIPPING_DAYS[0] }, maximum: { unit: 'business_day', value: SHIPPING_DAYS[1] } },
      tax_behavior: 'exclusive',
    } }];

    const params = {
      mode: 'payment',
      line_items: lineItems,
      shipping_address_collection: { allowed_countries: ['US'] },
      ...(shippingOptions.length ? { shipping_options: shippingOptions } : {}),
      automatic_tax: { enabled: true },
      ...(req.user?.email ? { customer_email: req.user.email } : {}),
      // Who placed it, so the paid order lands in the right account (not matched by the email typed at Stripe)
      ...(req.user?._id ? { client_reference_id: String(req.user._id) } : {}),
      success_url: `${base}/success`,
      // Welcome codes (10% off) are typed in at checkout
      allow_promotion_codes: true,
      cancel_url: `${base}/cart`,
    };
    // Stripe's own "email me news and offers" box, and a link back if they don't finish (the "you left something"
    // email goes only to people who ticked it). If Stripe ever refuses these, checkout still works without them.
    let session;
    try {
      session = await stripe.checkout.sessions.create({ ...params, consent_collection: { promotions: 'auto' },
        after_expiration: { recovery: { enabled: true, allow_promotion_codes: true } } });
    } catch (e) {
      console.error('Checkout without the email box:', e.message);
      session = await stripe.checkout.sessions.create(params);
    }

    // Remember exactly what's in this checkout (Printify product and variant for printed shirts)
    await recordCheckout(session.id, cart, socialOf(req)).catch(err => console.error('Could not record checkout lines:', err.message));
    res.json({ url: session.url });
  } catch (err) {
    console.error('Error creating checkout session:', err);
    res.status(500).json({ error: 'Checkout could not start. Please try again.' });
  }
});

export default router;
