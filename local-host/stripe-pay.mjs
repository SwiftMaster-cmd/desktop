// Variable one-time charges. The secret stays in desktop-local/.env (STRIPE_SECRET_KEY).
// A Checkout session is the only call: the member pays this week's amount, then we
// re-read the session from Stripe before anyone is marked paid.
export function createStripe({ secret = "", fetchImpl = fetch } = {}) {
  const key = String(secret || "").trim();
  const call = async (path, { method = "GET", body } = {}) => {
    const r = await fetchImpl(`https://api.stripe.com${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const status = r.status === 401 || r.status === 403 ? 503 : 502;
      throw Object.assign(new Error(String(j?.error?.message || "Stripe refused that.").slice(0, 180)), { status });
    }
    return j;
  };
  return {
    configured: () => key.startsWith("rk_") || key.startsWith("sk_"),
    async checkout({ cents, week, key: person, name, successUrl, cancelUrl }) {
      if (!this.configured()) throw Object.assign(new Error("Card payments aren't set up yet."), { status: 503 });
      if (!Number.isInteger(cents) || cents < 50 || cents > 100_000_00) throw Object.assign(new Error("The amount has to be at least $0.50."), { status: 400 });
      const body = new URLSearchParams();
      body.set("mode", "payment");
      body.set("success_url", successUrl);
      body.set("cancel_url", cancelUrl);
      body.set("client_reference_id", String(person).slice(0, 200));
      body.set("metadata[key]", String(person).slice(0, 200));
      body.set("metadata[week]", String(week).slice(0, 20));
      body.set("metadata[cents]", String(cents));
      body.set("line_items[0][quantity]", "1");
      body.set("line_items[0][price_data][currency]", "usd");
      body.set("line_items[0][price_data][unit_amount]", String(cents));
      body.set("line_items[0][price_data][product_data][name]", `Week of ${week}`.slice(0, 120));
      if (name) body.set("line_items[0][price_data][product_data][description]", String(name).slice(0, 120));
      const j = await call("/v1/checkout/sessions", { method: "POST", body });
      if (!j.url || !/^cs_/.test(j.id ?? "")) throw Object.assign(new Error("Stripe didn't start the payment."), { status: 502 });
      return { id: j.id, url: j.url };
    },
    async paidSession(id) {
      if (!/^cs_[A-Za-z0-9_]+$/.test(id)) throw Object.assign(new Error("That payment session isn't valid."), { status: 400 });
      const j = await call(`/v1/checkout/sessions/${id}`);
      if (j.payment_status !== "paid") throw Object.assign(new Error("Payment isn't complete."), { status: 402 });
      return { id: j.id, key: String(j.metadata?.key ?? ""), week: String(j.metadata?.week ?? ""), cents: Number(j.amount_total) };
    },
  };
}
