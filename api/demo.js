// POST /api/demo — saves a demo request and tells KaiTech about it.
// Runs as a Vercel function. Needs SUPABASE_URL and SUPABASE_KEY (the project's publishable key:
// supabase/demo_requests.sql lets that key add requests and nothing else).
// Optional: TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY turn on Cloudflare Turnstile's spam check.
// Optional, for a notification email per request, either
//   GMAIL_USER and GMAIL_APP_PASSWORD (sends through that Gmail account), or
//   RESEND_API_KEY, DEMO_FROM_EMAIL and DEMO_NOTIFY_EMAIL (sends through Resend).
// Keep this list the same as the check on demo_requests.product in supabase/demo_requests.sql.
const PRODUCTS = ['Drivo', 'A website', 'A display screen', 'An automation', 'Custom software', 'Another KaiTech app', 'KaiWorkforce', 'BillZilla', 'KaiInspect', 'Not sure yet'];
// How each choice reads in the reply to the visitor: 'Thank you for asking about ...'
const ABOUT = { 'A website': 'a website', 'A display screen': 'a display screen', 'An automation': 'an automation', 'Custom software': 'custom software', 'Another KaiTech app': 'our other apps', 'Not sure yet': 'KaiTech' };
const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// A light limit per visitor address, kept in this function instance's memory: 4 requests per 10 minutes.
const recent = new Map();
function tooMany(ip) {
  const now = Date.now(), list = (recent.get(ip) || []).filter(t => now - t < 600000);
  list.push(now); recent.set(ip, list);
  if (recent.size > 5000) recent.clear();
  return list.length > 4;
}
async function passesTurnstile(token, ip) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret || !process.env.TURNSTILE_SITE_KEY) return true;   // not switched on
  if (!token) return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, remoteip: ip || '' }),
      signal: AbortSignal.timeout(5000),
    });
    return !!(await r.json()).success;
  } catch (e) { console.error('demo: Turnstile unreachable', e); return true; }   // do not lose a real request if Cloudflare is down
}

