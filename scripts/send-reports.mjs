// Karrotz email reports.
// Parents turn on reports for a child in Setup (families/{fid}/reports/{kid}: email, freq[], tz).
// This script runs every hour (see .github/workflows/email-reports.yml). In the evening of each
// family's own time zone it sends the reports that are due:
//   daily      every evening, covering today
//   weekly     Sunday evening, covering the last 7 days
//   monthly    on the last day of the month, covering the month
//   quarterly  on the last day of March, June, September and December, covering the quarter
//   annual     on December 31, covering the year
// It remembers what it sent (lastSent) so a report never goes out twice.
//
// Settings (GitHub Actions secrets or environment variables):
//   FIREBASE_SERVICE_ACCOUNT  the JSON key of a Firebase service account (required)
//   SMTP_USER, SMTP_PASS      the email account that sends the reports (required), e.g. a Gmail app password
//   SMTP_HOST, SMTP_PORT      default smtp.gmail.com and 465
//   MAIL_FROM                 default "Karrotz <SMTP_USER>"
//   APP_URL                   link shown in the email, default https://suhaib-aamir.github.io/karrotz/
//   SEND_HOUR                 local hour to send from, default 18 (6 pm)
// For testing: DRY_RUN=<folder> writes the emails there instead of sending them, and
// FORCE=daily,weekly sends those reports now whatever the day and hour.
//
// The repository is public, so this script never prints names or email addresses.

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import nodemailer from 'nodemailer';
import { mkdirSync, writeFileSync } from 'node:fs';

const env = process.env;
const DAY = 86400000;
const SEND_HOUR = Math.min(23, Math.max(0, +(env.SEND_HOUR ?? 18)));
const APP_URL = env.APP_URL || 'https://suhaib-aamir.github.io/karrotz/';
const FORCE = new Set((env.FORCE || '').split(',').map(s => s.trim()).filter(Boolean));
const DRY = env.DRY_RUN || '';
const FREQS = ['daily', 'weekly', 'monthly', 'quarterly', 'annual'];
const TITLE = { daily: 'today', weekly: 'this week', monthly: 'this month', quarterly: 'this quarter', annual: 'this year' };

if (!env.FIREBASE_SERVICE_ACCOUNT && !env.FIRESTORE_EMULATOR_HOST) { console.log('Email reports are not set up yet (no FIREBASE_SERVICE_ACCOUNT). Nothing to do.'); process.exit(0); }
if (!DRY && !(env.SMTP_USER && env.SMTP_PASS)) { console.log('Email reports are not set up yet (no SMTP_USER / SMTP_PASS). Nothing to do.'); process.exit(0); }

initializeApp(env.FIREBASE_SERVICE_ACCOUNT ? { credential: cert(JSON.parse(env.FIREBASE_SERVICE_ACCOUNT)) } : { projectId: env.GCLOUD_PROJECT || 'demo-karrotz' });
const db = getFirestore();
const mail = DRY ? null : nodemailer.createTransport({
  host: env.SMTP_HOST || 'smtp.gmail.com', port: +(env.SMTP_PORT || 465), secure: +(env.SMTP_PORT || 465) === 465,
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS }
});
const FROM = env.MAIL_FROM || `Karrotz <${env.SMTP_USER || 'reports@karrotz.app'}>`;

/* ---------- time zones ---------- */
const okTz = tz => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return 'UTC'; } };
function parts(ms, tz) {
  const o = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' }).formatToParts(ms)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, min: +o.minute, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday) };
}
// Milliseconds at local midnight of y-m-d in tz.
function midnight(y, m, d, tz) {
  let t = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 2; i++) { const p = parts(t, tz); t -= (Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - Date.UTC(y, m - 1, d)); }
  return t;
}
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = n => String(n).padStart(2, '0');

// Is this report due now, and for which period? Returns { key, start } or null.
function due(freq, now, tz) {
  const p = parts(now, tz), late = p.h >= SEND_HOUR, force = FORCE.has(freq);
  const isLast = p.d === lastDay(p.y, p.m), q = Math.floor((p.m - 1) / 3);
  const at = { daily: late, weekly: late && p.wd === 0, monthly: late && isLast, quarterly: late && isLast && p.m % 3 === 0, annual: late && p.m === 12 && p.d === 31 }[freq];
  if (!at && !force) return null;
  const key = { daily: `${p.y}-${pad(p.m)}-${pad(p.d)}`, weekly: `${p.y}-${pad(p.m)}-${pad(p.d)}`, monthly: `${p.y}-${pad(p.m)}`, quarterly: `${p.y}-Q${q + 1}`, annual: `${p.y}` }[freq];
  const start = {
    daily: midnight(p.y, p.m, p.d, tz),
    weekly: midnight(p.y, p.m, p.d, tz) - 6 * DAY,
    monthly: midnight(p.y, p.m, 1, tz),
    quarterly: midnight(p.y, q * 3 + 1, 1, tz),
    annual: midnight(p.y, 1, 1, tz)
  }[freq];
  return { key, start };
}

