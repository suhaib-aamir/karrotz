// Security rules tests. Run with: npm run test:rules
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where,
  arrayUnion, arrayRemove, Timestamp
} from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-family-points',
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

await env.cleanup();
console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