module.exports = async function handler(req, res) {
  const send = (status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
  // GET tells the page whether to show the spam check. The site key is public by design.
  if (req.method === 'GET') return send(200, { turnstile: (process.env.TURNSTILE_SECRET_KEY && process.env.TURNSTILE_SITE_KEY) || null });
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return send(405, { error: 'Send this as a POST request.' }); }
  const ip = String(req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip']) || '').split(',')[0].trim();

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object') return send(400, { error: 'The request was empty. Please fill in the form and try again.' });

  // A hidden field people never see. Anything that fills it is a bot: say thanks, save nothing.
  if (clean(b.website, 200)) return send(200, { ok: true });

  const row = {
    name: clean(b.name, 120), business: clean(b.business, 160), email: clean(b.email, 200).toLowerCase(),
    phone: clean(b.phone, 40), product: clean(b.product, 40), message: clean(b.message, 2000),
  };
  if (!row.name) return send(400, { error: 'Please enter your name.', field: 'name' });
  if (!row.business) return send(400, { error: 'Please enter your business name.', field: 'business' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) return send(400, { error: 'Please enter a valid email address.', field: 'email' });
  if (!PRODUCTS.includes(row.product)) row.product = 'Not sure yet';
  if (ip && tooMany(ip)) return send(429, { error: 'You have sent several requests in a short time. Please wait a few minutes, or email bula@kaitechfj.com.' });
  if (!(await passesTurnstile(clean(b['cf-turnstile-response'], 4096), ip))) return send(400, { error: 'Please complete the check above the button, then send again.' });

  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_KEY;
  if (!url || !key) { console.error('demo: SUPABASE_URL or SUPABASE_KEY is not set'); return send(503, { error: 'The form is not switched on yet.' }); }

  try {
    const r = await fetch(url.replace(/\/$/, '') + '/rest/v1/demo_requests', {
      method: 'POST',
      headers: Object.assign({ apikey: key, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, key.startsWith('eyJ') ? { Authorization: 'Bearer ' + key } : {}),
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { console.error('demo: Supabase said', r.status, await r.text()); return send(502, { error: 'We could not save your request.' }); }
  } catch (e) { console.error('demo: Supabase unreachable', e); return send(502, { error: 'We could not save your request.' }); }

  // The request is saved. The email is a courtesy to KaiTech, so a failure here does not fail the request.
  const mail = {
    subject: 'Website enquiry: ' + row.product + ' (' + row.business + ')',
    text: ['Name: ' + row.name, 'Business: ' + row.business, 'Email: ' + row.email, 'Phone: ' + (row.phone || 'not given'),
      'About: ' + row.product, '', row.message || '(no message)', '', 'Reply to this email to answer ' + row.name + ' directly.'].join('\n'),
  };
  const PUBLIC_EMAIL = process.env.PUBLIC_EMAIL || 'bula@kaitechfj.com';
  const gmailUser = process.env.GMAIL_USER, gmailPass = process.env.GMAIL_APP_PASSWORD;
  const resend = process.env.RESEND_API_KEY, from = process.env.DEMO_FROM_EMAIL;
  // The visitor waits while these send, and a phone gives up on a request after about 60 seconds,
  // so the emails get 9 seconds in all. The request is already saved, so a slow email never loses it.
  const t0 = Date.now();
  let emails = null;
  if (gmailUser && gmailPass) {
    // Through the Gmail account itself: sent from that address to DEMO_NOTIFY_EMAIL, or to itself.
    emails = (async () => {
      const nodemailer = require('nodemailer');
      const t = nodemailer.createTransport({ service: 'gmail', auth: { user: gmailUser, pass: gmailPass.replace(/\s+/g, '') },
        connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000 });
      const jobs = [t.sendMail({ from: 'KaiTech website <' + gmailUser + '>', to: process.env.DEMO_NOTIFY_EMAIL || gmailUser, replyTo: row.name + ' <' + row.email + '>', ...mail })];
      // A short confirmation to the visitor, so they know it arrived. Turn off with DEMO_AUTO_REPLY=off.
      if (process.env.DEMO_AUTO_REPLY !== 'off') {
        const what = ABOUT[row.product] || row.product;
        jobs.push(t.sendMail({
          // Shown as bula@kaitechfj.com once it is added under Gmail's "Send mail as"; until then Gmail sends it from gmailUser.
          from: 'KaiTech <' + PUBLIC_EMAIL + '>', to: row.name + ' <' + row.email + '>', replyTo: PUBLIC_EMAIL,
          subject: 'We have your message',
          text: ['Hi ' + row.name + ',', '', 'Thank you for asking about ' + what + '. We have your message and will reply within 24 hours.',
            '', 'If it is urgent, reply to this email or WhatsApp +679 999 1115.', '', 'Kartik Nand', 'KaiTech', 'Software that keeps Fiji business moving'].join('\n'),
        }));
      }
      const out = await Promise.allSettled(jobs);
      out.forEach((o, i) => { if (o.status === 'rejected') console.error('demo: Gmail could not send', i ? 'the visitor reply' : 'the notification', o.reason && o.reason.message); });
    })().catch(e => console.error('demo: Gmail could not send', e && e.message));
  } else if (resend && from && process.env.DEMO_NOTIFY_EMAIL) {
    emails = (async () => {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + resend, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [process.env.DEMO_NOTIFY_EMAIL], reply_to: row.email, ...mail }),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) console.error('demo: Resend said', r.status, await r.text());
    })().catch(e => console.error('demo: Resend unreachable', e));
  }
  if (emails) {
    const late = await Promise.race([emails.then(() => false), new Promise(r => setTimeout(() => r(true), 9000))]);
    if (late) console.error('demo: email still sending after 9 s; answering the visitor anyway');
    console.log('demo: saved, emails took', Date.now() - t0, 'ms');
  }
  return send(200, { ok: true });
};
