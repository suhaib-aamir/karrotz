// Security rules tests. Run with: npm run test:rules
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, collectionGroup, getDocs, query, where,
  arrayUnion, arrayRemove, Timestamp, writeBatch, increment
} from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-karrotz',
  firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 }
});

let pass = 0, failures = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ok   ' + name); }
  catch (e) { failures++; console.log('  FAIL ' + name + '\n       ' + (e.message || e)); }
}
const db = uid => env.authenticatedContext(uid).firestore();
const anon = env.unauthenticatedContext().firestore();
const day = 86400000;

await env.clearFirestore();
const A = db('alice'), B = db('bob'), M = db('mallory');

await t('a parent can create their own family', () =>
  assertSucceeds(setDoc(doc(A, 'families/f1'), { name: 'Smiths', owner: 'alice', members: ['alice'], names: { alice: 'Alice' }, created: 1 })));
await t('cannot create a family that lists someone else', () =>
  assertFails(setDoc(doc(M, 'families/f2'), { name: 'X', owner: 'mallory', members: ['mallory', 'alice'], names: { mallory: 'M' }, created: 1 })));
await t('signed-out visitors cannot read a family', () => assertFails(getDoc(doc(anon, 'families/f1'))));
await t('another signed-in user cannot read a family', () => assertFails(getDoc(doc(M, 'families/f1'))));
await t('a member can read their family', () => assertSucceeds(getDoc(doc(A, 'families/f1'))));
await t('a member can list their families', () =>
  assertSucceeds(getDocs(query(collection(A, 'families'), where('members', 'array-contains', 'alice')))));
await t('nobody can list all families', () => assertFails(getDocs(collection(M, 'families'))));

await t('a member can add a child', () => assertSucceeds(setDoc(doc(A, 'families/f1/kids/k1'), { name: 'Maya', color: '#2f5bea', bal: 0, order: 0 })));
await t('a member can add a log entry as themselves', () =>
  assertSucceeds(setDoc(doc(A, 'families/f1/log/l1'), { kid: 'k1', type: 'earn', name: 'Made bed', pts: 2, ts: 1, pid: 'alice' })));
await t('a log entry cannot claim another parent made it', () =>
  assertFails(setDoc(doc(A, 'families/f1/log/l2'), { kid: 'k1', type: 'earn', name: 'X', pts: 2, ts: 1, pid: 'bob' })));
await t('an outsider cannot read children', () => assertFails(getDoc(doc(M, 'families/f1/kids/k1'))));
await t('an outsider cannot write children', () => assertFails(setDoc(doc(M, 'families/f1/kids/k2'), { name: 'Evil' })));
await t('an outsider cannot read history', () => assertFails(getDocs(collection(M, 'families/f1/log'))));
await t('unknown collections are refused', () => assertFails(setDoc(doc(A, 'families/f1/secrets/s1'), { a: 1 })));

await t('an outsider cannot add themselves without a code', () =>
  assertFails(updateDoc(doc(M, 'families/f1'), { members: arrayUnion('mallory'), 'names.mallory': 'M' })));
await t('an outsider cannot join with a made-up code', () =>
  assertFails(updateDoc(doc(M, 'families/f1'), { members: arrayUnion('mallory'), 'names.mallory': 'M', joinCode: 'ZZZZZZZZ' })));
await t('a member can create an invite', () =>
  assertSucceeds(setDoc(doc(A, 'invites/ABCD2345'), { fid: 'f1', familyName: 'Smiths', by: 'alice', expires: Timestamp.fromMillis(Date.now() + 7 * day), created: Date.now() })));
await t('an outsider cannot create an invite to a family', () =>
  assertFails(setDoc(doc(M, 'invites/MMMM2345'), { fid: 'f1', familyName: 'Smiths', by: 'mallory', expires: Timestamp.fromMillis(Date.now() + day), created: 1 })));
await t('invites cannot last longer than 8 days', () =>
  assertFails(setDoc(doc(A, 'invites/LONG2345'), { fid: 'f1', familyName: 'Smiths', by: 'alice', expires: Timestamp.fromMillis(Date.now() + 30 * day), created: 1 })));
