// Security-rule tests for custody: lots (holdings), hand-overs (transfers) and config.
// Needs the Firestore emulator: `npm test` from this folder starts it, runs these, and stops it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, before, after, beforeEach } from 'node:test';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, addDoc, collection, query, where, writeBatch, increment, serverTimestamp } from 'firebase/firestore';

const ADMIN = '202301050@dau.ac.in';
const ANANYA = '202301077@dau.ac.in'; // holds the lots
const MEERA = '202501101@dau.ac.in';  // receives
const KABIR = '202502210@dau.ac.in';  // bystander
const R = 'loan1';
const ESP = `${R}__c_esp`, SERVO = `${R}__c_servo`;

let env;
const as = email => env.authenticatedContext(email.split('@')[0], { email, email_verified: true }).firestore();
const seed = fn => env.withSecurityRulesDisabled(ctx => fn(ctx.firestore()));
const lot = (cid, name, qty, more = {}) => ({
  componentId: cid, name, requestId: R, rootId: `${R}__${cid}`, parentId: '', transferId: '',
  holderEmail: ANANYA, holderName: 'Ananya', fromEmail: '', fromName: '', qty, originalQty: qty, returns: [],
  status: 'active', dueDate: '2030-01-10', note: '', createdAt: '2029-12-01T00:00:00Z', updatedAt: '2029-12-01T00:00:00Z', ...more,
});
// What the app's planOffer() writes.
const offer = (holdingId, src, qty, to, more = {}) => ({
  holdingId, requestId: src.requestId, rootId: src.rootId, componentId: src.componentId, name: src.name, qty,
  fromEmail: ANANYA, fromName: 'Ananya', toEmail: to, toName: '', note: 'for the demo', dueDate: src.dueDate,
  needsApproval: false, status: 'pending', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...more,
});
// What the app's planAnswer('accept') writes when custody moves directly.
function acceptBatch(db, tid, t, { childQty = t.qty, take = t.qty, skipLot = false, skipChild = false } = {}) {
  const b = writeBatch(db);
  b.update(doc(db, 'transfers', tid), { toName: 'Meera', status: 'done', acceptedAt: serverTimestamp(), doneAt: serverTimestamp(), updatedAt: serverTimestamp() });
  if (!skipChild) b.set(doc(db, 'holdings', `t_${tid}`), {
    componentId: t.componentId, name: t.name, requestId: t.requestId, rootId: t.rootId, parentId: t.holdingId, transferId: tid,
    holderEmail: MEERA, holderName: 'Meera', fromEmail: t.fromEmail, fromName: t.fromName, qty: childQty, originalQty: childQty,
    returns: [], status: 'active', dueDate: t.dueDate, note: t.note, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  if (!skipLot) b.update(doc(db, 'holdings', t.holdingId), { qty: increment(-take), lastTransferId: tid, updatedAt: serverTimestamp() });
  return b.commit();
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-ehc',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async db => {
    await setDoc(doc(db, 'admins', ADMIN), { addedBy: 'setup' });
    await setDoc(doc(db, 'components', 'c_esp'), { name: 'ESP32', totalQty: 8, availableQty: 4, kind: 'returnable' });
    await setDoc(doc(db, 'components', 'c_servo'), { name: 'SG90', totalQty: 20, availableQty: 12, kind: 'returnable', forwardApproval: true });
    await setDoc(doc(db, 'holdings', ESP), lot('c_esp', 'ESP32', 2));
    await setDoc(doc(db, 'holdings', SERVO), lot('c_servo', 'SG90', 4));
  });
});

const seedOffer = async (tid, holdingId, qty, more = {}) => {
  const src = lot(holdingId === ESP ? 'c_esp' : 'c_servo', holdingId === ESP ? 'ESP32' : 'SG90', 0);
  const t = { ...offer(holdingId, src, qty, MEERA, more), createdAt: '2029-12-02T00:00:00Z', updatedAt: '2029-12-02T00:00:00Z' };
  await seed(db => setDoc(doc(db, 'transfers', tid), t));
  return t;
};
const qtyOf = async id => { let q; await seed(async db => { q = (await getDoc(doc(db, 'holdings', id))).data().qty; }); return q; };

