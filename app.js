// Karrotz (Your Everyday Rewards): a points board for parents, on Firebase.
// Data layout (see firestore.rules for who can do what):
//   families/{fid}            name, owner, members[uid], names{uid: name}
//   families/{fid}/kids/{id}   name, color, order, bal (running point balance)
//   families/{fid}/items/{id}  the points menu: type earn|deduct|penalty|reward, and activity
//                              groups (type 'group': name, order, kids, acts[{id, name, pts}])
//   families/{fid}/log/{id}    every award, deduction, penalty and reward, with the parent's uid
//   families/{fid}/timers/{id} running penalty and reward timers
//   families/{fid}/helpers/{uid}  teachers and helpers: which children and groups they may use
//   families/{fid}/reports/{kid}  email reports for a child: email, freq[], tz (parents only)
//   invites/{code}             one-time codes to join a family (as a parent, or as a helper with role 'helper')

import {
  initializeApp, getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendPasswordResetEmail, updateProfile, signOut, deleteUser, connectAuthEmulator,
  reauthenticateWithCredential, EmailAuthProvider,
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  collection, collectionGroup, doc, query, where, orderBy, limit, onSnapshot, getDoc, getDocs, setDoc, updateDoc,
  deleteDoc, writeBatch, increment, arrayUnion, arrayRemove, Timestamp
} from './vendor/firebase.js';
import { firebaseConfig } from './firebase-config.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CATS = ['Chores', 'Behavior', 'Obedience', 'Attitude', 'Learning', 'Kindness', 'Other'];
const KINDS = { earn: 'Earn', deduct: 'Deduction', penalty: 'Penalty', reward: 'Reward', adjust: 'Adjustment' };
const COLORS = ['#2f5bea', '#ff7a1a', '#8e44d8', '#e5337f', '#0a9aa8', '#c99300', '#5b6b7c'];
const VIEWS = ['home', 'history', 'report', 'setup'];
const GATES = ['config', 'loading', 'auth', 'nofam'];
const DAY = 86400000;
const LIVE_DAYS = 8;          // history kept live on screen; older entries load on request
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const VERSION = '1.9 (Jan 1, 2027)';   // shown in Setup so parents can check they have the latest

const STARTER = [
  ['earn', 'Made bed', 'Chores', 2, 0, 1], ['earn', 'Tidied bedroom', 'Chores', 5, 0, 1], ['earn', 'Helped with dishes', 'Chores', 5, 0, 0], ['earn', 'Fed the pet', 'Chores', 3, 0, 1], ['earn', 'Put laundry away', 'Chores', 3, 0, 1],
  ['earn', 'Homework done without reminders', 'Learning', 10, 0, 1], ['earn', 'Read for 20 minutes', 'Learning', 5, 0, 2], ['earn', 'Practiced instrument', 'Learning', 5, 0, 1], ['earn', 'Good note from teacher', 'Learning', 15, 0, 0],
  ['earn', 'Listened the first time', 'Obedience', 2, 0, 0], ['earn', 'Great attitude all day', 'Attitude', 10, 0, 1], ['earn', 'Kind to a sibling', 'Kindness', 3, 0, 0], ['earn', 'Told the truth when it was hard', 'Behavior', 10, 0, 0],
  ['deduct', 'Not listening after two reminders', 'Obedience', 3], ['deduct', 'Talking back', 'Attitude', 5], ['deduct', 'Whining or tantrum', 'Attitude', 3], ['deduct', 'Hitting or pushing', 'Behavior', 10], ['deduct', 'Lying', 'Behavior', 10], ['deduct', 'Left a mess', 'Chores', 2],
  ['penalty', 'Time-out', 'Behavior', 0, 5], ['penalty', 'Long time-out', 'Behavior', 0, 10], ['penalty', 'No screens', 'Behavior', 5, 60], ['penalty', 'Early bedtime', 'Behavior', 0, 30], ['penalty', 'No video games for the evening', 'Behavior', 10, 180],
  ['reward', 'Tablet time', 'Other', 20, 30], ['reward', 'Stay up late', 'Other', 30, 30], ['reward', 'Pick dinner', 'Other', 25, 0], ['reward', 'Choose the family movie', 'Other', 40, 0], ['reward', 'Trip to the park', 'Other', 50, 0], ['reward', 'Small toy or treat', 'Other', 60, 0], ['reward', '$5 to spend', 'Other', 100, 0], ['reward', 'Sleepover with a friend', 'Other', 150, 0]
];

// Activity library: ready-made groups parents can add and then change.
// [name, description, [[activity, points], ...]]. Positive points add (green), negative take away (red).
const LIBRARY = [
  ['Online classes', 'Live lessons on a laptop or tablet', [['On time and ready', 2], ['Disciplined', 2], ['Obedient to the teacher', 2], ['Paid attention', 2], ['Respectful', 2], ['Participated', 2], ['Finished class work', 3],
    ['Late to class', -2], ['Not paying attention', -2], ['Disobedient', -3], ['Disrespectful', -3], ['Off-task or playing', -2], ['Camera off without permission', -2], ['Left class without asking', -3]]],
  ['School day', 'Behavior and effort at school', [['Good report from the teacher', 5], ['Completed class work', 3], ['Followed school rules', 2], ['Helped a classmate', 2], ['Packed school bag the night before', 1], ['Brought homework home', 2],
    ['Note from the teacher about behavior', -5], ['Forgot homework', -2], ['Late for school', -2], ['Rude to a teacher', -4], ['Fighting at school', -5]]],
  ['Homework time', 'After-school study', [['Started without reminders', 3], ['Focused the whole time', 3], ['Neat work', 2], ['Checked own work', 2], ['Asked for help nicely', 1],
    ['Rushed or careless', -2], ['Distracted by screens', -2], ['Refused to start', -3], ['Copied answers', -4]]],
  ['Reading and learning', 'Reading, practice and curiosity', [['Read for 20 minutes', 3], ['Finished a book', 10], ['Practiced math', 2], ['Practiced handwriting', 2], ['Learned something new and shared it', 2], ['Memorized a lesson', 4],
    ['Refused to read', -2], ['Rushed through practice', -1]]],
  ['Morning routine', 'Getting ready for the day', [['Woke up on time', 2], ['Brushed teeth', 1], ['Got dressed', 1], ['Made bed', 1], ['Ate breakfast', 1], ['Ready without reminders', 3],
    ['Needed many reminders', -2], ['Complained or whined', -1], ['Made everyone late', -3]]],
  ['Bedtime', 'The evening wind-down', [['In bed on time', 3], ['Brushed teeth', 1], ['Pajamas on without reminders', 1], ['Tidied up first', 1], ['Stayed in bed', 2],
    ['Stalling', -1], ['Got out of bed', -2], ['Argued about bedtime', -2]]],
  ['Mealtime', 'Manners at the table', [['Came when called', 1], ['Good table manners', 2], ['Tried a new food', 2], ['Finished the plate', 2], ['Helped set or clear the table', 2],
    ['Complained about food', -1], ['Played with food', -1], ['Left without asking', -1]]],
  ['Chores', 'Helping around the house', [['Made bed', 1], ['Tidied bedroom', 3], ['Put laundry away', 2], ['Helped with dishes', 2], ['Took out the trash', 2], ['Fed the pet', 1], ['Helped without being asked', 3],
    ['Left a mess', -2], ['Refused a chore', -3], ['Did a chore carelessly', -1]]],
  ['Screen time', 'Phones, tablets, TV and games', [['Turned off screens when asked', 3], ['Stayed within the time limit', 2], ['Watched only allowed shows', 2], ['Chose to play outside instead', 2],
    ['Screens without permission', -4], ['Argued about turning off', -2], ['Device in bed at night', -5]]],
  ['Siblings and kindness', 'Getting along with others', [['Shared toys', 2], ['Helped a sibling', 2], ['Played nicely together', 2], ['Said sorry and meant it', 2], ['Kind words', 1],
    ['Hitting or pushing', -5], ['Teasing or name-calling', -3], ['Grabbing toys', -2], ['Leaving someone out', -2]]],
  ['Manners and respect', 'Everyday attitude', [['Said please and thank you', 1], ['Listened the first time', 2], ['Polite to guests', 2], ['Used a calm voice', 2], ['Told the truth', 4], ['Greeted elders respectfully', 2],
    ['Talking back', -3], ['Yelling', -2], ['Lying', -5], ['Interrupting', -1], ['Eye-rolling or attitude', -2]]],
  ['Outings and car rides', 'Shops, visits and trips', [['Stayed close in public', 2], ['Calm in the car', 2], ['Polite in shops', 2], ['Waited patiently', 2], ['Good guest at a visit', 3],
    ['Tantrum in public', -4], ['Ran off', -5], ['Begged for things', -2], ['Fighting in the car', -3]]],
  ['Health and hygiene', 'Looking after their body', [['Brushed teeth', 1], ['Washed hands', 1], ['Bath or shower without fuss', 2], ['Ate vegetables', 2], ['Drank water', 1], ['Played outside or exercised', 2],
    ['Skipped brushing', -2], ['Snacks without asking', -2]]],
  ['Prayer and faith time', 'Prayer, religious class or study', [['On time for prayer', 3], ['Prayed calmly and attentively', 2], ['Memorized a new lesson or verse', 5], ['Listened respectfully', 2], ['Practiced reading', 3],
    ['Missed prayer', -2], ['Playing during prayer', -2], ['Disrespectful in class', -3]]],
  ['Sports and practice', 'Sports, music and other practice', [['Went to practice', 2], ['Practiced at home', 3], ['Good sportsmanship', 3], ['Tried their best', 2], ['Encouraged a teammate', 2],
    ['Poor sportsmanship', -3], ['Skipped practice', -2], ['Gave up early', -1]]]
];
const LIB_ACTS = [...new Set(LIBRARY.flatMap(g => g[2].map(a => a[0])))].sort();
const AVATARS = ['🦁', '🐼', '🐯', '🦊', '🐨', '🐸', '🐵', '🦄', '🐧', '🐰', '🐻', '🐶', '🐱', '🐢', '🦋', '🐝', '🦉', '🐬', '🚀', '⚽', '🎨', '🌸', '🌈', '⭐'];
const FREQS = [['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Yearly']];
const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'AUD', 'NZD', 'PKR', 'INR', 'SAR', 'AED', 'QAR', 'KWD', 'MYR', 'SGD', 'TRY', 'EGP', 'ZAR', 'NGN', 'BDT', 'IDR'];

/* ---------- state ---------- */
const S = { kids: new Map(), items: new Map(), log: new Map(), timers: new Map(), helpers: new Map(), reports: new Map() };
const older = new Map();        // log entries loaded on request, outside the live window
let olderFrom = null;           // older entries are complete from this time onward (0 = everything)
let olderDone = false;
let auth, db, me = null, fams = [], fid = null, fam = null;
// Families this user helps with as a teacher or helper, and which role is open now.
let helps = [], role = 'parent', famsReady = false, helpsReady = false, helpsUnsub = null;
const isHelper = () => role === 'helper';
const myHelp = () => helps.find(h => h.fid === fid) || null;
let famUnsub = null, subs = [], loaded = new Set(), liveSince = 0, firstLog = false, retries = 0, retryT = 0;
const ui = { view: 'home', kid: null, period: 7, tab: 'earn', hMore: 200, gate: 'loading' };

const configured = firebaseConfig && firebaseConfig.apiKey && !/PASTE/i.test(firebaseConfig.apiKey);