await t('nobody can list invite codes', () => assertFails(getDocs(collection(M, 'invites'))));
await t('a code can be looked up by someone who has it', () => assertSucceeds(getDoc(doc(B, 'invites/ABCD2345'))));
await t('a code for one family cannot be used to join another', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'families/f9'), { name: 'Other', owner: 'zed', members: ['zed'], names: { zed: 'Z' }, created: 1 }));
  await assertFails(updateDoc(doc(B, 'families/f9'), { members: arrayUnion('bob'), 'names.bob': 'Bob', joinCode: 'ABCD2345' }));
});
await t('joining cannot add someone else too', () =>
  assertFails(updateDoc(doc(B, 'families/f1'), { members: arrayUnion('bob', 'mallory'), 'names.bob': 'Bob', joinCode: 'ABCD2345' })));
await t('joining cannot take over ownership', () =>
  assertFails(updateDoc(doc(B, 'families/f1'), { members: arrayUnion('bob'), 'names.bob': 'Bob', joinCode: 'ABCD2345', owner: 'bob' })));
await t('a parent with a valid code can join', () =>
  assertSucceeds(updateDoc(doc(B, 'families/f1'), { members: arrayUnion('bob'), 'names.bob': 'Bob', joinCode: 'ABCD2345' })));
await t('the new parent can read the children', () => assertSucceeds(getDoc(doc(B, 'families/f1/kids/k1'))));
await t('the new parent can delete the used invite', () => assertSucceeds(deleteDoc(doc(B, 'invites/ABCD2345'))));
await t('an expired code does not work', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'invites/OLDD2345'), { fid: 'f1', familyName: 'Smiths', by: 'alice', expires: Timestamp.fromMillis(Date.now() - day), created: 1 }));
  await assertFails(updateDoc(doc(M, 'families/f1'), { members: arrayUnion('mallory'), 'names.mallory': 'M', joinCode: 'OLDD2345' }));
});

await t('a parent cannot change the other parent\'s name', () => assertFails(updateDoc(doc(B, 'families/f1'), { 'names.alice': 'Nope' })));
await t('a parent can change their own name', () => assertSucceeds(updateDoc(doc(B, 'families/f1'), { 'names.bob': 'Robert' })));
await t('a parent can rename the family', () => assertSucceeds(updateDoc(doc(B, 'families/f1'), { name: 'The Smiths' })));
await t('a non-owner cannot remove the owner', () => assertFails(updateDoc(doc(B, 'families/f1'), { members: arrayRemove('alice') })));
await t('a non-owner cannot make themselves owner', () => assertFails(updateDoc(doc(B, 'families/f1'), { owner: 'bob' })));
await t('a non-owner cannot delete the family', () => assertFails(deleteDoc(doc(B, 'families/f1'))));
await t('a parent can leave on their own', () => assertSucceeds(updateDoc(doc(B, 'families/f1'), { members: arrayRemove('bob') })));
await t('after leaving they lose access', () => assertFails(getDoc(doc(B, 'families/f1/kids/k1'))));
await t('the owner can hand over ownership and leave', async () => {
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'families/f1'), { members: arrayUnion('bob') }));
  await assertSucceeds(updateDoc(doc(A, 'families/f1'), { members: arrayRemove('alice'), owner: 'bob' }));
});
await t('the last parent cannot leave an empty family behind', () => assertFails(updateDoc(doc(B, 'families/f1'), { members: arrayRemove('bob') })));
await t('the owner can remove another parent', async () => {
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'families/f1'), { members: arrayUnion('carol') }));
  await assertSucceeds(updateDoc(doc(B, 'families/f1'), { members: arrayRemove('carol') }));
});
await t('the owner can delete the family', () => assertSucceeds(deleteDoc(doc(B, 'families/f1'))));