/* ---------- reading ---------- */
test('holders read their own lots, not other people’s', async () => {
  await assertSucceeds(getDoc(doc(as(ANANYA), 'holdings', ESP)));
  await assertFails(getDoc(doc(as(MEERA), 'holdings', ESP)));
  await assertSucceeds(getDocs(query(collection(as(ANANYA), 'holdings'), where('holderEmail', '==', ANANYA))));
  await assertFails(getDocs(collection(as(ANANYA), 'holdings')));
  await assertSucceeds(getDocs(query(collection(as(ADMIN), 'holdings'), where('status', '==', 'active'))));
});
test('hand-overs are visible to the two people involved and the core team', async () => {
  await seedOffer('T1', ESP, 1);
  await assertSucceeds(getDoc(doc(as(ANANYA), 'transfers', 'T1')));
  await assertSucceeds(getDoc(doc(as(MEERA), 'transfers', 'T1')));
  await assertFails(getDoc(doc(as(KABIR), 'transfers', 'T1')));
  await assertSucceeds(getDocs(query(collection(as(MEERA), 'transfers'), where('toEmail', '==', MEERA))));
  await assertSucceeds(getDocs(query(collection(as(ANANYA), 'transfers'), where('fromEmail', '==', ANANYA))));
  await assertFails(getDocs(collection(as(MEERA), 'transfers')));
  await assertSucceeds(getDocs(query(collection(as(ADMIN), 'transfers'), where('status', 'in', ['pending', 'accepted']))));
});

/* ---------- offering ---------- */
test('a holder can offer units from their own lot', async () => {
  const src = lot('c_esp', 'ESP32', 2);
  await assertSucceeds(addDoc(collection(as(ANANYA), 'transfers'), offer(ESP, src, 2, MEERA)));
});
test('offers are refused when they don’t match the lot or the person', async () => {
  const src = lot('c_esp', 'ESP32', 2);
  const db = as(ANANYA);
  await assertFails(addDoc(collection(db, 'transfers'), offer(ESP, src, 3, MEERA)), 'more than the lot holds');
  await assertFails(addDoc(collection(db, 'transfers'), offer(ESP, src, 1, ANANYA)), 'to yourself');
  await assertFails(addDoc(collection(db, 'transfers'), offer(ESP, src, 1, 'someone@gmail.com')), 'outside the college');
  await assertFails(addDoc(collection(db, 'transfers'), offer(ESP, src, 1, MEERA, { status: 'done' })), 'already done');
  await assertFails(addDoc(collection(db, 'transfers'), offer(ESP, src, 1, MEERA, { componentId: 'c_servo' })), 'wrong part');
  await assertFails(addDoc(collection(as(KABIR), 'transfers'), offer(ESP, src, 1, MEERA, { fromEmail: KABIR })), 'not their lot');
  await assertFails(addDoc(collection(db, 'transfers'), offer(ESP, src, 1, MEERA, { createdAt: '2020-01-01' })), 'backdated');
});
test('approval flag must follow the part and the setting', async () => {
  const servo = lot('c_servo', 'SG90', 4), esp = lot('c_esp', 'ESP32', 2);
  const db = as(ANANYA);
  await assertFails(addDoc(collection(db, 'transfers'), offer(SERVO, servo, 1, MEERA, { needsApproval: false })), 'flagged part skips approval');
  await assertSucceeds(addDoc(collection(db, 'transfers'), offer(SERVO, servo, 1, MEERA, { needsApproval: true })));
  await seed(d => setDoc(doc(d, 'config', 'inventory'), { forwardApproval: 'always' }));
  await assertFails(addDoc(collection(db, 'transfers'), offer(ESP, esp, 1, MEERA, { needsApproval: false })), 'always');
  await assertSucceeds(addDoc(collection(db, 'transfers'), offer(ESP, esp, 1, MEERA, { needsApproval: true })));
  await seed(d => setDoc(doc(d, 'config', 'inventory'), { forwardApproval: 'never' }));
  await assertSucceeds(addDoc(collection(db, 'transfers'), offer(SERVO, servo, 1, MEERA, { needsApproval: false })));
});