/* ---------- small helpers ---------- */
const uidMine = () => me?.uid || '';
const col = c => collection(db, 'families', fid, c);
const okColor = c => /^#[0-9a-f]{6}$/i.test(c || '') ? c : COLORS[0];
const kids = () => [...S.kids.values()].sort((a, b) => (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(String(b.name)));
const groups = () => [...S.items.values()].filter(i => i.type === 'group').sort((a, b) => (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(String(b.name)));
const mineGroup = g => !!g?.by && g.by === uidMine();           // a group this helper made
const teacherGroups = () => groups().filter(g => g.by);           // groups made by teachers and helpers
const boardGroups = () => isHelper() ? groups() : groups().filter(g => !g.by);
const gActs = g => Array.isArray(g?.acts) ? g.acts.filter(a => a && a.id && +a.pts) : [];
const menuSize = () => [...S.items.values()].filter(i => ['earn', 'deduct', 'penalty', 'reward'].includes(i.type)).length;
// Point value: stored as items/settings {type:'settings', per (money for one point), cur (currency code)}.
const settings = () => S.items.get('settings') || {};
// Golden stars: every `star` points a child earns (100 unless parents change it) becomes a star.
// kids/{id}.earned counts points earned (deductions and spending do not take stars away).
const perStar = () => clampN(settings().star, 1e5) || 100;
const earned = k => Math.max(0, Math.round(+S.kids.get(k)?.earned || 0));
const starCount = k => Math.floor(earned(k) / perStar());
const STAR = '<svg class="star" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.8l3.1 6.4 7 .9-5.1 4.9 1.3 7-6.3-3.4-6.3 3.4 1.3-7L1.9 9.1l7-.9z"/></svg>';
function starsHTML(k, big) {
  const n = starCount(k), per = perStar(), left = per - earned(k) % per;
  return `<div class="stars${big ? ' big' : ''}"><span class="sg">${STAR}<b>${n}</b></span><span class="grow"><b>${n === 1 ? '1 golden star' : n + ' golden stars'}</b><small>${left} more point${left === 1 ? '' : 's'} to the next star</small><i><u style="width:${(per - left) / per * 100}%"></u></i></span></div>`;
}
const okCur = c => CURRENCIES.includes(c) ? c : 'USD';
function money(pts) {
  const st = settings(), per = +st.per;
  if (!(per > 0)) return '';
  const v = pts * per;
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: okCur(st.cur) }).format(v); } catch (e) { return v.toFixed(2); }
}
const moneyTag = pts => { const m = money(pts); return m ? `<span class="money">${esc(m)}</span>` : ''; };
const actId = () => Math.random().toString(36).slice(2, 10);
const items = t => [...S.items.values()].filter(i => i.type === t).sort((a, b) => CATS.indexOf(a.cat) - CATS.indexOf(b.cat) || (a.pts || 0) - (b.pts || 0) || String(a.name).localeCompare(String(b.name)));
const forKid = (i, k) => !Array.isArray(i.kids) || !i.kids.length || i.kids.includes(k);
const allLogs = () => { const m = new Map(older); for (const [k, v] of S.log) m.set(k, v); return [...m.values()].sort((a, b) => b.ts - a.ts); };
const dk = t => { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
const today = () => dk(Date.now());
const bal = k => Math.round(+S.kids.get(k)?.bal || 0);
const kname = k => S.kids.get(k)?.name || 'Someone';
const pname = id => fam?.names?.[id] || S.helpers.get(id)?.name || (id && id === uidMine() ? 'You' : isHelper() || (fam?.members || []).includes(id) ? 'A parent' : 'A former helper');
// An entry given by a teacher or helper rather than a parent.
const byTeacher = l => !!l.pid && !isHelper() && !(fam?.members || []).includes(l.pid);
const fmtPts = p => (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p);
const clampN = (v, max) => Math.max(0, Math.min(max, Math.round(+v || 0)));
const tEnd = t => (+t.start || 0) + (+t.mins || 0) * 60000;
const kidTimers = k => [...S.timers.values()].filter(t => t.kid === k && Date.now() - tEnd(t) < 6 * 3600000).sort((a, b) => tEnd(a) - tEnd(b));
const initial = n => esc((String(n || '?').trim()[0] || '?').toUpperCase());
const okAvatar = a => AVATARS.includes(a) ? a : '';
const avHTML = k => `<span class="av${okAvatar(k?.avatar) ? ' emo' : ''}">${okAvatar(k?.avatar) || initial(k?.name)}</span>`;
// Age is saved with the date it was entered, so it goes up by itself on later birthdays of that date.
function kidAge(k) { const a = +k?.age; if (!(a >= 0) || k.age === '' || k.age == null) return null; return Math.floor(a + Math.max(0, Date.now() - (+k.ageAt || Date.now())) / (365.25 * DAY)); }
function groupToday(k, gid) { const t = today(); let n = 0; for (const l of S.log.values()) if (l.kid === k && l.grp === gid && dk(l.ts) === t) n += +l.pts || 0; return n; }
function teacherToday(k) { const t = today(); let up = 0, dn = 0; for (const l of S.log.values()) if (l.kid === k && dk(l.ts) === t && byTeacher(l)) { if (l.pts > 0) up += l.pts; else dn -= l.pts } return { up, dn }; }
function todayNet(k) { const t = today(); let up = 0, dn = 0; for (const l of S.log.values()) if (l.kid === k && dk(l.ts) === t) { if (l.pts > 0) up += l.pts; else dn -= l.pts } return { up, dn }; }
function usedToday(k, id) { const t = today(); let n = 0; for (const l of S.log.values()) if (l.kid === k && l.item === id && dk(l.ts) === t) n++; return n; }
const ready = () => ['kids', 'items', 'log', 'timers'].every(c => loaded.has(c));

function fail(e) {
  console.error(e);
  const c = e?.code || '';
  if (c.includes('permission-denied')) toast('You no longer have access to that. You may have been removed from this family.');
  else if (c.includes('resource-exhausted')) toast('The app has hit its free daily limit. Try again tomorrow.');
  else toast('That change could not be saved. Check your connection and try again.');
}
function commit(b) { b.commit().catch(fail); }   // writes show at once and sync in the background, even offline

/* ---------- start-up ---------- */
function start() {
  if (!configured) { ui.gate = 'config'; render(); return; }
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (local && new URLSearchParams(location.search).has('emu')) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  const join = new URLSearchParams(location.search).get('join');
  if (join) { try { sessionStorage.setItem('fp-join', join.toUpperCase().slice(0, 8)); } catch (e) { } }
  onAuthStateChanged(auth, user => {
    me = user;
    stopFamily(); if (famUnsub) { famUnsub(); famUnsub = null; } if (helpsUnsub) { helpsUnsub(); helpsUnsub = null; }
    fams = []; helps = []; fid = null; fam = null; role = 'parent'; famsReady = helpsReady = false;
    if (!user) { ui.gate = 'auth'; render(); return; }
    ui.gate = 'loading'; render();
    // Families only count once the server has them: a family created a moment ago on this
    // device is not readable by the security rules until the server has saved it.
    famUnsub = onSnapshot(query(collection(db, 'families'), where('members', 'array-contains', user.uid)), { includeMetadataChanges: true }, snap => {
      fams = snap.docs.filter(d => (d.id === fid && !isHelper()) || !d.metadata.hasPendingWrites).map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created || 0) - (b.created || 0));
      if (snap.metadata.fromCache && !fams.length) return;   // wait for the server before saying there is none
      famsReady = true; decide();
    }, err => { console.error(err); famsReady = true; decide(); });
    helpsUnsub = onSnapshot(query(collectionGroup(db, 'helpers'), where('uid', '==', user.uid)), { includeMetadataChanges: true }, snap => {
      helps = snap.docs.filter(d => !d.metadata.hasPendingWrites).map(d => ({ ...d.data(), fid: d.ref.parent.parent.id }));
      if (snap.metadata.fromCache && !helps.length) return;
      helpsReady = true; decide();
    }, err => { console.warn('Helper roles unavailable until the new security rules are published', err.code); helpsReady = true; decide(); });
  });
}

// Which family and role to show: the one open now, else the last one used on this device.
const ctxKey = () => fid ? (isHelper() ? 'h:' : 'p:') + fid : null;
const ctxOk = k => !!k && (k[0] === 'p' ? fams.some(f => f.id === k.slice(2)) : helps.some(h => h.fid === k.slice(2)));
function decide() {
  if (!famsReady || !helpsReady || !me) return;
  const cur = ctxKey(); let want = cur;
  if (!ctxOk(want)) { try { want = localStorage.getItem('kz-ctx-' + me.uid); } catch (e) { } }
  if (!ctxOk(want)) { try { want = 'p:' + localStorage.getItem('fp-family-' + me.uid); } catch (e) { } }
  if (!ctxOk(want)) want = fams[0] ? 'p:' + fams[0].id : helps[0] ? 'h:' + helps[0].fid : null;
  if (want !== cur) openCtx(want);
  else if (isHelper() && helperSig !== sigOf(myHelp())) openCtx(want);   // a parent changed what this helper may do
  fam = isHelper() ? { name: myHelp()?.familyName || 'Family', names: {} } : fams.find(f => f.id === fid) || null;
  ui.gate = fid ? '' : 'nofam';
  const code = (() => { try { return sessionStorage.getItem('fp-join'); } catch (e) { return null; } })();
  if (code && ui.gate === 'nofam') $('#jCode').value = code;
  else if (code && fid && !fams.some(f => f.joinCode === code) && !helps.some(h => h.code === code)) offerJoin(code);
  render();
}
function openCtx(k) {
  if (!k) { stopFamily(); fid = null; role = 'parent'; return; }
  try { localStorage.setItem('kz-ctx-' + uidMine(), k); } catch (e) { }
  if (k[0] === 'h') openHelper(k.slice(2)); else { role = 'parent'; openFamily(k.slice(2)); }
  fam = isHelper() ? { name: myHelp()?.familyName || 'Family', names: {} } : fams.find(f => f.id === fid) || null;
  if (isHelper() && ui.view !== 'home') location.hash = '#home';
}

// A helper can read only their own children, groups and entries, one document at a time.
let helperSig = '';
const sigOf = h => h ? JSON.stringify([h.kids, h.groups]) : '';
function openHelper(id) {
  stopFamily(); fid = id; role = 'helper'; ui.kid = null;
  const h = myHelp(); helperSig = sigOf(h);
  if (!h) return;
  liveSince = Date.now() - LIVE_DAYS * DAY;
  loaded.add('timers');
  const one = (name, ids) => {
    const got = new Set();
    if (!ids.length) loaded.add(name);
    for (const x of ids) subs.push(onSnapshot(doc(col(name), x), { includeMetadataChanges: true }, d => {
      if (d.exists()) S[name].set(x, { ...d.data(), id: x }); else S[name].delete(x);
      if (!d.metadata.fromCache) { got.add(x); if (got.size >= ids.length) loaded.add(name); }
      queue();
    }, () => { S[name].delete(x); got.add(x); if (got.size >= ids.length) loaded.add(name); queue(); }));
  };
  one('kids', (h.kids || []).slice(0, 30));
  one('items', (h.groups || []).slice(0, 30));
  // The helper's own activity groups.
  let own = new Set();
  subs.push(onSnapshot(query(col('items'), where('by', '==', uidMine())), { includeMetadataChanges: true }, snap => {
    const now = new Set(snap.docs.map(d => d.id));
    for (const x of own) if (!now.has(x) && !(h.groups || []).includes(x)) S.items.delete(x);
    snap.docs.forEach(d => S.items.set(d.id, { ...d.data(), id: d.id }));
    own = now; queue();
  }, err => console.warn('Own groups need the new Firebase rules.', err?.code)));
  subs.push(onSnapshot(query(col('log'), where('pid', '==', uidMine())), { includeMetadataChanges: true }, snap => {
    const m = new Map(); snap.docs.forEach(d => { const v = d.data(); if (+v.ts >= liveSince) m.set(d.id, { ...v, id: d.id }); });
    S.log = m; if (!snap.metadata.fromCache || m.size) loaded.add('log'); queue();
  }, err => { console.error(err); loaded.add('log'); queue(); }));
}

function stopFamily() {
  subs.forEach(u => u()); subs = [];
  Object.values(S).forEach(m => m.clear()); older.clear(); olderFrom = null; olderDone = false;
  loaded = new Set(); firstLog = false;
}
function openFamily(id) {
  stopFamily(); fid = id; role = 'parent'; ui.kid = null;
  if (!id) return;
  try { localStorage.setItem('fp-family-' + uidMine(), id); } catch (e) { }
  liveSince = Date.now() - LIVE_DAYS * DAY;
  // Metadata changes are included so the switch from the saved copy to the server is noticed
  // even when nothing changed; otherwise an empty list (such as no timers) never counts as loaded.
  const listen = (name, q) => subs.push(onSnapshot(q, { includeMetadataChanges: true }, snap => {
    const m = new Map(); snap.docs.forEach(d => m.set(d.id, { ...d.data(), id: d.id }));
    if (name === 'log' && firstLog) for (const ch of snap.docChanges()) {
      const v = ch.type === 'added' && ch.doc.data();
      if (v && v.pid && v.pid !== uidMine() && Date.now() - (+v.ts || 0) < 120000 && !ch.doc.metadata.hasPendingWrites)
        toast(`${pname(v.pid)}: ${kname(v.kid)} · ${v.name}${v.pts ? ' ' + fmtPts(v.pts) : ''}`);
    }
    if (name === 'log' && !snap.metadata.fromCache) firstLog = true;
    S[name] = m; if (!snap.metadata.fromCache) { loaded.add(name); retries = 0; } else if (m.size) loaded.add(name);
    queue();
  }, err => {
    // A listener stops for good after an error; try the family again a few times before giving up.
    if (retryT) return;
    if (fid === id && retries < 3) { retries++; retryT = setTimeout(() => { retryT = 0; if (fid === id) openFamily(id); }, 1500 * retries); }
    else fail(err);
  }));
  listen('kids', col('kids'));
  listen('items', col('items'));
  listen('timers', col('timers'));
  listen('log', query(col('log'), where('ts', '>=', liveSince), orderBy('ts', 'desc')));
  // Helpers and email-report settings are extras: if the security rules are older than
  // this version of the app they are refused, and everything else keeps working.
  for (const name of ['helpers', 'reports']) subs.push(onSnapshot(col(name), snap => {
    const m = new Map(); snap.docs.forEach(d => m.set(d.id, { ...d.data(), id: d.id })); S[name] = m; queue();
  }, err => console.warn(name + ' unavailable until the new security rules are published', err.code)));
}

/* ---------- loading older history (one-time reads) ---------- */
async function loadSince(from) {          // from = 0 loads everything
  if (olderFrom !== null && olderFrom <= from) return;
  const parts = [where('ts', '<', olderFrom ?? liveSince)];
  if (from) parts.push(where('ts', '>=', from));
  const snap = await getDocs(query(col('log'), ...parts, orderBy('ts', 'desc')));
  snap.docs.forEach(d => older.set(d.id, { ...d.data(), id: d.id }));
  olderFrom = from; if (!from) olderDone = true;
}
async function loadOlderPage() {
  const oldest = allLogs().at(-1)?.ts ?? liveSince;
  const snap = await getDocs(query(col('log'), where('ts', '<', Math.min(oldest, olderFrom ?? liveSince)), orderBy('ts', 'desc'), limit(200)));
  snap.docs.forEach(d => older.set(d.id, { ...d.data(), id: d.id }));
  if (snap.size < 200) { olderDone = true; olderFrom = 0; }
}

/* ---------- point actions ---------- */
function apply(kidIds, it, note, quiet) {
  if (!kidIds.length) return [];
  const b = writeBatch(db), made = [], starKids = [];
  for (const k of kidIds) {
    const sign = it.type === 'earn' ? 1 : it.type === 'adjust' ? (Math.sign(it.pts) || 1) : -1;
    const pts = sign * Math.abs(+it.pts || 0), mins = +it.mins || 0;
    const ref = doc(col('log'));
    b.set(ref, { kid: k, type: it.type, item: it.id || '', name: it.name, cat: it.cat || 'Other', pts, mins, note: note || '', ts: Date.now(), pid: uidMine(), ...(it.grp ? { grp: it.grp } : {}) });
    const earn = it.type === 'earn' && pts > 0 ? pts : 0;
    if (pts) b.update(doc(col('kids'), k), { bal: increment(pts), ...(earn ? { earned: increment(earn) } : {}) });
    const m = { log: ref.id, kid: k, pts, earn, timer: null };
    if (earn && Math.floor((earned(k) + earn) / perStar()) > starCount(k)) starKids.push(k);
    if (mins > 0 && (it.type === 'penalty' || it.type === 'reward')) {
      const tr = doc(col('timers'));
      b.set(tr, { kid: k, log: ref.id, name: it.name, kind: it.type, start: Date.now(), mins });
      m.timer = tr.id;
    }
    made.push(m);
  }
  commit(b);
  const p = made[0].pts;
  made.stars = starKids.length ? `${starKids.map(kname).join(' and ')} earned a golden star!` : '';
  if (!quiet) toast(`${kidIds.map(kname).join(', ')}: ${it.name}${p ? ' ' + fmtPts(p) : ''}${made.stars ? ' ★ ' + made.stars : ''}`, () => undo(made));
  if (starKids.length) celebrate(starKids);
  return made;
}
function celebrate(ks) {
  setTimeout(() => ks.forEach(k => document.querySelectorAll(`[data-starkid="${CSS.escape(k)}"] .sg`).forEach(el => { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); })), 400);
}
// Children added before stars existed: count their earned points from history once.
const backfilling = new Set();
async function backfillStars() {
  for (const k of kids()) {
    if (k.starsV || backfilling.has(k.id)) continue;
    backfilling.add(k.id);
    try {
      const snap = await getDocs(query(col('log'), where('kid', '==', k.id)));
      let n = 0; snap.forEach(d => { const l = d.data(); if (l.type === 'earn' && l.pts > 0) n += l.pts; });
      await updateDoc(doc(col('kids'), k.id), { earned: n, starsV: 1 });
    } catch (e) { console.error(e); }
  }
}
function undo(made) {
  const b = writeBatch(db);
  for (const m of made) {
    b.delete(doc(col('log'), m.log));
    if (m.pts && S.kids.has(m.kid)) b.update(doc(col('kids'), m.kid), { bal: increment(-m.pts), ...(m.earn ? { earned: increment(-m.earn) } : {}) });
    if (m.timer) b.delete(doc(col('timers'), m.timer));
  }
  commit(b);
}
function deleteEntry(l) {
  const b = writeBatch(db);
  b.delete(doc(col('log'), l.id));
  if (l.pts && S.kids.has(l.kid)) b.update(doc(col('kids'), l.kid), { bal: increment(-l.pts), ...(l.type === 'earn' && l.pts > 0 ? { earned: increment(-l.pts) } : {}) });
  for (const t of S.timers.values()) if (t.log === l.id) b.delete(doc(col('timers'), t.id));
  older.delete(l.id);
  commit(b);
}