/* ---------- the email ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = p => (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p);
function moneyFn(st) {
  const per = +st?.per;
  if (!(per > 0)) return () => '';
  return pts => { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: st.cur || 'USD' }).format(pts * per); } catch { return (pts * per).toFixed(2); } };
}
function build(kid, famName, freq, L, st, tz, start) {
  const money = moneyFn(st), perStar = Math.max(1, Math.round(+st?.star || 100));
  let up = 0, dn = 0, spent = 0, pos = 0, neg = 0; const good = {}, bad = {}, grp = {};
  for (const l of L) {
    const pts = +l.pts || 0;
    if (l.type === 'earn' && pts > 0) { up += pts; pos++; good[l.name] = (good[l.name] || 0) + 1; }
    else if ((l.type === 'deduct' || l.type === 'penalty') && pts < 0) { dn -= pts; neg++; bad[l.name] = (bad[l.name] || 0) + 1; }
    else if (l.type === 'reward') spent -= pts;
    if ((l.type === 'earn' || l.type === 'deduct') && l.cat) { const g = grp[l.cat] = grp[l.cat] || [0, 0]; if (pts > 0) g[0] += pts; else g[1] -= pts; }
  }
  const earnedAll = Math.max(0, Math.round(+kid.earned || 0)), stars = Math.floor(earnedAll / perStar);
  const newStars = stars - Math.floor(Math.max(0, earnedAll - up) / perStar);
  const bal = Math.round(+kid.bal || 0);
  const name = esc(kid.name || 'there');
  const when = TITLE[freq];
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const dateStr = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'long', day: 'numeric', year: 'numeric' });
  const range = freq === 'daily' ? dateStr.format(Date.now()) : `${dateStr.format(start)} – ${dateStr.format(Date.now())}`;
  const cheer = !L.length ? 'No points were recorded in this period.' : up >= dn * 4 ? 'Amazing work. Keep it up!' : up > dn ? 'Good job. You earned more than you lost.' : 'Tomorrow is a fresh start. You can do it!';
  const cell = (v, label, color) => `<td style="padding:10px;text-align:center;background:#f1f4ff;border-radius:12px"><div style="font:800 26px Arial,sans-serif;color:${color}">${v}</div><div style="font:12px Arial,sans-serif;color:#555d80">${label}</div></td>`;
  const list = (rows, color) => rows.length ? rows.map(([n, c]) => `<li style="margin:2px 0"><span style="color:${color};font-weight:bold">${esc(n)}</span>${c > 1 ? ` × ${c}` : ''}</li>`).join('') : '<li style="color:#555d80">None</li>';
  const groupRows = Object.entries(grp).sort((a, b) => (b[1][0] + b[1][1]) - (a[1][0] + a[1][1])).map(([g, [a, b]]) => `<tr><td style="padding:4px 8px">${esc(g)}</td><td style="padding:4px 8px;color:#13854a;font-weight:bold;text-align:right">+${a}</td><td style="padding:4px 8px;color:#e23d43;font-weight:bold;text-align:right">−${b}</td></tr>`).join('');
  const subject = `${kid.name || 'Your'}'s Karrotz report for ${when}: ${fmt(up - dn)} points${newStars > 0 ? `, ${newStars} new golden star${newStars > 1 ? 's' : ''}` : ''}`;
  const html = `<!doctype html><html><body style="margin:0;background:#eef1ff;padding:16px;font:15px/1.5 Arial,sans-serif;color:#141a3a">
<table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden">
<tr><td style="background:#2f5bea;color:#fff;padding:18px 22px"><div style="font:800 26px Arial,sans-serif">🥕 Karrotz</div><div style="font-size:13px;opacity:.9">Your Everyday Rewards</div></td></tr>
<tr><td style="padding:20px 22px">
<h1 style="font:800 22px Arial,sans-serif;margin:0 0 4px">Hi ${name}! Here's ${when}.</h1>
<p style="margin:0 0 14px;color:#555d80;font-size:13px">${esc(range)} · ${esc(famName)}</p>
<p style="margin:0 0 14px">${cheer}</p>
<table role="presentation" width="100%" style="border-spacing:6px"><tr>${cell('+' + up, 'points earned', '#13854a')}${cell('−' + dn, 'points lost', '#e23d43')}${cell(bal, 'points now' + (money(bal) ? ` (${money(bal)})` : ''), '#2f5bea')}</tr></table>
<p style="margin:14px 0;padding:12px 14px;background:#fff6dc;border-radius:12px;font-weight:bold">⭐ ${stars} golden star${stars === 1 ? '' : 's'} in all${newStars > 0 ? ` — ${newStars} new ${when}!` : ''} <span style="font-weight:normal;color:#555d80">(${perStar - earnedAll % perStar} more points to the next one)</span></p>
${spent ? `<p style="margin:0 0 12px">🎁 You spent ${spent} points on rewards.</p>` : ''}
${groupRows ? `<h2 style="font:800 16px Arial,sans-serif;margin:16px 0 4px">By activity group</h2><table role="presentation" style="border-collapse:collapse;font-size:14px">${groupRows}</table>` : ''}
<h2 style="font:800 16px Arial,sans-serif;margin:16px 0 4px">Great things you did</h2><ul style="margin:0;padding-left:20px">${list(top(good), '#13854a')}</ul>
<h2 style="font:800 16px Arial,sans-serif;margin:16px 0 4px">Things to work on</h2><ul style="margin:0;padding-left:20px">${list(top(bad), '#e23d43')}</ul>
</td></tr>
<tr><td style="padding:14px 22px;background:#f1f4ff;font-size:12px;color:#555d80">Your parents sent this report with Karrotz. To stop these emails, ask them to change the setting in Setup. <a href="${esc(APP_URL)}" style="color:#2f5bea">Karrotz</a></td></tr>
</table></body></html>`;
  const text = `Hi ${kid.name || 'there'}! Here's ${when} (${range}).\n${cheer}\nEarned: +${up}  Lost: −${dn}  Points now: ${bal}\nGolden stars: ${stars}${newStars > 0 ? ` (${newStars} new)` : ''}\n` +
    (top(good).length ? `Great things: ${top(good).map(([n]) => n).join(', ')}\n` : '') + (top(bad).length ? `To work on: ${top(bad).map(([n]) => n).join(', ')}\n` : '') +
    `\nYour parents sent this report with Karrotz. To stop these emails, ask them to change the setting in Setup.`;
  return { subject, html, text };
}

/* ---------- main ---------- */
const now = Date.now();
const snap = await db.collectionGroup('reports').get();
let sent = 0, skipped = 0, failed = 0;
const famCache = new Map();
async function family(fid, since) {
  let f = famCache.get(fid);
  if (!f) {
    const [fd, st] = await Promise.all([db.doc(`families/${fid}`).get(), db.doc(`families/${fid}/items/settings`).get()]);
    f = { name: fd.exists ? fd.data().name : 'Karrotz', settings: st.exists ? st.data() : {}, logsFrom: Infinity, logs: [] };
    famCache.set(fid, f);
  }
  if (since < f.logsFrom) {   // one query per family, from the earliest period needed
    const q = await db.collection(`families/${fid}/log`).where('ts', '>=', since).get();
    f.logs = q.docs.map(d => d.data()); f.logsFrom = since;
  }
  return f;
}

