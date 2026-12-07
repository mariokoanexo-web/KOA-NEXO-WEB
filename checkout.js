// KOA NEXO · Media Day TRC: crea el pago en Stripe con el importe calculado aquí (no se fía del navegador).
// Necesita la variable de entorno STRIPE_SECRET_KEY en Netlify (sk_… o rk_… con permiso de escritura en Checkout Sessions).

const PACKS = {
  completo:   { name: 'Pack individual completo (seria, de risa y con balón)', cents: 1500 },
  individual: { name: 'Foto individual (seria)', cents: 600 }
};
// Pack a tu elección: precio por foto según cuántas lleve
const perPhoto = (n) => (n >= 7 ? 450 : n >= 3 ? 500 : 600);
// Códigos de descuento (iguales que en la web). 'pack' = céntimos menos por cada pack.
const CODES = { FAMILIATRC: { type: 'pack', value: 300 } };
const MAX_QTY = 20;

const json = (status, body) => ({ statusCode: status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Método no permitido' });
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return json(500, { error: 'Falta configurar la clave de Stripe en Netlify.' });

  let b;
  try { b = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Datos no válidos' }); }

  // 1. Líneas de la cesta con precios del servidor
  const lines = [];
  let units = 0;
  for (const [k, raw] of Object.entries(b.items || {})) {
    const q = Math.max(0, Math.min(MAX_QTY, parseInt(raw, 10) || 0));
    if (!q) continue;
    if (PACKS[k]) {
      lines.push({ name: PACKS[k].name, cents: PACKS[k].cents, q });
    } else {
      const m = /^mix:(\d{1,2})-(\d{1,2})-(\d{1,2})$/.exec(k);
      if (!m) continue;
      const s = +m[1], r = +m[2], bl = +m[3], n = s + r + bl;
      if (n < 2 || s > 10 || r > 10 || bl > 10) continue;
      const parts = [s && s + ' seria', r && r + ' de risa', bl && bl + ' con balón'].filter(Boolean).join(', ');
      lines.push({ name: 'Pack a tu elección: ' + n + ' fotos (' + parts + ')', cents: n * perPhoto(n), q });
    }
    units += q;
  }
  if (!lines.length) return json(400, { error: 'La cesta está vacía.' });

  // 2. Descuento
  const code = clip(b.code, 30).toUpperCase();
  const c = CODES[code];
  const subtotal = lines.reduce((t, l) => t + l.cents * l.q, 0);
  let items = lines;
  if (c && c.type === 'pack') {
    items = lines.map((l) => ({ ...l, cents: Math.max(0, l.cents - c.value) }));
  } else if (c) {
    const disc = Math.min(subtotal, c.type === 'pedido' ? c.value : Math.round(subtotal * c.value / 100));
    items = [{ name: 'Reserva Media Day TRC (' + lines.map((l) => l.name + ' ×' + l.q).join(' · ') + ')', cents: subtotal - disc, q: 1 }];
  }
  items = items.filter((l) => l.cents > 0);
  if (!items.length) return json(400, { error: 'El total no puede ser 0 €.' });

  // 3. Sesión de pago de Stripe
  const ref = clip(b.ref, 40) || 'MD-' + Date.now();
  const host = event.headers['x-forwarded-host'] || event.headers.host || 'www.koanexo.com';
  const base = 'https://' + host + '/';
  const p = new URLSearchParams();
  p.append('mode', 'payment');
  p.append('locale', 'es');
  p.append('success_url', base + '?md=ok&ref=' + encodeURIComponent(ref) + '#mediaday-trc/packs');
  p.append('cancel_url', base + '?md=cancel#mediaday-trc/packs');
  p.append('client_reference_id', ref);
  const email = clip(b.email, 120);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) p.append('customer_email', email);
  items.forEach((l, i) => {
    p.append(`line_items[${i}][quantity]`, String(l.q));
    p.append(`line_items[${i}][price_data][currency]`, 'eur');
    p.append(`line_items[${i}][price_data][unit_amount]`, String(l.cents));
    p.append(`line_items[${i}][price_data][product_data][name]`, clip(l.name, 240));
  });
  const meta = {
    reserva: ref,
    jugador: clip(b.nombre, 120),
    categoria: clip(b.cat, 60),
    pedido: clip(lines.map((l) => l.name + ' ×' + l.q).join(' · '), 480),
    codigo: code
  };
  for (const [mk, mv] of Object.entries(meta)) {
    p.append(`metadata[${mk}]`, mv);
    p.append(`payment_intent_data[metadata][${mk}]`, mv);
  }
  p.append('payment_intent_data[description]', clip('Media Day TRC · ' + ref + ' · ' + meta.jugador, 300));

  try {
    const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: p.toString()
    });
    const d = await r.json();
    if (!r.ok || !d.url) return json(502, { error: (d.error && d.error.message) || 'Stripe no ha podido crear el pago.' });
    return json(200, { url: d.url });
  } catch (e) {
    return json(502, { error: 'No se ha podido conectar con Stripe.' });
  }
};