/* ---------- rendering ---------- */
let qd = 0;
function queue() { if (!qd) { qd = 1; requestAnimationFrame(() => { qd = 0; render(); }); } }
function render() {
  const gate = ui.gate;
  GATES.forEach(g => $('#v-' + g).hidden = gate !== g);
  const inApp = !gate;
  $('#nav').hidden = !inApp;
  $('#famBtn').hidden = !inApp;
  if (inApp) {
    $('#famBtn').textContent = fam?.name || 'Family';
    $('#famBtn').setAttribute('aria-label', fams.length + helps.length > 1 ? 'Switch family' : 'Family settings');
    // Teachers and helpers see only the board.
    document.querySelectorAll('#nav a').forEach(a => a.hidden = isHelper() && a.dataset.v !== 'home');
    if (isHelper() && ui.view !== 'home') { ui.view = 'home'; ui.kid = null; }
  }
  $('#sync').innerHTML = inApp ? (navigator.onLine === false ? 'Offline: changes will sync later' : '<span class="live"></span>Live') : '';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.v === ui.view));
  if (!inApp) { VIEWS.forEach(v => $('#v-' + v).hidden = true); $('#v-kid').hidden = true; return; }
  if (ui.kid && !S.kids.has(ui.kid) && ready()) ui.kid = null;
  const showKid = ui.view === 'home' && ui.kid;
  $('#v-home').hidden = ui.view !== 'home' || !!showKid;
  $('#v-kid').hidden = !showKid;
  VIEWS.slice(1).forEach(v => $('#v-' + v).hidden = ui.view !== v);
  if (showKid) renderKid(); else if (ui.view === 'home') renderBoard();
  else ({ history: renderHistory, report: renderReport, setup: renderSetup })[ui.view]();
  if ($('#gsheet').open) drawGroup();
  if (ready() && me && !isHelper()) backfillStars();
  if (ready() && !isHelper()) maybeWelcome();
  tick();
}

function timerHTML(t) {
  return `<div class="timer ${t.kind === 'reward' ? 'reward' : ''}" data-end="${tEnd(t)}" data-ms="${(+t.mins || 0) * 60000}">
    <div class="tb"><span>${t.kind === 'reward' ? 'Enjoying: ' : ''}${esc(t.name)}</span><b class="tleft"></b></div><i><u></u></i>
    <div class="tbtn"><button type="button" data-tadd="${esc(t.id)}">+5 min</button><button type="button" data-tend="${esc(t.id)}">End</button></div></div>`;
}
function nextGoal(k, b) {
  const r = items('reward').filter(i => forKid(i, k) && +i.pts > 0);
  const next = r.filter(i => i.pts > b).sort((a, c) => a.pts - c.pts)[0];
  if (next) return `<div class="goal"><b>${next.pts - b}</b> more for <b>${esc(next.name)}</b><i><u style="width:${Math.max(0, Math.min(100, b / next.pts * 100))}%"></u></i></div>`;
  const best = r.sort((a, c) => c.pts - a.pts)[0];
  return best ? `<div class="goal">Can redeem anything on the reward menu, up to <b>${esc(best.name)}</b></div>` : '';
}
function renderBoard() {
  const K = kids(), el = $('#board');
  if (isHelper()) return renderHelperBoard(K, el);
  $('#helperBox').innerHTML = $('#helperTop').innerHTML = '';
  if (!K.length) {
    el.innerHTML = `<div class="empty" style="grid-column:1/-1">${ready() ? `<h2>Let's set up ${esc(fam?.name || 'your family')}</h2>
      <p class="mute">Add each child, then load a starter menu of chores, behaviors, penalties and rewards. You can change every item later.</p>
      <div class="ctl" style="justify-content:center"><button class="primary" type="button" data-edit-kid="">Add a child</button>${menuSize() ? '' : '<button type="button" data-starter>Load starter menu</button>'}</div>` : '<h2>Loading your family…</h2>'}</div>`;
    return;
  }
  el.innerHTML = K.map(k => {
    const b = bal(k.id), t = todayNet(k.id), id = esc(k.id);
    return `<article class="kid" style="--c:${okColor(k.color)}">
      <div class="kh" data-open="${id}" role="button" tabindex="0" aria-label="Open ${esc(k.name)}'s page">${avHTML(k)}
        <div><h3>${esc(k.name)}</h3><p class="mute">${kidAge(k) != null ? `Age ${kidAge(k)} · ` : ''}Today <b class="up">+${t.up}</b> <b class="dn">−${t.dn}</b></p></div>
        <div class="bal"><strong class="num">${b}</strong><span>points</span>${moneyTag(b)}</div></div>
      <div class="kb" data-starkid="${id}">${starsHTML(k.id)}${kidTimers(k.id).map(timerHTML).join('')}${nextGoal(k.id, b)}${teacherLine(k.id)}
      ${groupBtns(k.id)}
      <div class="acts">
        <button class="e" type="button" data-sheet="earn" data-k="${id}">+ Earn</button><button class="d" type="button" data-sheet="deduct" data-k="${id}">− Deduct</button>
        <button type="button" data-sheet="penalty" data-k="${id}">Penalty</button><button type="button" data-sheet="reward" data-k="${id}">Redeem</button></div>
      </div></article>`;
  }).join('');
}

function teacherLine(k) {
  const t = teacherToday(k);
  if (!t.up && !t.dn) return '';
  return `<button type="button" class="tline" data-tview="${esc(k)}"><span>🍎 From teachers today</span><b class="up">+${t.up}</b><b class="dn">−${t.dn}</b><span class="go">See</span></button>`;
}
function groupBtns(k) {
  const G = boardGroups().filter(g => forKid(g, k) && gActs(g).length);
  if (!G.length) return '';
  return `<div class="grps">${G.map(g => { const n = groupToday(k, g.id); return `<button type="button" data-group="${esc(g.id)}" data-k="${esc(k)}">${esc(g.name)}${n ? ` <b class="${n > 0 ? 'gup' : 'dn'}">${fmtPts(n)}</b>` : ''}</button>`; }).join('')}</div>`;
}

// The board a teacher or helper sees: only their children and groups, and only their own points.
function renderHelperBoard(K, el) {
  const h = myHelp();
  const intro = `<div class="hbox"><p>You're helping <b>${esc(h?.familyName || 'a family')}</b>${h?.label ? ` as <b>${esc(h.label)}</b>` : ''}. Tap a group on a child's card to give or take away points. You see only the children and groups a parent shared with you, plus any groups you make yourself below.</p></div>`;
  if (!K.length) {
    el.innerHTML = `<div class="empty" style="grid-column:1/-1">${ready() ? '<h2>Nothing shared with you yet</h2><p class="mute">Ask a parent to choose which children and activity groups you can use.</p>' : '<h2>Loading…</h2>'}</div>`;
  } else el.innerHTML = K.map(k => {
    const t = todayNet(k.id), id = esc(k.id);
    const btns = groupBtns(k.id);
    return `<article class="kid" style="--c:${okColor(k.color)}">
      <div class="kh">${avHTML(k)}<div><h3>${esc(k.name)}</h3><p class="mute">${kidAge(k) != null ? `Age ${kidAge(k)} · ` : ''}From you today <b class="up">+${t.up}</b> <b class="dn">−${t.dn}</b></p></div></div>
      <div class="kb">${btns || '<p class="mute">No activity groups for this child yet.</p>'}</div></article>`;
  }).join('');
  const mine = [...S.log.values()].sort((a, b) => b.ts - a.ts).slice(0, 40);
  $('#helperTop').innerHTML = intro;
  const own = groups().filter(mineGroup);
  $('#helperBox').innerHTML = `<div class="box" style="margin-bottom:20px"><h3>Your own rewards and penalties</h3>
    <p class="mute small">Make your own activity groups, for example Classroom or Homework. Add green activities that give points and red ones that take points away, and change or remove them whenever you like. The parents can see these groups and every point you give.</p>
    <div class="list">${own.map(g => { const A = gActs(g), pos = A.filter(a => a.pts > 0).length; return `<div class="row"><div class="grow"><b>${esc(g.name)}</b><small><span class="gup">${pos} positive</span> · <span class="dn">${A.length - pos} negative</span> · ${Array.isArray(g.kids) && g.kids.length ? esc(g.kids.map(kname).join(', ')) : 'all your children'}</small></div><button type="button" data-edit-group="${esc(g.id)}">Edit</button></div>`; }).join('') || '<p class="mute small">You have not made any yet.</p>'}</div>
    <div class="ctl"><button type="button" class="primary" data-edit-group="" ${K.length ? '' : 'disabled'}>Make a new group</button></div></div>
    <h2>Your recent points</h2><div class="list">${mine.map(l => logRow(l, true)).join('') || '<p class="mute">Nothing yet.</p>'}</div>
    <div class="box" style="margin-top:20px"><h3>Your account</h3><p class="mute small">Signed in as ${esc(me?.displayName || 'helper')} (${esc(me?.email || '')}). Karrotz version ${VERSION}.</p>
    <div class="ctl"><button type="button" data-helper-leave>Stop helping this family</button><button type="button" id="hRename">Change your name</button><button type="button" data-signout>Sign out</button><button type="button" class="danger" data-delete-me>Delete account</button></div>
    <p class="mute small">Want your own family board too? <button type="button" class="link" data-new-fam>Start a family</button></p></div>`;
}

function renderKid() {
  const k = S.kids.get(ui.kid); if (!k) return;
  const b = bal(k.id);
  const earnRows = items('earn').filter(i => forKid(i, k.id)).map(i => {
    const n = usedToday(k.id, i.id), lim = +i.limit || 0, full = lim && n >= lim;
    return `<div class="row"><div class="grow"><b>${esc(i.name)}</b><small>${esc(i.cat)}${lim ? ` · ${n}/${lim} today` : n ? ` · ${n} today` : ''}</small></div><span class="pts up">+${clampN(i.pts, 1e5)}</span>
    <button type="button" class="primary" data-do="${esc(i.id)}" ${full ? 'disabled' : ''}>${full ? 'Limit reached today' : 'Award'}</button></div>`;
  }).join('');
  const rewRows = items('reward').filter(i => forKid(i, k.id)).map(i => {
    const c = clampN(i.pts, 1e5), can = b >= c;
    return `<div class="row"><div class="grow"><b>${esc(i.name)}</b><small>${money(c) ? esc(money(c)) + ' · ' : ''}${+i.mins ? i.mins + ' minutes · ' : ''}${can ? 'Has enough points' : (c - b) + ' more points'}</small><div class="bar"><i><u style="width:${c ? Math.min(100, Math.max(0, b / c * 100)) : 100}%"></u></i></div></div><span class="pts">${c}</span>
    <button type="button" data-do="${esc(i.id)}" ${!can ? 'disabled' : ''}>Redeem</button></div>`;
  }).join('');
  const recent = allLogs().filter(l => l.kid === k.id).slice(0, 8);
  $('#v-kid').innerHTML = `<div class="ctl" style="margin-top:18px"><button type="button" data-back>← All children</button></div>
   <div class="hero" style="--c:${okColor(k.color)}">${avHTML(k)}<h2>${esc(k.name)}${kidAge(k) != null ? ` <small class="mute" style="font-size:16px">age ${kidAge(k)}</small>` : ''}</h2><div class="bal"><strong class="num">${b}</strong><span>points</span>${moneyTag(b)}</div></div>
   <div data-starkid="${esc(k.id)}" style="margin-top:12px">${starsHTML(k.id, true)}</div>
   <div class="list" style="margin-top:12px">${kidTimers(k.id).map(timerHTML).join('')}</div>
   ${groupBtns(k.id) ? `<h2>Activity groups</h2>${groupBtns(k.id)}` : ''}
   <div class="grid2"><div><h2>Earn</h2><div class="list">${earnRows || '<p class="mute">Nothing on the menu yet.</p>'}</div></div>
   <div><h2>Reward shop</h2><div class="list">${rewRows || '<p class="mute">No rewards yet.</p>'}</div>
   <h2>Lately</h2><div class="list">${recent.map(l => logRow(l, false)).join('') || '<p class="mute">Nothing yet.</p>'}</div></div></div>`;
}

function logRow(l, full) {
  return `<div class="row${byTeacher(l) ? ' tchr' : ''}"><div class="grow"><b>${esc(l.name)}</b><small>${full ? `<span class="dot" style="--c:${okColor(S.kids.get(l.kid)?.color)}"></span>${esc(kname(l.kid))} · ` : ''}${esc(KINDS[l.type] || '')}${l.cat && l.type !== 'reward' && l.type !== 'adjust' ? ' · ' + esc(l.cat) : ''}${+l.mins ? ' · ' + (+l.mins) + ' min' : ''} · ${new Date(l.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${l.pid ? ' · by ' + esc(pname(l.pid)) : ''}${l.note ? ' · “' + esc(l.note) + '”' : ''}</small></div>
    <span class="pts ${l.pts > 0 ? 'up' : l.pts < 0 ? 'dn' : ''}">${l.pts ? fmtPts(l.pts) : '·'}</span>${full ? `<button type="button" class="x" data-dellog="${esc(l.id)}" aria-label="Delete this entry">×</button>` : ''}</div>`;
}