for (const r of snap.docs) {
  const rep = r.data(), kidId = r.id, fid = r.ref.parent.parent?.id;
  if (!fid || !rep.email || !Array.isArray(rep.freq) || !rep.freq.length) { skipped++; continue; }
  const tz = okTz(rep.tz || 'UTC');
  const todo = FREQS.filter(f => rep.freq.includes(f)).map(f => ({ f, d: due(f, now, tz) })).filter(x => x.d && rep.lastSent?.[x.f] !== x.d.key);
  if (!todo.length) { skipped++; continue; }
  const kd = await db.doc(`families/${fid}/kids/${kidId}`).get();
  if (!kd.exists) { skipped++; continue; }
  const kid = kd.data();
  const fam = await family(fid, Math.min(...todo.map(x => x.d.start)));
  const mine = fam.logs.filter(l => l.kid === kidId);
  const stamp = {};
  for (const { f, d } of todo) {
    const L = mine.filter(l => +l.ts >= d.start && +l.ts <= now);
    const m = build(kid, fam.name, f, L, fam.settings, tz, d.start);
    try {
      if (DRY) { mkdirSync(DRY, { recursive: true }); writeFileSync(`${DRY}/${fid}-${kidId}-${f}.html`, m.html); writeFileSync(`${DRY}/${fid}-${kidId}-${f}.txt`, `To: ${rep.email}\nSubject: ${m.subject}\n\n${m.text}`); }
      else await mail.sendMail({ from: FROM, to: rep.email, subject: m.subject, html: m.html, text: m.text });
      stamp[`lastSent.${f}`] = d.key; sent++;
    } catch (e) { failed++; console.log(`A ${f} report could not be sent: ${e.code || e.responseCode || e.message}`); }
  }
  if (Object.keys(stamp).length) await r.ref.update(stamp);
}
console.log(`Email reports: ${sent} sent, ${failed} failed, ${skipped} not due. (${snap.size} children have reports turned on.)`);
process.exit(failed ? 1 : 0);