// ---------- teachers and helpers ----------
await env.withSecurityRulesDisabled(async c => {
  const f = c.firestore();
  await setDoc(doc(f, 'families/h1'), { name: 'Khans', owner: 'pat', members: ['pat'], names: { pat: 'Pat' }, created: 1 });
  await setDoc(doc(f, 'families/h1/kids/ka'), { name: 'Ali', bal: 10, earned: 10, starsV: 1 });
  await setDoc(doc(f, 'families/h1/kids/kb'), { name: 'Sara', bal: 5 });
  await setDoc(doc(f, 'families/h1/items/ga'), { type: 'group', name: 'Online classes', acts: [] });
  await setDoc(doc(f, 'families/h1/items/gb'), { type: 'group', name: 'Bedtime', acts: [] });
  await setDoc(doc(f, 'families/h1/log/pl'), { kid: 'ka', type: 'earn', name: 'Made bed', pts: 2, ts: 1, pid: 'pat' });
});
const P = db('pat'), T = db('teacher');
const hInv = { fid: 'h1', familyName: 'Khans', by: 'pat', expires: Timestamp.fromMillis(Date.now() + 7 * day), created: 1, role: 'helper', label: 'Ms. Lee, math', kids: ['ka'], groups: ['ga'] };
const hDoc = { uid: 'teacher', name: 'Lee', label: 'Ms. Lee, math', kids: ['ka'], groups: ['ga'], familyName: 'Khans', code: 'TEAC2345', added: 1 };
await t('a parent can create a helper invite', () => assertSucceeds(setDoc(doc(P, 'invites/TEAC2345'), hInv)));
await t('a helper invite must name children and groups', () => assertFails(setDoc(doc(P, 'invites/TEAD2345'), { ...hInv, kids: [] })));
await t('a helper invite cannot be used to join as a parent', () =>
  assertFails(updateDoc(doc(T, 'families/h1'), { members: arrayUnion('teacher'), 'names.teacher': 'T', joinCode: 'TEAC2345' })));
await t('a helper cannot grant themselves more children than invited', () =>
  assertFails(setDoc(doc(T, 'families/h1/helpers/teacher'), { ...hDoc, kids: ['ka', 'kb'] })));
await t('a helper cannot accept an invite for someone else', () =>
  assertFails(setDoc(doc(T, 'families/h1/helpers/mallory'), { ...hDoc, uid: 'mallory' })));
await t('a helper accepts the invite', () => assertSucceeds(setDoc(doc(T, 'families/h1/helpers/teacher'), hDoc)));
await t('the helper can delete the invite they used', () => assertSucceeds(deleteDoc(doc(T, 'invites/TEAC2345'))));
await t('a helper finds their families', () => assertSucceeds(getDocs(query(collectionGroup(T, 'helpers'), where('uid', '==', 'teacher')))));
await t('nobody can list other people\'s helper roles', () => assertFails(getDocs(collectionGroup(M, 'helpers'))));
await t('a helper cannot read the family document', () => assertFails(getDoc(doc(T, 'families/h1'))));
await t('a helper can read an assigned child', () => assertSucceeds(getDoc(doc(T, 'families/h1/kids/ka'))));
await t('a helper cannot read another child', () => assertFails(getDoc(doc(T, 'families/h1/kids/kb'))));
await t('a helper can read an assigned group', () => assertSucceeds(getDoc(doc(T, 'families/h1/items/ga'))));
await t('a helper cannot read another group', () => assertFails(getDoc(doc(T, 'families/h1/items/gb'))));
await t('a helper cannot list the points menu', () => assertFails(getDocs(collection(T, 'families/h1/items'))));
await t('a helper cannot read the parents\' history', () => assertFails(getDocs(collection(T, 'families/h1/log'))));
const give = (id, o = {}) => { const b = writeBatch(T);
  b.set(doc(T, 'families/h1/log/' + id), { kid: 'ka', type: 'earn', item: 'a1', name: 'Paid attention', cat: 'Online classes', pts: 2, mins: 0, note: '', ts: Date.now(), pid: 'teacher', grp: 'ga', ...o });
  b.update(doc(T, 'families/h1/kids/' + (o.kid || 'ka')), { bal: increment(o.pts ?? 2), earned: increment(Math.max(0, o.pts ?? 2)) }); return b.commit(); };
await t('a helper gives points from their group', () => assertSucceeds(give('t1')));
await t('a helper takes points away from their group', () => { const b = writeBatch(T);
  b.set(doc(T, 'families/h1/log/t2'), { kid: 'ka', type: 'deduct', item: 'a2', name: 'Late', cat: 'Online classes', pts: -2, mins: 0, note: '', ts: Date.now(), pid: 'teacher', grp: 'ga' });
  b.update(doc(T, 'families/h1/kids/ka'), { bal: increment(-2) }); return assertSucceeds(b.commit()); });