const histRows = () => {
  const k = $('#hKid').value, t = $('#hType').value, w = $('#hBy').value;
  const okBy = l => !w || (w === 'p' ? !byTeacher(l) : w === 't' ? byTeacher(l) : l.pid === w);
  return allLogs().filter(l => (!k || l.kid === k) && (!t || l.type === t) && okBy(l));
};
function renderHistory() {
  const sel = $('#hKid'), cur = sel.value, K = kids(), sig = K.map(k => k.id + k.name).join();
  if (sel.dataset.sig !== sig && document.activeElement !== sel) { sel.innerHTML = '<option value="">Everyone</option>' + K.map(k => `<option value="${esc(k.id)}">${esc(k.name)}</option>`).join(''); sel.value = K.some(k => k.id === cur) ? cur : ''; sel.dataset.sig = sig; }
  const by = $('#hBy'), bcur = by.value, H = [...S.helpers.values()], bsig = H.map(h => h.id + h.name).join();
  if (by.dataset.sig !== bsig && document.activeElement !== by) { by.innerHTML = '<option value="">Anyone</option><option value="p">Parents</option><option value="t">Teachers and helpers</option>' + H.map(h => `<option value="${esc(h.id)}">${esc(h.name || 'Helper')}</option>`).join(''); by.value = [...by.options].some(o => o.value === bcur) ? bcur : ''; by.dataset.sig = bsig; }
  const R = histRows(), shown = R.slice(0, ui.hMore); let last = '', h = '';
  for (const l of shown) { const d = dk(l.ts); if (d !== last) { last = d; h += `<p class="day">${new Date(l.ts).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</p>`; } h += logRow(l, true); }
  const more = R.length > shown.length ? `Show more (${R.length - shown.length})` : olderDone ? '' : 'Load older entries';
  $('#hList').innerHTML = (h ? `<div class="list">${h}</div>` : `<p class="mute">No entries in the last ${LIVE_DAYS} days.</p>`) + (more ? `<div class="ctl"><button type="button" data-more>${more}</button></div>` : '');
}

// Per teacher: points given and taken in the period.
function teacherSum(L) {
  const by = {};
  for (const l of L) if (byTeacher(l) && (l.type === 'earn' || l.type === 'deduct')) { const o = by[l.pid] = by[l.pid] || [0, 0]; if (l.pts > 0) o[0] += l.pts; else o[1] -= l.pts; }
  const E = Object.entries(by);
  return E.length ? `<p class="tsum">🍎 <b>From teachers:</b> ${E.map(([id, [u, d]]) => `${esc(pname(id))} <b class="up">+${u}</b> <b class="dn">−${d}</b>`).join(' · ')}</p>` : '';
}
let reportBusy = false;
function renderReport() {
  document.querySelectorAll('#rPeriod button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.p === ui.period));
  const since = ui.period ? Date.now() - ui.period * DAY : 0;
  const K = kids();
  if (!K.length) { $('#rBody').innerHTML = '<p class="mute">Add children in Setup to see reports.</p>'; return; }
  if (since < liveSince && (olderFrom === null || olderFrom > since)) {
    $('#rBody').innerHTML = '<p class="mute">Loading older history…</p>';
    if (!reportBusy) { reportBusy = true; loadSince(since).catch(fail).finally(() => { reportBusy = false; queue(); }); }
    return;
  }
  $('#rBody').innerHTML = K.map(k => {
    const L = allLogs().filter(l => l.kid === k.id && l.ts >= since);
    let up = 0, dn = 0, pos = 0, neg = 0, mins = 0; const cat = {}, top = {}, bad = {};
    for (const l of L) {
      if (l.type === 'penalty') mins += +l.mins || 0;
      if (l.type === 'reward' || l.type === 'adjust') continue;
      const c = String(l.cat || 'Other'); cat[c] = cat[c] || [0, 0];
      if (l.type === 'earn') { up += Math.max(0, l.pts); pos++; cat[c][1] += Math.max(0, l.pts); top[l.name] = (top[l.name] || 0) + 1; }
      else { dn -= Math.min(0, l.pts); neg++; cat[c][0] += -Math.min(0, l.pts); bad[l.name] = (bad[l.name] || 0) + 1; }
    }
    const spent = -L.filter(l => l.type === 'reward').reduce((s, l) => s + l.pts, 0);
    const mx = Math.max(1, ...Object.values(cat).flat());
    const ratio = neg ? (pos / neg).toFixed(1).replace(/\.0$/, '') : null;
    const tops = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, c]) => `${esc(n)} (${c})`).join(', ') || 'none';
    return `<div class="box" style="--c:${okColor(k.color)}"><h3><span class="dot"></span>${esc(k.name)}</h3>
      ${money(1) ? `<p class="mute small" style="margin:-4px 0 8px">Balance ${bal(k.id)} points, worth ${esc(money(bal(k.id)))}. In this period: earned ${esc(money(up))}, lost ${esc(money(dn))}.</p>` : ''}
      <div class="stats"><div><strong class="up">${up ? '+' + up : 0}</strong><span>earned</span></div><div><strong class="dn">${dn ? '−' + dn : 0}</strong><span>deducted</span></div><div><strong>${spent}</strong><span>spent on rewards</span></div><div><strong>${mins}</strong><span>penalty minutes</span></div></div>
      <div class="cat mute" style="font-weight:800"><span></span><span class="l">Deducted</span><span>Earned</span></div>
      ${[...CATS.filter(c => cat[c]), ...Object.keys(cat).filter(c => !CATS.includes(c)).sort()].map(c => `<div class="cat"><span>${esc(c)}</span><span class="l"><i style="width:${cat[c][0] / mx * 100}%"></i></span><span class="r"><i style="width:${cat[c][1] / mx * 100}%"></i></span></div><div class="cat mute" style="margin-top:-6px"><span></span><span class="l">${cat[c][0] ? '−' + cat[c][0] : ''}</span><span>${cat[c][1] ? '+' + cat[c][1] : ''}</span></div>`).join('') || '<p class="mute">No activity in this period.</p>'}
      ${teacherSum(L)}
      <p style="margin-top:8px"><b>Most often earned:</b> ${tops(top)}</p><p><b>Most often lost:</b> ${tops(bad)}</p>
      <p class="tip">${pos + neg ? `<b>${pos}</b> positive moments and <b>${neg}</b> corrections${ratio ? ` — about <b>${ratio} to 1</b>` : ''}. ` : ''}Many parenting programs suggest aiming for at least 4 or 5 positives for every correction.</p></div>`;
  }).join('');
}

function renderSetup() {
  $('#sKids').innerHTML = kids().map(k => `<div class="row" style="--c:${okColor(k.color)}"><span class="dot"></span><div class="grow"><b>${esc(k.name)}</b><small>${bal(k.id)} points · ★ ${starCount(k.id)}${money(bal(k.id)) ? ' · ' + esc(money(bal(k.id))) : ''}</small></div><button type="button" data-edit-kid="${esc(k.id)}">Edit</button></div>`).join('') || '<p class="mute">No children yet.</p>';
  const owner = fam?.owner === uidMine();
  $('#sParents').innerHTML = (fam?.members || []).map(id => `<div class="row"><div class="grow"><b>${esc(fam.names?.[id] || 'A parent')}</b><small>${id === uidMine() ? 'You' : 'Parent'}${id === fam.owner ? ' · family owner' : ''}</small></div>${owner && id !== uidMine() ? `<button type="button" class="danger" data-rmparent="${esc(id)}">Remove</button>` : ''}</div>`).join('');
  document.querySelectorAll('#sTabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === ui.tab));
  $('#sHint').textContent = { earn: 'Things children earn points for. A daily limit stops the same job being counted too often.', deduct: 'Point deductions for behavior you want less of.', penalty: 'Timed consequences. A countdown starts when you give one; points are optional.', reward: 'What points buy. Give a reward minutes to start a timer when it is redeemed, such as 30 minutes of tablet time.' }[ui.tab];
  const I = items(ui.tab); let last = '';
  $('#sItems').innerHTML = I.map(i => {
    const g = i.cat !== last && ui.tab !== 'reward' ? (last = i.cat, `<p class="grp">${esc(i.cat)}</p>`) : '';
    const who = Array.isArray(i.kids) && i.kids.length ? i.kids.map(k => esc(kname(k))).join(', ') : 'Everyone';
    return g + `<div class="row"><div class="grow"><b>${esc(i.name)}</b><small>${who}${+i.mins ? ' · ' + (+i.mins) + ' min' : ''}${+i.limit ? ' · up to ' + (+i.limit) + '× a day' : ''}</small></div><span class="pts ${ui.tab === 'earn' ? 'up' : ui.tab === 'reward' ? '' : 'dn'}">${ui.tab === 'earn' ? '+' : ui.tab === 'reward' ? '' : (+i.pts ? '−' : '')}${clampN(i.pts, 1e5)}</span><button type="button" data-edit-item="${esc(i.id)}">Edit</button></div>`;
  }).join('') || '<p class="mute">Nothing here yet.</p>';
  $('#starter').hidden = !!menuSize(); $('#starter').disabled = !ready();
  const gName = id => S.items.get(id)?.name, kName = id => S.kids.get(id)?.name;
  $('#sHelpers').innerHTML = [...S.helpers.values()].sort((a, b) => (a.added || 0) - (b.added || 0)).map(h => {
    const ks = (h.kids || []).map(kName).filter(Boolean), gs2 = [...(h.groups || []).map(gName), ...teacherGroups().filter(g => g.by === h.id).map(g => g.name + ' (their own)')].filter(Boolean);
    return `<div class="row"><div class="grow"><b>${esc(h.name || 'Helper')}</b><small>${esc(h.label || '')}${h.label ? ' · ' : ''}${ks.length ? esc(ks.join(', ')) : 'no children'} · ${gs2.length ? esc(gs2.join(', ')) : 'no groups'}</small></div><button type="button" data-edit-helper="${esc(h.id)}">Edit</button></div>`;
  }).join('') || '<p class="mute small">No teachers or helpers yet.</p>';
  const TG = teacherGroups();
  $('#sTGroups').innerHTML = TG.length ? `<p class="grp">Made by teachers and helpers</p>` + TG.map(g => {
    const A = gActs(g), pos = A.filter(a => a.pts > 0).length;
    return `<div class="row tchr"><div class="grow"><b>${esc(g.name)}</b><small>By ${esc(pname(g.by))} · <span class="gup">${pos} positive</span> · <span class="dn">${A.length - pos} negative</span></small></div><button type="button" data-edit-group="${esc(g.id)}">View</button></div>`;
  }).join('') : '';
  const G = boardGroups();
  $('#sGroups').innerHTML = G.map((g, i) => {
    const A = gActs(g), pos = A.filter(a => a.pts > 0).length, neg = A.length - pos;
    const who = Array.isArray(g.kids) && g.kids.length ? g.kids.map(k => esc(kname(k))).join(', ') : 'Everyone';
    return `<div class="row"><div class="grow"><b>${esc(g.name)}</b><small>${who} · <span class="gup">${pos} positive</span> · <span class="dn">${neg} negative</span></small></div>
      <button type="button" class="x" data-gmove="${esc(g.id)}" data-dir="-1" ${i ? '' : 'disabled'} aria-label="Move ${esc(g.name)} up">↑</button><button type="button" class="x" data-gmove="${esc(g.id)}" data-dir="1" ${i < G.length - 1 ? '' : 'disabled'} aria-label="Move ${esc(g.name)} down">↓</button>
      <button type="button" data-edit-group="${esc(g.id)}">Edit</button></div>`;
  }).join('') || '<p class="mute">No groups yet. Tap Add a group to start from blank or pick ready-made groups from the library.</p>';
  $('#starterGroups').disabled = !ready();
  const st = settings(), cs = $('#vCur');
  if (!cs.options.length) cs.innerHTML = CURRENCIES.map(c => `<option>${c}</option>`).join('');
  if (!$('#starForm').contains(document.activeElement)) $('#vStar').value = perStar();
  if (!$('#valForm').contains(document.activeElement)) { cs.value = okCur(st.cur); $('#vPer').value = +st.per > 0 ? +st.per : ''; }
  valPreview();
  $('#deleteFam').hidden = !owner && (fam?.members || []).length > 1;
  $('#acctInfo').textContent = (me ? `Signed in as ${me.displayName || 'parent'} (${me.email}). ` : '') + `Karrotz version ${VERSION}.`;
}

function tick() {
  const now = Date.now();
  document.querySelectorAll('.timer[data-end]').forEach(el => {
    const left = +el.dataset.end - now, ms = +el.dataset.ms || 1, b = el.querySelector('.tleft'), u = el.querySelector('u');
    if (left <= 0) { el.classList.add('done'); b.textContent = 'Done!'; u.style.width = '100%'; const x = el.querySelector('[data-tend]'); if (x) x.textContent = 'Clear'; }
    else {
      el.classList.remove('done'); const s = Math.ceil(left / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
      b.textContent = (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0') + ' left'; u.style.width = Math.min(100, (1 - left / ms) * 100) + '%';
    }
  });
}
setInterval(tick, 1000);
addEventListener('online', queue); addEventListener('offline', queue);

/* ---------- dialogs ---------- */
function ask(msg, yes = 'Yes', danger) {
  return new Promise(res => {
    const d = $('#ask');
    d.innerHTML = `<div class="db"><p style="font-weight:700">${esc(msg)}</p></div><div class="df"><button type="button" data-a="0">Cancel</button><button type="button" class="${danger ? 'danger' : 'primary'}" data-a="1">${esc(yes)}</button></div>`;
    d.onclick = e => { const b = e.target.closest('[data-a]'); if (b) { d.close(); res(b.dataset.a === '1'); } };
    d.oncancel = () => res(false); d.showModal();
  });
}
// A small form dialog. fields: [{id,label,type,value,max}]; resolves to {id: value} or null.
function form(title, fields, okText = 'Save', note = '') {
  return new Promise(res => {
    const d = $('#ask');
    d.innerHTML = `<form id="qf"><div class="dh"><h2>${esc(title)}</h2><button type="button" class="x" data-c aria-label="Close">×</button></div>
      <div class="db">${note ? `<p class="mute">${esc(note)}</p>` : ''}${fields.map(f => `<label>${esc(f.label)}<input id="q-${f.id}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" maxlength="${f.max || 60}" ${f.auto ? `autocomplete="${f.auto}"` : ''} required></label>`).join('')}<p class="err" id="qErr"></p></div>
      <div class="df"><button type="submit" class="primary">${esc(okText)}</button></div></form>`;
    d.onclick = e => { if (e.target.closest('[data-c]')) { d.close(); res(null); } };
    d.oncancel = () => res(null);
    d.querySelector('form').onsubmit = e => { e.preventDefault(); const out = {}; fields.forEach(f => out[f.id] = $('#q-' + f.id).value.trim()); d.close(); res(out); };
    d.showModal();
  });
}

let sheet = { type: 'earn', kids: new Set() };
function openSheet(type, k) { sheet = { type, kids: new Set([k]) }; drawSheet(); const d = $('#sheet'); if (!d.open) d.showModal(); }
function drawSheet() {
  const t = sheet.type, K = kids();
  const title = { earn: 'Earn points', deduct: 'Deduct points', penalty: 'Timed penalty', reward: 'Redeem a reward' }[t];
  const sel = [...sheet.kids].filter(k => S.kids.has(k));
  let last = '', rows = '';
  for (const i of items(t).filter(i => sel.some(k => forKid(i, k)))) {
    if (t !== 'reward' && i.cat !== last) { last = i.cat; rows += `<p class="grp">${esc(i.cat)}</p>`; }
    const p = clampN(i.pts, 1e5), sub = []; let dis = false;
    if (+i.mins) sub.push(i.mins + ' min timer');
    if (+i.limit) sub.push(sel.map(k => `${sel.length > 1 ? esc(kname(k)) + ' ' : ''}${usedToday(k, i.id)}/${i.limit} today`).join(', '));
    if (t === 'reward') { if (money(p)) sub.push(money(p)); const b = bal(sel[0]); if (b < p) { dis = true; sub.push(`needs ${p - b} more`); } }
    rows += `<button type="button" class="it" data-apply="${esc(i.id)}" ${dis ? 'disabled' : ''}><span class="grow">${esc(i.name)}${sub.length ? `<small>${sub.join(' · ')}</small>` : ''}</span><span class="pts ${t === 'earn' ? 'up' : t === 'reward' ? '' : 'dn'}">${t === 'earn' ? '+' : t === 'reward' ? '' : p ? '−' : ''}${p || ''}</span></button>`;
  }
  $('#sheet').innerHTML = `<div class="dh"><h2>${title}</h2><button type="button" class="x" data-close aria-label="Close">×</button></div>
   <div class="db">${t === 'reward' ? '' : '<p class="mute small">Choose one or more children</p>'}<div class="chips">${K.map(k => `<button type="button" class="chip" style="--c:${okColor(k.color)}" data-chip="${esc(k.id)}" aria-pressed="${sheet.kids.has(k.id)}">${esc(k.name)}${t === 'reward' ? ' · ' + bal(k.id) : ''}</button>`).join('')}</div>
   <div class="list">${sel.length ? (rows || '<p class="mute">Nothing on this menu yet. Add items in Setup.</p>') : '<p class="mute">Pick a child first.</p>'}</div>
   ${t === 'reward' && money(1) && sel.length ? `<details><summary>Pay out in money</summary><div class="db" style="padding:8px 0 0">
     <p class="mute small">Swap points for money: the points come off ${esc(kname(sel[0]))}'s balance and History shows the amount paid.</p>
     <div class="f2"><label>Points to pay out<input id="cashPts" type="number" inputmode="numeric" min="1" max="${Math.max(0, bal(sel[0]))}" value="${Math.max(0, bal(sel[0]))}"></label>
     <p class="pts" id="cashAmt" style="align-self:end;margin:0 0 8px">${esc(money(Math.max(0, bal(sel[0]))))}</p></div>
     <button type="button" class="primary" data-cash ${bal(sel[0]) > 0 ? '' : 'disabled'}>Pay out</button></div></details>` : ''}
   ${t === 'reward' ? '' : `<details><summary>Something else</summary><div class="db" style="padding:8px 0 0">
     <div class="f2"><label>What happened<input id="cName" maxlength="80" placeholder="${t === 'earn' ? 'Helped carry groceries' : t === 'deduct' ? 'Slammed a door' : 'Quiet time'}"></label>
     <label>Points<input id="cPts" type="number" inputmode="numeric" min="0" max="1000" value="${t === 'penalty' ? 0 : 5}"></label>
     ${t === 'penalty' ? '<label>Minutes<input id="cMins" type="number" inputmode="numeric" min="1" max="1440" value="10"></label>' : ''}</div>
     <label>Note (optional)<input id="cNote" maxlength="140"></label>
     <button type="button" class="primary" data-custom ${sel.length ? '' : 'disabled'}>Apply</button></div></details>`}
   </div>`;
}
$('#sheet').addEventListener('input', e => { if (e.target.id === 'cashPts') $('#cashAmt').textContent = money(clampN(e.target.value, 1e5)); });
$('#sheet').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.close !== undefined) { $('#sheet').close(); return; }
  if (b.dataset.chip) { const k = b.dataset.chip; if (sheet.type === 'reward') sheet.kids = new Set([k]); else sheet.kids.has(k) ? sheet.kids.delete(k) : sheet.kids.add(k); drawSheet(); return; }
  const sel = [...sheet.kids].filter(k => S.kids.has(k)); if (!sel.length) return;
  if (b.dataset.apply) { const it = S.items.get(b.dataset.apply); if (!it) return; apply(sel.filter(k => forKid(it, k)), it, ''); $('#sheet').close(); return; }
  if (b.dataset.cash !== undefined) {
    const k = sel[0], p = Math.min(Math.max(0, bal(k)), clampN($('#cashPts').value, 1e5));
    if (!p) return;
    apply([k], { type: 'reward', name: 'Paid out ' + money(p), cat: 'Other', pts: p }, '');
    $('#sheet').close(); return;
  }
  if (b.dataset.custom !== undefined) {
    const name = $('#cName').value.trim().slice(0, 80) || { earn: 'Bonus points', deduct: 'Point deduction', penalty: 'Time-out' }[sheet.type];
    const mins = sheet.type === 'penalty' ? Math.max(1, clampN($('#cMins')?.value, 1440)) : 0;
    apply(sel, { type: sheet.type, name, cat: 'Other', pts: clampN($('#cPts').value, 1000), mins }, $('#cNote').value.trim().slice(0, 140));
    $('#sheet').close();
  }
});

