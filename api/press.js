// POST /api/press — saves a press of the "Delete this website" button and emails KaiTech about it.
// Uses the same settings as api/demo.js: SUPABASE_URL and SUPABASE_KEY to save, GMAIL_USER and
// GMAIL_APP_PASSWORD to email. PRESS_NOTIFY_EMAIL is optional (defaults to DEMO_NOTIFY_EMAIL, then GMAIL_USER).
// The table and the "one email every 10 minutes" rule are in supabase/button_presses.sql.
const ANSWERS = ['yes', 'no', 'left'];

// A light limit per visitor address, kept only in this instance's memory: 10 presses per 10 minutes.
const recent = new Map();
function tooMany(ip) {
  const now = Date.now(), list = (recent.get(ip) || []).filter(t => now - t < 600000);
  list.push(now); recent.set(ip, list);
  if (recent.size > 5000) recent.clear();
  return list.length > 10;
}
const device = ua => /iPad|Tablet/i.test(ua) ? 'Tablet' : /iPhone/i.test(ua) ? 'iPhone' : /Android/i.test(ua) ? 'Android' : 'Computer';
function cameFrom(ref, ua) {
  if (/BytedanceWebview|musical_ly|TikTok/i.test(ua)) return 'TikTok';
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/FBAN|FBAV/i.test(ua)) return 'Facebook';
  try { const h = new URL(ref).hostname.replace(/^www\./, ''); return h === 'kaitechfj.com' ? '' : h.slice(0, 80); } catch (e) { return ''; }
}
const text = v => (typeof v === 'string' ? v : '');

module.exports = async function handler(req, res) {
  const done = status => { res.statusCode = status; res.setHeader('Cache-Control', 'no-store'); res.end(); };
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return done(405); }
  const h = req.headers || {};
  if (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin') return done(403);   // only our own page may count a press

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || !ANSWERS.includes(b.answer)) return done(400);
  const ip = text(h['x-forwarded-for'] || h['x-real-ip']).split(',')[0].trim(), ua = text(h['user-agent']);
  if (/bot|crawl|spider/i.test(ua)) return done(204);
  if (ip && tooMany(ip)) return done(429);

  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_KEY;
  if (!url || !key) { console.error('press: SUPABASE_URL or SUPABASE_KEY is not set'); return done(503); }
  const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
  let city = text(h['x-vercel-ip-city']); try { city = decodeURIComponent(city); } catch (e) {}
  const row = { p_answer: b.answer, p_country: text(h['x-vercel-ip-country']), p_city: city, p_device: device(ua), p_came_from: cameFrom(b.from, ua),
    p_test: process.env.VERCEL_ENV !== 'production', p_can_alert: !!(user && pass) };

  let n;
  try {
    const r = await fetch(url.replace(/\/$/, '') + '/rest/v1/rpc/log_button_press', {
      method: 'POST',
      headers: Object.assign({ apikey: key, 'Content-Type': 'application/json' }, key.startsWith('eyJ') ? { Authorization: 'Bearer ' + key } : {}),
      body: JSON.stringify(row), signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { console.error('press: Supabase said', r.status, await r.text()); return done(502); }
    n = await r.json();
  } catch (e) { console.error('press: Supabase unreachable', e); return done(502); }

  if (n) {   // an alert is due
    const did = { yes: 'They pressed YES and deleted your website.', no: 'They pressed No and kept your website.', left: 'They opened it, then left without choosing.' }[b.answer];
    const place = [row.p_city, row.p_country].filter(Boolean).join(', ') || 'somewhere unknown';
    try {
      await require('nodemailer').createTransport({ service: 'gmail', auth: { user, pass: pass.replace(/\s+/g, '') },
        connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000 }).sendMail({
        from: 'KaiTech website <' + user + '>', to: process.env.PRESS_NOTIFY_EMAIL || process.env.DEMO_NOTIFY_EMAIL || user,
        subject: n.new > 1 ? n.new + ' people pressed the button (' + n.total + ' total)' : 'Somebody pressed the button (' + n.total + ' total)',
        text: ['Latest press', did, 'Near ' + place + ', on ' + (row.p_device === 'iPhone' || row.p_device === 'Android' ? row.p_device : 'a ' + row.p_device.toLowerCase()) + (row.p_came_from ? ', from ' + row.p_came_from : '') + '.', '',
          'So far', 'Today: ' + n.today, 'All time: ' + n.total, 'Pressed yes: ' + n.yes, 'Pressed no: ' + n.no, 'Left without choosing: ' + n.left, '',
          'You get one of these at most every 10 minutes. Every press is saved in Supabase, in the button_presses table.'].join('\n'),
      });
    } catch (e) { console.error('press: Gmail could not send', e && e.message); }
  }
  return done(204);
};