await t('a helper cannot use a group they were not given', () => assertFails(give('t3', { grp: 'gb' })));
await t('a helper cannot give points to another child', () => assertFails(give('t4', { kid: 'kb' })));
await t('a helper cannot give huge amounts', () => assertFails(give('t5', { pts: 5000 })));
await t('a helper cannot set a balance directly', () => assertFails(updateDoc(doc(T, 'families/h1/kids/ka'), { bal: 9999 })));
await t('a helper cannot rename a child', () => assertFails(updateDoc(doc(T, 'families/h1/kids/ka'), { name: 'X' })));
await t('a helper can list their own entries', () => assertSucceeds(getDocs(query(collection(T, 'families/h1/log'), where('pid', '==', 'teacher')))));
await t('a helper cannot delete a parent\'s entry', () => assertFails(deleteDoc(doc(T, 'families/h1/log/pl'))));
await t('a helper can undo their own entry', () => assertSucceeds(deleteDoc(doc(T, 'families/h1/log/t1'))));
// A helper's own activity groups.
const og = (o = {}) => ({ type: 'group', name: 'Classroom', kids: ['ka'], acts: [{ id: 'c1', name: 'Helped a friend', pts: 3 }], order: 100, by: 'teacher', ...o });
await t('a helper makes their own group', () => assertSucceeds(setDoc(doc(T, 'families/h1/items/tg'), og())));
await t('a helper cannot make a group in someone else\'s name', () => assertFails(setDoc(doc(T, 'families/h1/items/tg2'), og({ by: 'pat' }))));
await t('a helper\'s group only covers their children', () => assertFails(setDoc(doc(T, 'families/h1/items/tg3'), og({ kids: ['kb'] }))));
await t('a helper cannot add other kinds of menu items', () => assertFails(setDoc(doc(T, 'families/h1/items/tg4'), og({ type: 'reward' }))));
await t('a helper reads their own group', () => assertSucceeds(getDoc(doc(T, 'families/h1/items/tg'))));
await t('a helper lists their own groups', () => assertSucceeds(getDocs(query(collection(T, 'families/h1/items'), where('by', '==', 'teacher')))));
await t('a helper gives points from their own group', () => assertSucceeds(give('t6', { grp: 'tg', pts: 3 })));
await t('a helper changes their own group', () => assertSucceeds(setDoc(doc(T, 'families/h1/items/tg'), og({ acts: [{ id: 'c1', name: 'Helped a friend', pts: 5 }, { id: 'c2', name: 'Talking in class', pts: -2 }] }))));
await t('a helper cannot change a parent\'s group', () => assertFails(setDoc(doc(T, 'families/h1/items/ga'), og())));
await t('a helper cannot delete a parent\'s group', () => assertFails(deleteDoc(doc(T, 'families/h1/items/ga'))));
await t('a parent sees the helper\'s group and points', async () => { await assertSucceeds(getDoc(doc(P, 'families/h1/items/tg'))); await assertSucceeds(getDoc(doc(P, 'families/h1/log/t6'))); });
await t('a helper deletes their own group', () => assertSucceeds(deleteDoc(doc(T, 'families/h1/items/tg'))));
await t('then its activities can no longer be used', () => assertFails(give('t7', { grp: 'tg' })));
await t('a helper cannot change what they may do', () => assertFails(updateDoc(doc(T, 'families/h1/helpers/teacher'), { kids: ['ka', 'kb'] })));
await t('a helper can change their own name', () => assertSucceeds(updateDoc(doc(T, 'families/h1/helpers/teacher'), { name: 'Mrs. Lee' })));
await t('a parent can see helpers', () => assertSucceeds(getDocs(collection(P, 'families/h1/helpers'))));
await t('a parent can change a helper\'s children and groups', () => assertSucceeds(updateDoc(doc(P, 'families/h1/helpers/teacher'), { kids: ['ka', 'kb'], groups: ['ga', 'gb'] })));
await t('then the helper can read the new child', () => assertSucceeds(getDoc(doc(T, 'families/h1/kids/kb'))));
await t('a parent can save email-report settings', () => assertSucceeds(setDoc(doc(P, 'families/h1/reports/ka'), { email: 'ali@example.com', freq: ['weekly'], tz: 'America/Los_Angeles' })));
await t('a helper cannot read email-report settings', () => assertFails(getDoc(doc(T, 'families/h1/reports/ka'))));
await t('a parent can remove a helper', () => assertSucceeds(deleteDoc(doc(P, 'families/h1/helpers/teacher'))));
await t('a removed helper loses access at once', () => assertFails(getDoc(doc(T, 'families/h1/kids/ka'))));

await env.cleanup();
console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