/* ---------- activity groups ---------- */
let gs = { gid: null, kids: new Set(), last: null };
function openGroup(gid, k) {
  gs = { gid, kids: new Set(k ? [k] : []), last: null };
  drawGroup(); const d = $('#gsheet'); if (!d.open) d.showModal();
}
function drawGroup() {
  const d = $('#gsheet'), G = boardGroups().filter(g => gActs(g).length), K = kids();
  let g = S.items.get(gs.gid);
  if (!g || g.type !== 'group') { if (d.open) d.close(); return; }
  const sel = [...gs.kids].filter(k => S.kids.has(k) && forKid(g, k));
  const A = gActs(g), pos = A.filter(a => a.pts > 0), neg = A.filter(a => a.pts < 0);
  const count = a => sel.reduce((n, k) => n + usedToday(k, a.id), 0);
  const btn = a => { const n = count(a); return `<button type="button" class="ga ${a.pts > 0 ? 'pos' : 'neg'}" data-act="${esc(a.id)}" ${sel.length ? '' : 'disabled'}><span class="grow">${esc(a.name)}${n ? `<small>${n}× today</small>` : ''}</span><span class="pts">${fmtPts(clampN(Math.abs(a.pts), 1e4) * Math.sign(a.pts))}</span></button>`; };
  const last = gs.last;
  d.innerHTML = `<div class="dh"><h2>${esc(g.name)}</h2><button type="button" class="x" data-gclose aria-label="Close">×</button></div>
   <div class="db">
   ${G.length > 1 ? `<div class="seg">${G.map(x => `<button type="button" data-gtab="${esc(x.id)}" aria-pressed="${x.id === g.id}">${esc(x.name)}</button>`).join('')}</div>` : ''}
   <p class="mute small">Choose one or more children, then tap what happened. Green adds points, red takes them away.</p>
   <div class="chips">${K.filter(k => forKid(g, k.id)).map(k => { const n = groupToday(k.id, g.id); return `<button type="button" class="chip" style="--c:${okColor(k.color)}" data-gchip="${esc(k.id)}" aria-pressed="${gs.kids.has(k.id)}">${esc(k.name)}${isHelper() ? '' : ' · ' + bal(k.id)}${n ? ` (${fmtPts(n)} today)` : ''}</button>`; }).join('')}</div>
   ${last ? `<div class="glast"><span>${esc(last.text)}</span><button type="button" data-gundo>Undo</button></div>` : ''}
   ${pos.length ? `<p class="grp gup">Positive</p><div class="gacts">${pos.map(btn).join('')}</div>` : ''}
   ${neg.length ? `<p class="grp dn">Negative</p><div class="gacts">${neg.map(btn).join('')}</div>` : ''}
   ${sel.length ? '' : '<p class="mute">Pick a child first.</p>'}
   </div><div class="df">${isHelper() && !mineGroup(g) ? '' : `<button type="button" data-gedit="${esc(g.id)}">Edit this group</button>`}<button type="button" class="primary" data-gclose>Done</button></div>`;
}
$('#gsheet').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const D = b.dataset, d = $('#gsheet');
  if (D.gclose !== undefined) d.close();
  else if (D.gtab) { gs.gid = D.gtab; gs.last = null; drawGroup(); }
  else if (D.gchip) { gs.kids.has(D.gchip) ? gs.kids.delete(D.gchip) : gs.kids.add(D.gchip); drawGroup(); }
  else if (D.gedit) { d.close(); editGroup(D.gedit); }
  else if (D.gundo !== undefined) { if (gs.last) { undo(gs.last.made); gs.last = null; drawGroup(); } }
  else if (D.act) {
    const g = S.items.get(gs.gid), a = gActs(g).find(x => x.id === D.act); if (!a) return;
    const sel = [...gs.kids].filter(k => S.kids.has(k) && forKid(g, k)); if (!sel.length) return;
    const pts = clampN(Math.abs(a.pts), 1e4);
    const made = apply(sel, { type: a.pts > 0 ? 'earn' : 'deduct', id: a.id, name: a.name, cat: g.name, pts, grp: g.id }, '', true);
    gs.last = { made, text: `${sel.map(kname).join(', ')}: ${a.name} ${fmtPts(pts * Math.sign(a.pts))}${made.stars ? ' ★ ' + made.stars : ''}` };
    b.classList.add('pop'); setTimeout(drawGroup, 160);
  }
});

function editGroup(id) {
  const g = id ? S.items.get(id) : null, K = kids(), d = $('#edit');
  let rows = g ? gActs(g).map(a => ({ ...a })) : [{ id: actId(), name: '', pts: 2 }, { id: actId(), name: '', pts: -2 }];
  const read = () => d.querySelectorAll('.gr').forEach((r, i) => { rows[i].name = r.querySelector('[data-n]').value; rows[i].pts = (r.querySelector('[data-s]').dataset.s === '1' ? 1 : -1) * Math.max(1, clampN(r.querySelector('[data-p]').value, 1e4)); });
  const drawRows = () => {
    d.querySelector('#gRows').innerHTML = rows.map((a, i) => `<div class="gr ${a.pts > 0 ? 'pos' : 'neg'}">
      <button type="button" class="sgn" data-s="${a.pts > 0 ? 1 : 0}" data-flip="${i}" aria-label="${a.pts > 0 ? 'Positive: tap to make negative' : 'Negative: tap to make positive'}">${a.pts > 0 ? '+' : '−'}</button>
      <input data-n maxlength="50" list="libActs" value="${esc(a.name)}" placeholder="${a.pts > 0 ? 'Paid attention' : 'Not paying attention'}" aria-label="Activity name">
      <input data-p type="text" inputmode="numeric" pattern="[0-9]*" maxlength="5" value="${Math.abs(+a.pts) || 1}" aria-label="Points">
      <button type="button" class="x" data-up="${i}" ${i ? '' : 'disabled'} aria-label="Move up">↑</button>
      <button type="button" class="x" data-rm="${i}" aria-label="Remove activity">×</button></div>`).join('') || '<p class="mute">No activities yet.</p>';
  };
  d.innerHTML = `<form id="ef"><div class="dh"><h2>${g ? 'Edit group' : 'New activity group'}</h2><button type="button" class="x" data-close aria-label="Close">×</button></div>
  <div class="db"><label>Group name<input id="gName" required maxlength="40" value="${esc(g?.name || '')}" placeholder="Online classes" autocomplete="off"></label>
  ${g?.by && !isHelper() ? `<p class="tip">Made by <b>${esc(pname(g.by))}</b>, a teacher or helper. Any change you make here is what they will see too.</p>` : ''}
  ${K.length ? `<div><p style="font-weight:700;font-size:14px;margin-bottom:6px">Who is it for? (none ticked = ${isHelper() ? 'all your children' : 'everyone'})</p><div class="checks">${K.map(k => `<label><input type="checkbox" value="${esc(k.id)}" ${Array.isArray(g?.kids) && g.kids.includes(k.id) ? 'checked' : ''}>${esc(k.name)}</label>`).join('')}</div></div>` : ''}
  <div><p style="font-weight:700;font-size:14px;margin-bottom:6px">Activities: <span class="gup">+ green adds points</span>, <span class="dn">− red takes points away</span>. Tap the sign to switch.</p>
  <div id="gRows" class="list"></div><datalist id="libActs">${LIB_ACTS.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
  <div class="ctl"><button type="button" class="gaddp" data-add="1">+ Positive activity</button><button type="button" class="gaddn" data-add="-1">− Negative activity</button></div></div>
  <p class="err" id="gErr"></p>
  </div><div class="df">${g ? '<button type="button" class="danger" data-delgroup>Delete group</button>' : ''}<button type="submit" class="primary">Save</button></div></form>`;
  drawRows(); d.showModal(); d.scrollTop = 0;
  d.querySelector('#ef').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const D = b.dataset;
    if (D.close !== undefined) { d.close(); return; }
    if (D.flip === undefined && D.up === undefined && D.rm === undefined && D.add === undefined) return;
    read();
    if (D.flip !== undefined) rows[+D.flip].pts = -rows[+D.flip].pts;
    else if (D.up !== undefined) { const i = +D.up; [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; }
    else if (D.rm !== undefined) rows.splice(+D.rm, 1);
    else if (D.add !== undefined) { if (rows.length >= 40) { $('#gErr').textContent = 'A group can have up to 40 activities.'; return; } rows.push({ id: actId(), name: '', pts: 2 * +D.add }); }
    drawRows();
    if (D.add !== undefined) d.querySelector('.gr:last-child [data-n]')?.focus();
  };
  d.querySelector('#ef').onsubmit = e => {
    e.preventDefault(); read();
    const name = $('#gName').value.trim().slice(0, 40); if (!name) return;
    const acts = rows.map(a => ({ id: String(a.id), name: a.name.trim().slice(0, 50), pts: Math.round(a.pts) })).filter(a => a.name && a.pts);
    if (!acts.length) { $('#gErr').textContent = 'Add at least one activity with a name.'; return; }
    const o = { type: 'group', name, acts, kids: [...d.querySelectorAll('.checks input:checked')].map(x => x.value).filter(k => S.kids.has(k)), order: g ? +g.order || 0 : groups().length };
    if (isHelper()) o.by = uidMine(); else if (g?.by) o.by = g.by;
    setDoc(g ? doc(col('items'), g.id) : doc(col('items')), o).catch(e => { console.error(e); toast(isHelper() && e?.code?.includes('permission') ? 'Your own groups need the new Firebase rules. Ask a parent to publish them (see the README).' : 'That could not be saved.'); }); d.close();
    if (!g) toast(`Group “${name}” added. Open it from a child's card.`);
  };
  const x = d.querySelector('[data-delgroup]');
  if (x) x.onclick = async () => { d.close(); if (await ask(`Delete the group “${g.name}”? Points already given stay in History.`, 'Delete', 1)) deleteDoc(doc(col('items'), g.id)).catch(fail); };
}
function moveGroup(id, dir) {
  const G = boardGroups(), i = G.findIndex(g => g.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= G.length) return;
  [G[i], G[j]] = [G[j], G[i]];
  const b = writeBatch(db);
  G.forEach((g, n) => { if ((+g.order || 0) !== n) b.update(doc(col('items'), g.id), { order: n }); });
  commit(b);
}
function openLibrary(asAdd) {
  if (!ready()) { if (asAdd) editGroup(null); else toast('Still loading. Try again in a moment.'); return; }
  const have = new Set(groups().map(g => String(g.name).toLowerCase())), d = $('#edit');
  d.innerHTML = `<form id="ef"><div class="dh"><h2>${asAdd ? 'Add a group' : 'Activity library'}</h2><button type="button" class="x" data-close aria-label="Close">×</button></div>
  <div class="db">${asAdd ? `<button type="button" class="it blank" data-blank><span class="grow">Start from blank<small>Name your own group and add its activities, for example Quran class or Swimming lessons.</small></span><span class="pts">+</span></button>
  <p class="or">or pick from the library</p>` : ''}<p class="mute">Tick the groups you want, then add them. Each comes with <span class="gup">green activities that add points</span> and <span class="dn">red ones that take points away</span>. You can change names, points and activities afterwards.</p>
  <div class="list">${LIBRARY.map(([name, about, acts], i) => {
    const got = have.has(name.toLowerCase());
    return `<div class="lib"><label class="libh"><input type="checkbox" value="${i}" ${got ? 'disabled' : ''}><span class="grow"><b>${esc(name)}</b><small>${esc(about)}${got ? ' · already added' : ''}</small></span></label>
      <div class="libacts">${acts.map(([an, p]) => `<span class="${p > 0 ? 'lp' : 'ln'}">${esc(an)} ${fmtPts(p)}</span>`).join('')}</div></div>`;
  }).join('')}</div><p class="err" id="lErr"></p></div>
  <div class="df"><button type="submit" class="primary">Add selected groups</button></div></form>`;
  d.showModal(); d.scrollTop = 0;
  d.querySelector('[data-close]').onclick = () => d.close();
  const bl = d.querySelector('[data-blank]'); if (bl) bl.onclick = () => { d.close(); editGroup(null); };
  d.querySelector('#ef').onsubmit = e => {
    e.preventDefault();
    const pick = [...d.querySelectorAll('.libh input:checked')].map(x => LIBRARY[+x.value]);
    if (!pick.length) { $('#lErr').textContent = 'Tick at least one group.'; return; }
    const b = writeBatch(db); let n = groups().length;
    for (const [name, , acts] of pick) b.set(doc(col('items')), { type: 'group', name, order: n++, kids: [], acts: acts.map(([an, pts]) => ({ id: actId(), name: an, pts })) });
    commit(b); d.close();
    toast(`${pick.length} group${pick.length > 1 ? 's' : ''} added. Change anything in Setup.`);
  };
}
function valPreview() {
  const per = +$('#vPer').value, cur = okCur($('#vCur').value);
  let txt = 'Leave the value empty to show points only.';
  if (per > 0) { try { const f = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }); txt = `1 point = ${f.format(per)} · 100 points = ${f.format(per * 100)} · 1,000 points = ${f.format(per * 1000)}`; } catch (e) { } }
  $('#vPrev').textContent = txt;
}

const myTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } };
const avPicker = (cur, nm = 'ava') => `<div class="avs"><label><input type="radio" name="${nm}" value="" ${cur ? '' : 'checked'}><span class="avo ini" title="First letter">Aa</span></label>${AVATARS.map(a => `<label><input type="radio" name="${nm}" value="${a}" ${a === cur ? 'checked' : ''} aria-label="Avatar ${a}"><span class="avo">${a}</span></label>`).join('')}</div>`;
function saveReports(kidId, email, freq) {
  const ref = doc(col('reports'), kidId);
  const p = email && freq.length ? setDoc(ref, { email, freq, tz: myTz(), by: uidMine() }, { merge: true }) : (S.reports.has(kidId) ? deleteDoc(ref) : Promise.resolve());
  p.catch(e => { console.error(e); toast(e?.code?.includes('permission') ? 'Email reports need the new Firebase security rules. See the README.' : 'The email settings could not be saved.'); });
}
function editKid(id) {
  const k = id ? S.kids.get(id) : null, c = okColor(k?.color || COLORS[kids().length % COLORS.length]), d = $('#edit');
  const rep = k ? S.reports.get(k.id) : null, freq = Array.isArray(rep?.freq) ? rep.freq : [];
  const age = kidAge(k);
  d.innerHTML = `<form id="ef"><div class="dh"><h2>${k ? 'Edit ' + esc(k.name) : 'Add a child'}</h2><button type="button" class="x" data-close aria-label="Close">×</button></div>
  <div class="db"><div class="f2"><label>Name<input id="eName" required maxlength="30" value="${esc(k?.name || '')}" autocomplete="off"></label>
  <label>Age (optional)<input id="eAge" type="number" inputmode="numeric" min="0" max="25" value="${age ?? ''}"></label></div>
  <div><p class="lbl">Avatar</p>${avPicker(okAvatar(k?.avatar))}</div>
  <div><p class="lbl">Color</p><div class="sw">${COLORS.map(x => `<label><input type="radio" name="col" value="${x}" ${x === c ? 'checked' : ''} aria-label="Color ${x}"><span style="--c:${x}"></span></label>`).join('')}</div></div>
  <label>${k ? 'Points balance (changing it adds a correction to History)' : 'Starting points'}<input id="eBal" type="number" inputmode="numeric" value="${k ? bal(k.id) : 0}" min="-100000" max="100000"></label>
  <fieldset class="rep"><legend>Email reports (optional)</legend>
    <p class="mute small">Send ${k ? esc(k.name) : 'your child'} a summary of their points, stars and activities by email. Reports go out in the evening, your time.</p>
    <label>Child's email<input id="eMail" type="email" maxlength="120" autocomplete="off" value="${esc(rep?.email || '')}" placeholder="name@example.com"></label>
    <div class="checks">${FREQS.map(([v, l]) => `<label><input type="checkbox" name="freq" value="${v}" ${freq.includes(v) ? 'checked' : ''}>${l}</label>`).join('')}</div>
    <p class="err" id="eErr"></p></fieldset>
  </div><div class="df">${k ? '<button type="button" class="danger" data-delkid>Remove child</button>' : ''}<button type="submit" class="primary">Save</button></div></form>`;
  d.showModal(); d.scrollTop = 0;
  d.querySelector('[data-close]').onclick = () => d.close();
  d.querySelector('#ef').onsubmit = e => {
    e.preventDefault();
    const name = $('#eName').value.trim().slice(0, 30); if (!name) return;
    const email = $('#eMail').value.trim().slice(0, 120), fq = [...d.querySelectorAll('input[name=freq]:checked')].map(x => x.value);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $('#eErr').textContent = 'That email address does not look right.'; return; }
    if (fq.length && !email) { $('#eErr').textContent = 'Add an email address, or untick the reports.'; return; }
    if (email && !fq.length) { $('#eErr').textContent = 'Tick how often to send reports.'; return; }
    const want = Math.max(-1e5, Math.min(1e5, Math.round(+$('#eBal').value || 0)));
    const color = okColor(d.querySelector('input[name=col]:checked')?.value);
    const avatar = okAvatar(d.querySelector('input[name=ava]:checked')?.value);
    const ageV = $('#eAge').value.trim(), newAge = ageV === '' ? null : clampN(ageV, 25);
    const ageF = newAge === age ? {} : { age: newAge, ageAt: Date.now() };
    const b = writeBatch(db), ref = k ? doc(col('kids'), k.id) : doc(col('kids'));
    const diff = want - (k ? bal(k.id) : 0);
    if (k) b.update(ref, { name, color, avatar, ...ageF, ...(diff ? { bal: increment(diff) } : {}) });
    else b.set(ref, { name, color, avatar, ...ageF, order: kids().length, bal: want, earned: 0, starsV: 1, created: Date.now() });
    if (diff) b.set(doc(col('log')), { kid: ref.id, type: 'adjust', item: '', name: k ? 'Balance corrected' : 'Starting points', cat: 'Other', pts: diff, mins: 0, note: '', ts: Date.now(), pid: uidMine() });
    commit(b); d.close();
    if (email || rep) saveReports(ref.id, email, fq);
  };
  const del = d.querySelector('[data-delkid]');
  if (del) del.onclick = async () => {
    d.close();
    if (!await ask(`Remove ${k.name}? Their points and timers are removed; past history entries stay.`, 'Remove', 1)) return;
    const b = writeBatch(db); b.delete(doc(col('kids'), k.id));
    for (const t of S.timers.values()) if (t.kid === k.id) b.delete(doc(col('timers'), t.id));
    commit(b);
    if (S.reports.has(k.id)) deleteDoc(doc(col('reports'), k.id)).catch(() => { });
  };
}

function editItem(id, type) {
  const it = id ? S.items.get(id) : null; type = it?.type || type;
  const K = kids(), d = $('#edit');
  const noun = { earn: 'way to earn', deduct: 'deduction', penalty: 'timed penalty', reward: 'reward' }[type];
  d.innerHTML = `<form id="ef"><div class="dh"><h2>${it ? 'Edit ' + noun : 'Add a ' + noun}</h2><button type="button" class="x" data-close aria-label="Close">×</button></div>
  <div class="db"><label>Name<input id="iName" required maxlength="60" value="${esc(it?.name || '')}" autocomplete="off"></label>
  <div class="f2">${type === 'reward' ? '' : `<label>Category<select id="iCat">${CATS.map(c => `<option ${c === (it?.cat || (type === 'penalty' ? 'Behavior' : 'Chores')) ? 'selected' : ''}>${c}</option>`).join('')}</select></label>`}
  <label>${type === 'reward' ? 'Costs (points)' : type === 'earn' ? 'Points earned' : 'Points taken away'}<input id="iPts" type="number" inputmode="numeric" min="0" max="100000" value="${it ? clampN(it.pts, 1e5) : type === 'penalty' ? 0 : 5}"></label>
  ${type === 'penalty' || type === 'reward' ? `<label>Timer (minutes${type === 'reward' ? ', optional' : ''})<input id="iMins" type="number" inputmode="numeric" min="0" max="1440" value="${it ? +it.mins || 0 : type === 'penalty' ? 10 : 0}"></label>` : ''}
  ${type === 'earn' ? `<label>Times per day (0 = no limit)<input id="iLim" type="number" inputmode="numeric" min="0" max="50" value="${it ? +it.limit || 0 : 0}"></label>` : ''}</div>
  ${K.length ? `<div><p style="font-weight:700;font-size:14px;margin-bottom:6px">Who is it for? (none ticked = everyone)</p><div class="checks">${K.map(k => `<label><input type="checkbox" value="${esc(k.id)}" ${Array.isArray(it?.kids) && it.kids.includes(k.id) ? 'checked' : ''}>${esc(k.name)}</label>`).join('')}</div></div>` : ''}
  </div><div class="df">${it ? '<button type="button" class="danger" data-delitem>Delete</button>' : ''}<button type="submit" class="primary">Save</button></div></form>`;
  d.showModal();
  d.querySelector('[data-close]').onclick = () => d.close();
  d.querySelector('#ef').onsubmit = e => {
    e.preventDefault();
    const name = $('#iName').value.trim().slice(0, 60); if (!name) return;
    const o = {
      type, name, cat: type === 'reward' ? 'Other' : $('#iCat').value, pts: clampN($('#iPts').value, 1e5),
      mins: $('#iMins') ? clampN($('#iMins').value, 1440) : 0, limit: $('#iLim') ? clampN($('#iLim').value, 50) : 0,
      kids: [...d.querySelectorAll('.checks input:checked')].map(x => x.value)
    };
    if (type === 'penalty' && !o.mins) o.mins = 1;
    setDoc(it ? doc(col('items'), it.id) : doc(col('items')), o).catch(fail); d.close();
  };
  const x = d.querySelector('[data-delitem]');
  if (x) x.onclick = async () => { d.close(); if (await ask(`Delete “${it.name}”? Past history keeps it.`, 'Delete', 1)) deleteDoc(doc(col('items'), it.id)).catch(fail); };
}

async function loadStarter() {
  if (!ready()) { toast('Still loading. Try again in a moment.'); return; }
  const have = new Set([...S.items.values()].map(i => i.type + '|' + String(i.name).toLowerCase()));
  const b = writeBatch(db); let n = 0;
  for (const [type, name, cat, pts, mins, lim] of STARTER) {
    if (have.has(type + '|' + name.toLowerCase())) continue;
    b.set(doc(col('items')), { type, name, cat, pts, mins: mins || 0, limit: lim || 0, kids: [] }); n++;
  }
  if (n) commit(b);
  toast('Starter menu added. Change anything in Setup.');
}