/* ---------- accepting ---------- */
test('the receiver accepts and custody moves in one batch', async () => {
  const t = await seedOffer('T1', ESP, 1);
  await assertSucceeds(acceptBatch(as(MEERA), 'T1', t));
  assert.equal(await qtyOf(ESP), 1);
  assert.equal(await qtyOf('t_T1'), 1);
});
test('custody can’t move halfway or by the wrong amount', async () => {
  const t = await seedOffer('T1', ESP, 1);
  await assertFails(acceptBatch(as(MEERA), 'T1', t, { skipLot: true }), 'giver keeps the units');
  await assertFails(acceptBatch(as(MEERA), 'T1', t, { skipChild: true }), 'no lot for the receiver');
  await assertFails(acceptBatch(as(MEERA), 'T1', t, { childQty: 2, take: 1 }), 'receiver takes more');
  await assertFails(acceptBatch(as(MEERA), 'T1', t, { take: 2 }), 'giver loses more');
  await assertFails(acceptBatch(as(KABIR), 'T1', t), 'someone else accepts');
  assert.equal(await qtyOf(ESP), 2);
});
test('accepting fails if the giver no longer has enough', async () => {
  const t = await seedOffer('T1', ESP, 2);
  await seed(d => updateDoc(doc(d, 'holdings', ESP), { qty: 1 }));
  await assertFails(acceptBatch(as(MEERA), 'T1', t));
});
test('a settled hand-over can’t be replayed', async () => {
  const t = await seedOffer('T1', ESP, 1);
  await assertSucceeds(acceptBatch(as(MEERA), 'T1', t));
  await assertFails(acceptBatch(as(MEERA), 'T1', t));
  assert.equal(await qtyOf(ESP), 1);
});
test('parts needing approval: the receiver can only accept until the core team approves', async () => {
  const t = await seedOffer('T2', SERVO, 2, { needsApproval: true });
  await assertFails(acceptBatch(as(MEERA), 'T2', t));
  await assertSucceeds(updateDoc(doc(as(MEERA), 'transfers', 'T2'), { toName: 'Meera', status: 'accepted', acceptedAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  const t3 = await seedOffer('T3', SERVO, 1, { needsApproval: true, approvedAt: '2029-12-03T00:00:00Z', approvedBy: ADMIN });
  await assertSucceeds(acceptBatch(as(MEERA), 'T3', t3));
});
test('decline and withdraw', async () => {
  await seedOffer('T1', ESP, 1);
  await assertFails(updateDoc(doc(as(ANANYA), 'transfers', 'T1'), { status: 'declined', toName: '', decidedAt: serverTimestamp(), updatedAt: serverTimestamp() }), 'giver can’t decline');
  await assertSucceeds(updateDoc(doc(as(MEERA), 'transfers', 'T1'), { status: 'declined', toName: 'Meera', replyNote: 'have one', decidedAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  await seedOffer('T2', ESP, 1);
  await assertFails(updateDoc(doc(as(MEERA), 'transfers', 'T2'), { status: 'cancelled', decidedAt: serverTimestamp(), updatedAt: serverTimestamp() }), 'receiver can’t withdraw');
  await assertSucceeds(updateDoc(doc(as(ANANYA), 'transfers', 'T2'), { status: 'cancelled', decidedAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as(ANANYA), 'transfers', 'T2'), { status: 'pending', updatedAt: serverTimestamp() }), 'no reopening');
});

/* ---------- things members can never do ---------- */
test('members can’t make or grow lots on their own', async () => {
  const db = as(MEERA);
  await assertFails(setDoc(doc(db, 'holdings', 't_FAKE'), { ...lot('c_esp', 'ESP32', 5), holderEmail: MEERA, transferId: 'FAKE', parentId: ESP, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as(ANANYA), 'holdings', ESP), { qty: 10 }));
  await assertFails(updateDoc(doc(as(ANANYA), 'holdings', ESP), { holderEmail: MEERA }));
  await assertFails(updateDoc(doc(as(ANANYA), 'holdings', ESP), { status: 'closed' }));
});
test('only the core team changes settings, and only to known values', async () => {
  await assertFails(setDoc(doc(as(ANANYA), 'config', 'inventory'), { forwardApproval: 'never' }));
  await assertSucceeds(getDoc(doc(as(ANANYA), 'config', 'inventory')));
  await assertSucceeds(setDoc(doc(as(ADMIN), 'config', 'inventory'), { forwardApproval: 'always' }));
  await assertFails(setDoc(doc(as(ADMIN), 'config', 'inventory'), { forwardApproval: 'sometimes' }));
  await assertFails(getDoc(doc(as(ANANYA), 'transferPrivate', 'T1')));
});
test('the core team records returns and confirms hand-overs', async () => {
  const db = as(ADMIN);
  await assertSucceeds(updateDoc(doc(db, 'holdings', ESP), { qty: 1, returns: [{ back: 1, lost: 0, at: '2029-12-05T00:00:00Z', by: ADMIN }] }));
  await seedOffer('T1', SERVO, 1, { needsApproval: true, status: 'accepted' });
  const b = writeBatch(db);
  b.update(doc(db, 'transfers', 'T1'), { status: 'done', doneAt: '2029-12-05T00:00:00Z', approvedBy: ADMIN, approvedAt: '2029-12-05T00:00:00Z' });
  b.set(doc(db, 'holdings', 't_T1'), { ...lot('c_servo', 'SG90', 1), holderEmail: MEERA, parentId: SERVO, transferId: 'T1' });
  b.update(doc(db, 'holdings', SERVO), { qty: 3, lastTransferId: 'T1' });
  await assertSucceeds(b.commit());
});