/* ---------- welcome guide for a new family ---------- */
// Shown once after a parent creates a family: children (name, age, avatar), then activity groups.
// Every step can be skipped.
let wiz = null;
function maybeWelcome() {
  if (wiz || !fid || $('#wiz').open) return;
  let on = false; try { on = localStorage.getItem('kz-welcome-' + fid) === '1'; } catch (e) { }
  if (!on) return;
  if (kids().length || groups().length) { endWelcome(); return; }
  wiz = { step: 1, rows: [{ name: '', age: '', avatar: AVATARS[0] }, { name: '', age: '', avatar: AVATARS[1] }] };
  drawWiz(); $('#wiz').showModal();
}
function endWelcome() { try { localStorage.removeItem('kz-welcome-' + fid); } catch (e) { } const d = $('#wiz'); if (d.open) d.close(); wiz = null; }
function readWizRows() {
  $('#wiz').querySelectorAll('.wrow').forEach((r, i) => { const w = wiz.rows[i]; if (!w) return; w.name = r.querySelector('[data-wn]').value; w.age = r.querySelector('[data-wa]').value; });
}
function drawWiz() {
  const d = $('#wiz'), st = wiz.step;
  const dots = `<div class="wdots">${[1, 2, 3].map(n => `<i class="${n === st ? 'on' : n < st ? 'done' : ''}"></i>`).join('')}</div>`;
  if (st === 1) d.innerHTML = `<div class="dh"><h2>Welcome to Karrotz!</h2><button type="button" class="x" data-wskip-all aria-label="Close">×</button></div>
    <div class="db">${dots}<h3>Who are your children?</h3><p class="mute">Add each child's name, and if you like their age and an avatar. You can change these later in Setup.</p>
    <div class="list">${wiz.rows.map((w, i) => `<div class="wrow">
      <button type="button" class="avbtn" data-wav="${i}" aria-label="Choose avatar">${w.avatar || '＋'}</button>
      <input data-wn maxlength="30" placeholder="Child's name" value="${esc(w.name)}" aria-label="Child's name">
      <input data-wa type="number" inputmode="numeric" min="0" max="25" placeholder="Age" value="${esc(w.age)}" aria-label="Age">
      ${wiz.rows.length > 1 ? `<button type="button" class="x" data-wrm="${i}" aria-label="Remove">×</button>` : ''}
      ${wiz.pick === i ? `<div class="wpick">${AVATARS.map(a => `<button type="button" class="avo" data-wset="${a}" aria-pressed="${a === w.avatar}">${a}</button>`).join('')}</div>` : ''}</div>`).join('')}</div>
    <div class="ctl"><button type="button" data-wadd>+ Add another child</button></div><p class="err" id="wErr"></p></div>
    <div class="df"><button type="button" data-wskip>Skip</button><button type="button" class="primary" data-wnext>Next</button></div>`;
  else if (st === 2) {
    const have = new Set(groups().map(g => String(g.name).toLowerCase()));
    d.innerHTML = `<div class="dh"><h2>Choose activity groups</h2><button type="button" class="x" data-wskip-all aria-label="Close">×</button></div>
    <div class="db">${dots}<p class="mute">Groups are sets of activities you score through the day. <span class="gup">Green ones add points</span>, <span class="dn">red ones take points away</span>. Tick the ones that fit your family; you can edit everything later.</p>
    <label class="libh wstart"><input type="checkbox" id="wStarter" checked><span class="grow"><b>Also add the starter points menu</b><small>Everyday chores, deductions, timed penalties and rewards to spend points on</small></span></label>
    <div class="list">${LIBRARY.map(([name, about, acts], i) => `<div class="lib"><label class="libh"><input type="checkbox" name="wg" value="${i}" ${have.has(name.toLowerCase()) ? 'checked disabled' : i < 2 ? 'checked' : ''}><span class="grow"><b>${esc(name)}</b><small>${esc(about)}</small></span></label>
      <div class="libacts">${acts.map(([an, p]) => `<span class="${p > 0 ? 'lp' : 'ln'}">${esc(an)} ${fmtPts(p)}</span>`).join('')}</div></div>`).join('')}</div></div>
    <div class="df"><button type="button" data-wskip>Skip</button><button type="button" class="primary" data-wnext>Add and continue</button></div>`;
  } else d.innerHTML = `<div class="dh"><h2>You're all set</h2><button type="button" class="x" data-wskip-all aria-label="Close">×</button></div>
    <div class="db">${dots}<div class="wdone"><div class="sg">${STAR}<b>★</b></div>
    <ul><li>Tap a <b>group</b> on a child's card, such as Online classes, to give or take away points as things happen.</li>
    <li>Every <b>100 points</b> a child earns becomes a <b>golden star</b>.</li>
    <li>In <b>Setup</b> you can invite the other parent, invite <b>teachers and helpers</b> with limited access, set a <b>money value</b> for points, and turn on <b>email reports</b> for each child.</li></ul></div></div>
    <div class="df"><button type="button" class="primary" data-wdone>Go to my board</button></div>`;
  d.scrollTop = 0;
}
$('#wiz').addEventListener('cancel', e => { e.preventDefault(); });
$('#wiz').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !wiz) return;
  const D = b.dataset;
  if (wiz.step === 1) readWizRows();
  if (D.wskipAll !== undefined || D.wdone !== undefined) { endWelcome(); return; }
  if (D.wav !== undefined) { wiz.pick = wiz.pick === +D.wav ? null : +D.wav; drawWiz(); return; }
  if (D.wset) { wiz.rows[wiz.pick].avatar = D.wset; wiz.pick = null; drawWiz(); return; }
  if (D.wadd !== undefined) { if (wiz.rows.length < 10) wiz.rows.push({ name: '', age: '', avatar: AVATARS[wiz.rows.length % AVATARS.length] }); drawWiz(); wiz && $('#wiz').querySelector('.wrow:last-child [data-wn]')?.focus(); return; }
  if (D.wrm !== undefined) { wiz.rows.splice(+D.wrm, 1); wiz.pick = null; drawWiz(); return; }
  if (D.wskip !== undefined) { wiz.step++; wiz.pick = null; drawWiz(); return; }
  if (D.wnext !== undefined) {
    if (wiz.step === 1) {
      const rows = wiz.rows.filter(w => w.name.trim());
      if (rows.length) {
        const b2 = writeBatch(db), n0 = kids().length;
        rows.forEach((w, i) => b2.set(doc(col('kids')), { name: w.name.trim().slice(0, 30), color: COLORS[(n0 + i) % COLORS.length], avatar: okAvatar(w.avatar), ...(w.age !== '' ? { age: clampN(w.age, 25), ageAt: Date.now() } : {}), order: n0 + i, bal: 0, earned: 0, starsV: 1, created: Date.now() }));
        commit(b2);
      }
    } else if (wiz.step === 2) {
      const pick = [...$('#wiz').querySelectorAll('input[name=wg]:checked:not(:disabled)')].map(x => LIBRARY[+x.value]);
      const b2 = writeBatch(db); let n = groups().length, any = false;
      for (const [name, , acts] of pick) { b2.set(doc(col('items')), { type: 'group', name, order: n++, kids: [], acts: acts.map(([an, pts]) => ({ id: actId(), name: an, pts })) }); any = true; }
      if ($('#wStarter').checked && !menuSize()) for (const [type, name, cat, pts, mins, lim] of STARTER) { b2.set(doc(col('items')), { type, name, cat, pts, mins: mins || 0, limit: lim || 0, kids: [] }); any = true; }
      if (any) commit(b2);
    }
    wiz.step++; wiz.pick = null; drawWiz();
  }
});

/* ---------- families & invites ---------- */
const myName = () => (me?.displayName || me?.email?.split('@')[0] || 'Parent').slice(0, 40);
async function createFamily(name) {
  const ref = doc(collection(db, 'families'));
  await setDoc(ref, { name: name.slice(0, 60), owner: uidMine(), members: [uidMine()], names: { [uidMine()]: myName() }, created: Date.now() });
  try { localStorage.setItem('fp-family-' + uidMine(), ref.id); localStorage.setItem('kz-ctx-' + uidMine(), 'p:' + ref.id); localStorage.setItem('kz-welcome-' + ref.id, '1'); } catch (e) { }
  fid = null;   // let the family listener open it
}
async function joinFamily(raw) {
  const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 8) throw new Error('An invite code has 8 letters and numbers.');
  const inv = await getDoc(doc(db, 'invites', code));
  if (!inv.exists() || inv.data().expires.toMillis() < Date.now()) throw new Error('That code does not work. It may have been used already or expired. Ask for a new one.');
  const { fid: target } = inv.data();
  if (inv.data().role === 'helper') {
    const v = inv.data();
    if (helps.some(h => h.fid === target)) throw new Error('You already help this family. Ask the parent to change what you can do instead.');
    await setDoc(doc(db, 'families', target, 'helpers', uidMine()), { uid: uidMine(), name: myName(), label: v.label, kids: v.kids, groups: v.groups, familyName: v.familyName, code, added: Date.now() });
    deleteDoc(doc(db, 'invites', code)).catch(() => { });
    try { sessionStorage.removeItem('fp-join'); localStorage.setItem('kz-ctx-' + uidMine(), 'h:' + target); } catch (e) { }
    fid = null;
    return v.familyName + ' as ' + v.label;
  }
  if (fams.some(f => f.id === target)) throw new Error('You are already in that family.');
  await updateDoc(doc(db, 'families', target), { members: arrayUnion(uidMine()), ['names.' + uidMine()]: myName(), joinCode: code });
  deleteDoc(doc(db, 'invites', code)).catch(() => { });
  try { sessionStorage.removeItem('fp-join'); localStorage.setItem('fp-family-' + uidMine(), target); localStorage.setItem('kz-ctx-' + uidMine(), 'p:' + target); } catch (e) { }
  fid = null;
  return inv.data().familyName;
}
async function offerJoin(code) {
  try { sessionStorage.removeItem('fp-join'); } catch (e) { }
  if (!await ask(`Join the family with invite code ${code}?`, 'Join')) return;
  try { const n = await joinFamily(code); toast(`You joined ${n}.`); } catch (e) { toast(e.message || 'Could not join.'); }
}
async function makeInvite(extra) {
  let code = '';
  const r = new Uint32Array(8); crypto.getRandomValues(r);
  for (const x of r) code += CODE_CHARS[x % CODE_CHARS.length];
  await setDoc(doc(db, 'invites', code), { fid, familyName: fam?.name || 'Family', by: uidMine(), expires: Timestamp.fromMillis(Date.now() + 7 * DAY), created: Date.now(), ...(extra || {}) });
  return code;
}
function showInvite(code, helper) {
  const link = location.origin + location.pathname + '?join=' + code;
  const d = $('#ask');
  d.innerHTML = `<div class="dh"><h2>${helper ? 'Invite ' + esc(helper) : 'Invite a parent'}</h2><button type="button" class="x" data-c aria-label="Close">×</button></div>
    <div class="db"><p>${helper ? 'Send this code or link to them. They create a free Karrotz account, then enter the code. They will see only the children and activity groups you chose.' : 'Send this code or link to the other parent. They create an account, then enter the code.'} It works once and expires in 7 days.</p>
    <p class="code">${esc(code)}</p><p class="small mute" style="overflow-wrap:anywhere">${esc(link)}</p></div>
    <div class="df"><button type="button" data-copy>Copy link</button>${navigator.share ? '<button type="button" class="primary" data-share>Share…</button>' : ''}</div>`;
  d.onclick = async e => {
    if (e.target.closest('[data-c]')) d.close();
    else if (e.target.closest('[data-copy]')) { try { await navigator.clipboard.writeText(link); toast('Link copied.'); } catch (err) { toast('Copying was blocked. Write down the code instead.'); } }
    else if (e.target.closest('[data-share]')) { try { await navigator.share({ title: 'Join us on Karrotz', text: helper ? `You're invited to give points to children in ${fam?.name || 'our family'} on Karrotz. Code: ${code}` : `Join ${fam?.name || 'our family'} on Karrotz with code ${code}`, url: link }); } catch (err) { } }
  };
  d.oncancel = null; d.showModal();
}
// Invite a teacher or helper (h = null), or change what an existing helper may do.
function helperForm(h) {
  const K = kids(), G = groups(), d = $('#edit');
  if (!K.length || !G.length) { toast(!K.length ? 'Add a child first.' : 'Add an activity group first. Helpers give points using groups.'); return; }
  const kidsOn = new Set(h?.kids || []), grpOn = new Set(h?.groups || []);
  d.innerHTML = `<form id="ef"><div class="dh"><h2>${h ? 'Edit ' + esc(h.name || 'helper') : 'Invite a teacher or helper'}</h2><button type="button" class="x" data-close aria-label="Close">×</button></div>
  <div class="db"><p class="mute small">Teachers, tutors, grandparents or coaches can give and take away points using the activity groups you choose, for the children you choose. They can't see anything else: no balances, rewards, history, other groups or other children.</p>
  <label>Who is this?<input id="hLabel" required maxlength="60" value="${esc(h?.label || '')}" placeholder="Ms. Khan, math teacher" autocomplete="off"></label>
  <div><p class="lbl">Children they can give points to</p><div class="checks">${K.map(k => `<label><input type="checkbox" name="hk" value="${esc(k.id)}" ${kidsOn.has(k.id) ? 'checked' : ''}>${esc(k.name)}</label>`).join('')}</div></div>
  <div><p class="lbl">Activity groups they can use</p><div class="checks">${G.map(g => `<label><input type="checkbox" name="hg" value="${esc(g.id)}" ${grpOn.has(g.id) ? 'checked' : ''}>${esc(g.name)}</label>`).join('')}</div></div>
  <p class="err" id="hErr"></p></div>
  <div class="df">${h ? '<button type="button" class="danger" data-rmhelper>Remove</button>' : ''}<button type="submit" class="primary">${h ? 'Save' : 'Create invite'}</button></div></form>`;
  d.showModal(); d.scrollTop = 0;
  d.querySelector('[data-close]').onclick = () => d.close();
  d.querySelector('#ef').onsubmit = async e => {
    e.preventDefault();
    const label = $('#hLabel').value.trim().slice(0, 60);
    const ks = [...d.querySelectorAll('input[name=hk]:checked')].map(x => x.value), gs2 = [...d.querySelectorAll('input[name=hg]:checked')].map(x => x.value);
    if (!label) return;
    if (!ks.length || !gs2.length) { $('#hErr').textContent = 'Tick at least one child and one activity group.'; return; }
    d.close();
    if (h) { updateDoc(doc(col('helpers'), h.id), { label, kids: ks, groups: gs2, familyName: fam?.name || 'Family' }).catch(fail); toast('Saved. Their screen updates right away.'); return; }
    try { const code = await makeInvite({ role: 'helper', label, kids: ks, groups: gs2 }); showInvite(code, label); }
    catch (err) { console.error(err); toast(err?.code?.includes('permission') ? 'Helper invites need the new Firebase security rules. See the README.' : 'Could not create the invite.'); }
  };
  const rm = d.querySelector('[data-rmhelper]');
  if (rm) rm.onclick = async () => { d.close(); if (await ask(`Remove ${h.name || 'this helper'}? They lose access right away. Points they gave stay.`, 'Remove', 1)) deleteDoc(doc(col('helpers'), h.id)).catch(fail); };
}
async function stopHelping(fidToLeave) {
  await deleteDoc(doc(db, 'families', fidToLeave, 'helpers', uidMine()));
}

async function wipeFamily(id) {
  for (const c of ['log', 'timers', 'items', 'kids', 'helpers', 'reports']) {
    let snap; try { snap = await getDocs(collection(db, 'families', id, c)); } catch (e) { if (c === 'helpers' || c === 'reports') continue; throw e; }
    for (let i = 0; i < snap.docs.length; i += 400) {
      const b = writeBatch(db); snap.docs.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit();
    }
  }
  await deleteDoc(doc(db, 'families', id));
}
async function leaveFamily(f) {
  const others = f.members.filter(m => m !== uidMine());
  if (!others.length) return wipeFamily(f.id);
  const patch = { members: arrayRemove(uidMine()) };
  if (f.owner === uidMine()) patch.owner = others[0];
  await updateDoc(doc(db, 'families', f.id), patch);
}

/* ---------- account ---------- */
let signup = false;
function authMode(up) {
  signup = up;
  $('#authTitle').textContent = up ? 'Create your parent account' : 'Sign in';
  $('#nameRow').hidden = !up;
  $('#aPass').autocomplete = up ? 'new-password' : 'current-password';
  $('#authGo').textContent = up ? 'Create account' : 'Sign in';
  $('#authSwap').textContent = up ? 'Already have an account? Sign in' : 'New here? Create an account';
  $('#authErr').textContent = '';
}
const authMsg = e => ({
  'auth/invalid-credential': 'That email and password do not match.', 'auth/wrong-password': 'That email and password do not match.',
  'auth/user-not-found': 'No account uses that email.', 'auth/email-already-in-use': 'An account already uses that email. Sign in instead.',
  'auth/weak-password': 'Use a password of at least 6 characters.', 'auth/invalid-email': 'That email address does not look right.',
  'auth/too-many-requests': 'Too many tries. Wait a few minutes and try again.', 'auth/network-request-failed': 'No internet connection.',
  'auth/requires-recent-login': 'Please sign in again first.'
}[e?.code] || e?.message || 'Something went wrong.');

$('#authSwap').onclick = () => authMode(!signup);
$('#authForm').onsubmit = async e => {
  e.preventDefault();
  const email = $('#aEmail').value.trim(), pass = $('#aPass').value, name = $('#aName').value.trim().slice(0, 40);
  if (signup && !name) { $('#authErr').textContent = 'Please enter your name.'; return; }
  $('#authGo').disabled = true; $('#authErr').textContent = '';
  try {
    if (signup) { const c = await createUserWithEmailAndPassword(auth, email, pass); await updateProfile(c.user, { displayName: name }); me = c.user; queue(); }
    else await signInWithEmailAndPassword(auth, email, pass);
    $('#aPass').value = '';
  } catch (err) { $('#authErr').textContent = authMsg(err); }
  $('#authGo').disabled = false;
};
$('#authReset').onclick = async () => {
  const email = $('#aEmail').value.trim();
  if (!email) { $('#authErr').textContent = 'Type your email above first.'; return; }
  try { await sendPasswordResetEmail(auth, email); $('#authErr').textContent = ''; toast('If that email has an account, a reset link is on its way.'); }
  catch (err) { $('#authErr').textContent = authMsg(err); }
};
$('#newFam').onsubmit = async e => { e.preventDefault(); const n = $('#fName').value.trim(); if (!n) return; try { await createFamily(n); $('#fName').value = ''; } catch (err) { fail(err); } };
$('#joinFam').onsubmit = async e => {
  e.preventDefault(); $('#joinErr').textContent = '';
  try { const n = await joinFamily($('#jCode').value); $('#jCode').value = ''; toast(`You joined ${n}.`); } catch (err) { $('#joinErr').textContent = err.code ? 'That code does not work. Ask for a new one.' : err.message; }
};

/* ---------- global events ---------- */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-sheet],[data-open],[data-back],[data-do],[data-tadd],[data-tend],[data-dellog],[data-edit-kid],[data-edit-item],[data-edit-group],[data-tview],[data-group],[data-gmove],[data-starter],[data-more],[data-rmparent],[data-signout],[data-ctx],[data-edit-helper],[data-helper-leave],[data-delete-me],[data-new-fam]');
  if (!b || (b.closest('dialog') && b.dataset.ctx === undefined)) return;
  const D = b.dataset;
  if (D.sheet) openSheet(D.sheet, D.k);
  else if (D.open) { ui.kid = D.open; render(); scrollTo(0, 0); }
  else if (D.back !== undefined) { ui.kid = null; render(); }
  else if (D.do) { const it = S.items.get(D.do); if (it && ui.kid) apply([ui.kid], it, ''); }
  else if (D.tadd) { const t = S.timers.get(D.tadd); if (t) { const over = Date.now() > tEnd(t); updateDoc(doc(col('timers'), t.id), over ? { start: Date.now(), mins: 5 } : { mins: (+t.mins || 0) + 5 }).catch(fail); } }
  else if (D.tend) { const t = S.timers.get(D.tend); if (t && (Date.now() > tEnd(t) || await ask(`End “${t.name}” for ${kname(t.kid)} now?`, 'End now'))) deleteDoc(doc(col('timers'), t.id)).catch(fail); }
  else if (D.dellog) { const l = allLogs().find(x => x.id === D.dellog); if (l && await ask(`Delete “${l.name}” for ${kname(l.kid)}? Their points change back.`, 'Delete', 1)) deleteEntry(l); }
  else if (D.editKid !== undefined) editKid(D.editKid);
  else if (D.editItem) editItem(D.editItem);
  else if (D.editGroup !== undefined) editGroup(D.editGroup);
  else if (D.tview !== undefined) { renderHistory(); $('#hKid').value = D.tview; $('#hBy').value = 't'; ui.hMore = 200; location.hash = '#history'; render(); }
  else if (D.group) openGroup(D.group, D.k);
  else if (D.gmove) moveGroup(D.gmove, +D.dir);
  else if (D.starter !== undefined) loadStarter();
  else if (D.more !== undefined) {
    if (histRows().length > ui.hMore) ui.hMore += 200;
    else { b.disabled = true; try { await loadOlderPage(); ui.hMore += 200; } catch (err) { fail(err); } }
    render();
  }
  else if (D.rmparent) { if (await ask(`Remove ${fam.names?.[D.rmparent] || 'this parent'} from ${fam.name}? They will lose access right away.`, 'Remove', 1)) updateDoc(doc(db, 'families', fid), { members: arrayRemove(D.rmparent) }).catch(fail); }
  else if (D.signout !== undefined) { if (await ask('Sign out on this device?', 'Sign out')) signOut(auth); }
  else if (D.ctx) { $('#ask').close(); openCtx(D.ctx); render(); }
  else if (D.editHelper) { const h = S.helpers.get(D.editHelper); if (h) helperForm(h); }
  else if (D.helperLeave !== undefined) { if (await ask(`Stop helping ${fam?.name || 'this family'}? You will need a new invite to come back.`, 'Stop helping', 1)) { const id = fid; stopFamily(); fid = null; try { await stopHelping(id); } catch (err) { fail(err); } } }
  else if (D.deleteMe !== undefined) deleteAccount();
  else if (D.newFam !== undefined) $('#newFamBtn').click();
});
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.kh[data-open]')) { e.preventDefault(); e.target.click(); } });

$('#famBtn').onclick = () => {
  if (fams.length + helps.length < 2) { location.hash = isHelper() ? '#home' : '#setup'; return; }
  const cur = ctxKey(), d = $('#ask');
  const opt = (k, name, sub) => `<button type="button" class="it" data-ctx="${esc(k)}" ${k === cur ? 'aria-current="true"' : ''}><span class="grow">${esc(name)}<small>${esc(sub)}${k === cur ? ' · open now' : ''}</small></span></button>`;
  d.innerHTML = `<div class="dh"><h2>Switch family</h2><button type="button" class="x" aria-label="Close" onclick="this.closest('dialog').close()">×</button></div>
    <div class="db list">${fams.map(f => opt('p:' + f.id, f.name, 'Parent')).join('')}${helps.map(h => opt('h:' + h.fid, h.familyName || 'Family', 'Helper' + (h.label ? ' · ' + h.label : ''))).join('')}</div>`;
  d.onclick = null; d.oncancel = null; d.showModal();
};
$('#hKid').onchange = $('#hType').onchange = $('#hBy').onchange = () => { ui.hMore = 200; render(); };
$('#hCopy').onclick = async () => {
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const csv = ['Date,Child,Kind,Item,Category,Points,Minutes,By,Note'].concat(histRows().map(l => [new Date(l.ts).toLocaleString(), kname(l.kid), KINDS[l.type] || l.type, l.name, l.cat, l.pts, l.mins || '', l.pid ? pname(l.pid) : '', l.note].map(q).join(','))).join('\n');
  try { await navigator.clipboard.writeText(csv); toast('History copied. Paste it into a spreadsheet.'); } catch (err) { toast('Copying was blocked by the browser.'); }
};
$('#rPeriod').onclick = e => { const b = e.target.closest('[data-p]'); if (b) { ui.period = +b.dataset.p; render(); } };
$('#sTabs').onclick = e => { const b = e.target.closest('[data-t]'); if (b) { ui.tab = b.dataset.t; render(); } };
$('#addItem').onclick = () => editItem(null, ui.tab);
$('#starter').onclick = loadStarter;
$('#addGroup').onclick = () => openLibrary(true);
$('#starterGroups').onclick = () => openLibrary(false);
$('#valForm').oninput = valPreview;
$('#starForm').onsubmit = e => {
  e.preventDefault();
  const n = Math.max(1, clampN($('#vStar').value, 1e5));
  setDoc(doc(col('items'), 'settings'), { type: 'settings', star: n }, { merge: true }).catch(fail);
  toast(`Saved: every ${n} points earned becomes a golden star.`);
};
// Tapping or tabbing into a number box selects its value, so typing replaces it.
const NUMBOX = 'input[type=number],input[data-p]';
const selAll = t => { try { t.select(); if (t.type === 'text') t.setSelectionRange(0, t.value.length); } catch (x) { } };
let justFocused = null;
document.addEventListener('focusin', e => { if (e.target.matches?.(NUMBOX)) { justFocused = e.target; setTimeout(() => selAll(e.target), 0); } });
// The click that focused the box would otherwise drop the selection, so select again once it ends.
document.addEventListener('click', e => { if (e.target === justFocused) { justFocused = null; selAll(e.target); } }, true);
document.addEventListener('focusout', e => { if (e.target === justFocused) justFocused = null; });
$('#valForm').onsubmit = e => {
  e.preventDefault();
  const per = Math.max(0, Math.min(1e6, +$('#vPer').value || 0)), cur = okCur($('#vCur').value);
  setDoc(doc(col('items'), 'settings'), { type: 'settings', per: Math.round(per * 1e6) / 1e6, cur }, { merge: true }).catch(fail);
  toast(per > 0 ? 'Point value saved. Balances now show their money value.' : 'Point value cleared. Only points are shown.');
};
$('#invite').onclick = async () => {
  let code; try { code = await makeInvite(); } catch (err) { fail(err); return; }
  showInvite(code, '');
};
$('#inviteHelper').onclick = () => helperForm(null);
$('#renameFam').onclick = async () => { const r = await form('Rename family', [{ id: 'n', label: 'Family name', value: fam?.name }]); if (r?.n) updateDoc(doc(db, 'families', fid), { name: r.n.slice(0, 60) }).catch(fail); };
$('#newFamBtn').onclick = async () => { const r = await form('Start another family', [{ id: 'n', label: 'Family name' }], 'Create', 'For example, a second household. Each family has its own children, menu and parents.'); if (r?.n) createFamily(r.n).catch(fail); };
$('#joinFamBtn').onclick = async () => { const r = await form('Join another family', [{ id: 'c', label: 'Invite code', max: 8 }], 'Join'); if (r?.c) { try { toast(`You joined ${await joinFamily(r.c)}.`); } catch (err) { toast(err.code ? 'That code does not work.' : err.message); } } };
$('#leaveFam').onclick = async () => {
  const alone = fam.members.length === 1;
  if (!await ask(alone ? `You are the only parent in ${fam.name}. Leaving deletes the family and all its data for good.` : `Leave ${fam.name}? You will lose access until someone invites you again.`, alone ? 'Leave and delete' : 'Leave', 1)) return;
  try { await leaveFamily(fam); fid = null; } catch (err) { fail(err); }
};
$('#deleteFam').onclick = async () => {
  if (!await ask(`Delete ${fam.name} for everyone? All children, points and history are erased for good.`, 'Delete for everyone', 1)) return;
  try { const id = fid; stopFamily(); fid = null; await wipeFamily(id); toast('Family deleted.'); } catch (err) { fail(err); }
};
document.addEventListener('click', async e => {
  if (!e.target.closest('#hRename')) return;
  const r = await form('Change your name', [{ id: 'n', label: 'Your name', value: me.displayName || '', max: 40 }]); if (!r?.n) return;
  try { await updateProfile(me, { displayName: r.n }); for (const h of helps) await updateDoc(doc(db, 'families', h.fid, 'helpers', uidMine()), { name: r.n }); toast('Name updated.'); queue(); } catch (err) { fail(err); }
});
$('#renameMe').onclick = async () => {
  const r = await form('Change your name', [{ id: 'n', label: 'Your name', value: me.displayName || '', max: 40 }]); if (!r?.n) return;
  try { await updateProfile(me, { displayName: r.n }); for (const f of fams) await updateDoc(doc(db, 'families', f.id), { ['names.' + uidMine()]: r.n }); toast('Name updated.'); queue(); } catch (err) { fail(err); }
};
async function deleteAccount() {
  if (!await ask('Delete your account? You leave every family. Families where you are the only parent are erased for good.', 'Continue', 1)) return;
  const r = await form('Confirm with your password', [{ id: 'p', label: 'Password', type: 'password', auto: 'current-password', max: 200 }], 'Delete my account');
  if (!r?.p) return;
  try {
    await reauthenticateWithCredential(me, EmailAuthProvider.credential(me.email, r.p));
    const list = [...fams], hl = [...helps]; stopFamily(); fid = null;
    for (const f of list) await leaveFamily(f);
    for (const h of hl) await stopHelping(h.fid).catch(() => { });
    await deleteUser(me); toast('Your account was deleted.');
  } catch (err) { toast(authMsg(err)); }
}
$('#deleteMe').onclick = deleteAccount;

let tt;
function toast(msg, undoFn) {
  const t = $('#toast'); clearTimeout(tt);
  t.innerHTML = `<span>${esc(msg)}</span>${undoFn ? '<button type="button">Undo</button>' : ''}`; t.hidden = false;
  if (undoFn) t.querySelector('button').onclick = () => { undoFn(); t.hidden = true; };
  tt = setTimeout(() => t.hidden = true, undoFn ? 7000 : 4500);
}

function route() { let h = location.hash.slice(1); if (!VIEWS.includes(h)) h = 'home'; if (h !== ui.view && h !== 'home') ui.kid = null; ui.view = h; queue(); }
addEventListener('hashchange', route);
route();
authMode(false);
start();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
