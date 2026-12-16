// Самопроверка серверной логики опроса вовлечённости на ПОДСТАВНОЙ базе
// (в памяти, без Firebase и без интернета). Запуск из корня проекта:
//   node scripts/enps-selftest.mjs
// Реальных данных сотрудников здесь нет — только вымышленные.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  parseEnpsToken, getFormState, submitAnswers, createWave, importInvites, removeInvite,
  setWaveStatus, setWaveAccess, markSent, canAccessWave, localDate,
} from '../api/_lib/enpsLogic.mjs';
import { ENPS_QUESTIONS, ENPS_SCORED_QUESTIONS, validateEnpsSubmission } from '../src/enpsQuestions.js';

// ── Мини-имитация Firestore ─────────────────────────────────────────────────
const FieldValue = {
  increment: (n) => ({ __inc: n }),
  serverTimestamp: () => ({ __ts: true }),
};
function applyValue(prev, v) {
  if (v && typeof v === 'object' && '__inc' in v) return (prev || 0) + v.__inc;
  if (v && typeof v === 'object' && '__ts' in v) return 'TS';
  return v;
}
function applyPatch(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = applyValue(out[k], v);
  return out;
}
let autoId = 0;
function makeDb() {
  const store = new Map(); // path -> data
  const ref = (path) => ({
    path,
    id: path.split('/').pop(),
    collection: (name) => collection(`${path}/${name}`),
    async get() { return snap(path); },
    async set(data) { store.set(path, applyPatch({}, data)); },
    async update(patch) {
      if (!store.has(path)) throw new Error('NOT_FOUND ' + path);
      store.set(path, applyPatch(store.get(path), patch));
    },
    async delete() { store.delete(path); },
  });
  const snap = (path) => ({
    exists: store.has(path),
    id: path.split('/').pop(),
    data: () => (store.has(path) ? JSON.parse(JSON.stringify(store.get(path))) : undefined),
  });
  const collection = (path) => ({
    doc: (id) => ref(`${path}/${id || 'AUTO' + (++autoId).toString().padStart(12, '0')}`),
    async get() {
      const docs = [...store.keys()]
        .filter((p) => p.startsWith(path + '/') && p.slice(path.length + 1).indexOf('/') === -1)
        .map((p) => snap(p));
      return { docs, forEach: (fn) => docs.forEach(fn) };
    },
  });
  return {
    _store: store,
    collection,
    batch() {
      const ops = [];
      return {
        set: (r, d) => ops.push(() => r.set(d)),
        update: (r, d) => ops.push(() => r.update(d)),
        async commit() { for (const op of ops) await op(); },
      };
    },
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        get: async (r) => r.get(),
        set: (r, d) => writes.push(() => r.set(d)),
        update: (r, d) => writes.push(() => r.update(d)),
        delete: (r) => writes.push(() => r.delete()),
      };
      const result = await fn(tx);
      for (const w of writes) await w();
      return result;
    },
  };
}

const randomHex = (n) => randomBytes(n).toString('hex');
const SUPER = 'owner@example.com';

function fullAnswers(overrides = {}) {
  const a = {};
  ENPS_SCORED_QUESTIONS.forEach((q) => {
    a[q.id] = q.scale === 'enps10' ? 8 : q.scale === 'atmo5' || q.scale === 'state5' ? 2 : 3;
  });
  return { ...a, ...overrides };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok  ', name);
  } catch (err) {
    console.error('  FAIL', name, '\n      ', err.message);
    process.exitCode = 1;
  }
}

// ── Анкета ──────────────────────────────────────────────────────────────────
console.log('Анкета');
await test('15 вопросов, у каждого есть русский и казахский текст', () => {
  assert.equal(ENPS_QUESTIONS.length, 15);
  ENPS_QUESTIONS.forEach((q) => { assert.ok(q.ru && q.kz, q.id); });
  assert.equal(new Set(ENPS_QUESTIONS.map((q) => q.id)).size, 15);
  assert.deepEqual(ENPS_QUESTIONS.map((q) => q.num), [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]);
});
await test('валидация: полный набор проходит, лишние поля отбрасываются', () => {
  const r = validateEnpsSubmission({ ...fullAnswers(), email: 'x@y.kz', token: 'abc' }, '  Хорошо  ');
  assert.equal(r.ok, true);
  assert.equal(r.comment, 'Хорошо');
  assert.ok(!('email' in r.answers) && !('token' in r.answers));
  assert.equal(Object.keys(r.answers).length, 14);
});
await test('валидация: не хватает ответов / значения вне шкалы / строки вместо чисел', () => {
  assert.equal(validateEnpsSubmission({}, '').ok, false);
  assert.equal(validateEnpsSubmission(fullAnswers({ enps: 11 }), '').ok, false);
  assert.equal(validateEnpsSubmission(fullAnswers({ enps: -1 }), '').ok, false);
  assert.equal(validateEnpsSubmission(fullAnswers({ pay: 5 }), '').ok, false);
  assert.equal(validateEnpsSubmission(fullAnswers({ pay: '3' }), '').ok, false);
  assert.equal(validateEnpsSubmission(fullAnswers({ atmosphere: 6 }), '').ok, false);
  assert.equal(validateEnpsSubmission(fullAnswers({ pay: 2.5 }), '').ok, false);
  assert.equal(validateEnpsSubmission(fullAnswers({ enps: 0 }), '').ok, true);
});
await test('комментарий необязателен и обрезается до 3000 символов', () => {
  assert.equal(validateEnpsSubmission(fullAnswers(), undefined).comment, '');
  assert.equal(validateEnpsSubmission(fullAnswers(), 'я'.repeat(5000)).comment.length, 3000);
});

// ── Токены ──────────────────────────────────────────────────────────────────
console.log('Токены');
await test('parseEnpsToken принимает только waveId.секрет нужного вида', () => {
  const secret = 'a'.repeat(32);
  assert.deepEqual(parseEnpsToken(`AbCdEfGhIjKlMnOpQrSt.${secret}`), { waveId: 'AbCdEfGhIjKlMnOpQrSt', secret });
  assert.equal(parseEnpsToken('../../clients.' + secret), null);
  assert.equal(parseEnpsToken('AbCdEfGhIjKlMnOpQrSt/x.' + secret), null);
  assert.equal(parseEnpsToken('AbCdEfGhIjKlMnOpQrSt.' + 'Z'.repeat(32)), null);
  assert.equal(parseEnpsToken('AbCdEfGhIjKlMnOpQrSt'), null);
  assert.equal(parseEnpsToken(undefined), null);
  assert.equal(parseEnpsToken('a.b.c'), null);
});
await test('localDate: дата по UTC+5 без времени', () => {
  assert.equal(localDate(Date.parse('2026-12-07T19:30:00Z')), '2026-12-08');
  assert.equal(localDate(Date.parse('2026-12-07T10:00:00Z')), '2026-12-07');
  assert.match(localDate(), /^\d{4}-\d{2}-\d{2}$/);
});

// ── Сквозной сценарий волны ─────────────────────────────────────────────────
console.log('Волна');
const db = makeDb();
let waveId;
let tokens = [];

await test('создание волны', async () => {
  const r = await createWave(db, FieldValue, { title: '  Опрос вовлечённости 2026 ', createdBy: SUPER });
  assert.equal(r.status, 'ok');
  waveId = r.waveId;
  const w = (await db.collection('enpsWaves').doc(waveId).get()).data();
  assert.equal(w.status, 'draft');
  assert.equal(w.title, 'Опрос вовлечённости 2026');
  assert.deepEqual(w.allowedEmails, []);
  assert.equal((await createWave(db, FieldValue, { title: '   ' })).status, 'invalid');
});

await test('загрузка сотрудников: дубли и неверные почты пропускаются', async () => {
  const r = await importInvites(db, FieldValue, {
    waveId, randomHex,
    people: [
      { fio: 'Тестов Тест', email: 'Test.One@example.com' },
      { fio: 'Образцова Анна', email: 'anna@example.com' },
      { fio: 'Дубль Тестов', email: 'test.one@EXAMPLE.com' },
      { fio: 'Без Почты', email: 'not-an-email' },
      { fio: '', email: 'empty@example.com' },
      { fio: 'Третий Сотрудник', email: 'third@example.com' },
    ],
  });
  assert.equal(r.status, 'ok');
  assert.equal(r.added, 3);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['duplicate', 'invalid', 'invalid']);
  const w = (await db.collection('enpsWaves').doc(waveId).get()).data();
  assert.equal(w.invitedCount, 3);
  // повторная загрузка того же списка ничего не добавляет
  const again = await importInvites(db, FieldValue, { waveId, randomHex, people: [{ fio: 'Тестов Тест', email: 'test.one@example.com' }] });
  assert.equal(again.added, 0);
  const inv = await db.collection('enpsWaves').doc(waveId).collection('invites').get();
  tokens = inv.docs.map((d) => `${waveId}.${d.id}`);
  assert.equal(tokens.length, 3);
  tokens.forEach((t) => assert.ok(parseEnpsToken(t), 'токен разбирается'));
});

await test('открыть опрос без списка нельзя, со списком — можно; пока draft ответы не принимаются', async () => {
  const empty = (await createWave(db, FieldValue, { title: 'Пустая' })).waveId;
  assert.equal((await setWaveStatus(db, FieldValue, { waveId: empty, status: 'open' })).status, 'invalid');
  const early = await submitAnswers(db, FieldValue, { token: tokens[0], answers: fullAnswers(), comment: '' });
  assert.equal(early.status, 'notOpen');
  const st = await getFormState(db, tokens[0]);
  assert.deepEqual([st.status, st.waveStatus, st.used], ['ok', 'draft', false]);
  assert.equal((await setWaveStatus(db, FieldValue, { waveId, status: 'closed' })).status, 'invalid'); // draft → closed нельзя
  assert.equal((await setWaveStatus(db, FieldValue, { waveId, status: 'open' })).status, 'ok');
});

await test('ответ сохраняется анонимно, ссылка помечается использованной', async () => {
  const r = await submitAnswers(db, FieldValue, {
    token: tokens[0], answers: fullAnswers({ enps: 9 }), comment: 'Хотелось бы больше обучения',
    nowMs: Date.parse('2026-12-08T04:12:33Z'),
  });
  assert.equal(r.status, 'ok');
  const answers = await db.collection('enpsWaves').doc(waveId).collection('answers').get();
  assert.equal(answers.docs.length, 1);
  const a = answers.docs[0].data();
  assert.deepEqual(Object.keys(a).sort(), ['answers', 'comment', 'date']);
  assert.equal(a.date, '2026-12-08');
  assert.equal(a.answers.enps, 9);
  // ни токена, ни имени, ни почты — нигде в документе ответа и в его пути
  const dump = JSON.stringify(a) + answers.docs[0].id;
  ['Тестов', 'test.one', 'example.com', tokens[0].split('.')[1]].forEach((s) => {
    assert.ok(!dump.includes(s), `в ответе не должно быть «${s}»`);
  });
  const w = (await db.collection('enpsWaves').doc(waveId).get()).data();
  assert.equal(w.answeredCount, 1);
  const st = await getFormState(db, tokens[0]);
  assert.equal(st.used, true);
});

await test('повторная отправка по той же ссылке не создаёт второй ответ', async () => {
  const r = await submitAnswers(db, FieldValue, { token: tokens[0], answers: fullAnswers(), comment: '' });
  assert.equal(r.status, 'used');
  const answers = await db.collection('enpsWaves').doc(waveId).collection('answers').get();
  assert.equal(answers.docs.length, 1);
});

await test('неполный ответ отклоняется и НЕ сжигает ссылку', async () => {
  const bad = fullAnswers();
  delete bad.manager;
  const r = await submitAnswers(db, FieldValue, { token: tokens[1], answers: bad, comment: '' });
  assert.equal(r.status, 'invalid');
  assert.deepEqual(r.missing, ['manager']);
  assert.equal((await getFormState(db, tokens[1])).used, false);
});

await test('чужая / выдуманная ссылка не открывается', async () => {
  const fake = `${waveId}.${'b'.repeat(32)}`;
  assert.equal((await getFormState(db, fake)).status, 'notFound');
  assert.equal((await submitAnswers(db, FieldValue, { token: fake, answers: fullAnswers(), comment: '' })).status, 'notFound');
  assert.equal((await submitAnswers(db, FieldValue, { token: `XXXXXXXXXXXXXXXXXXXX.${'a'.repeat(32)}`, answers: fullAnswers(), comment: '' })).status, 'notFound');
});

await test('удалять можно только неиспользованное приглашение', async () => {
  const usedId = tokens[0].split('.')[1];
  const freeId = tokens[2].split('.')[1];
  assert.equal((await removeInvite(db, FieldValue, { waveId, inviteId: usedId })).status, 'used');
  assert.equal((await removeInvite(db, FieldValue, { waveId, inviteId: freeId })).status, 'ok');
  assert.equal((await removeInvite(db, FieldValue, { waveId, inviteId: freeId })).status, 'notFound');
  assert.equal((await removeInvite(db, FieldValue, { waveId, inviteId: '../x' })).status, 'notFound');
  const w = (await db.collection('enpsWaves').doc(waveId).get()).data();
  assert.equal(w.invitedCount, 2);
});

await test('отметка «письмо отправлено» и напоминание', async () => {
  const id = tokens[1].split('.')[1];
  await markSent(db, FieldValue, { waveId, inviteIds: [id], kind: 'invite' });
  await markSent(db, FieldValue, { waveId, inviteIds: [id, 'bad'], kind: 'reminder' });
  const inv = (await db.collection('enpsWaves').doc(waveId).collection('invites').doc(id).get()).data();
  assert.equal(inv.sentCount, 2);
  assert.equal(inv.remindersCount, 1);
  assert.equal(inv.lastSentAt, 'TS');
});

await test('после закрытия ответы не принимаются; открыть заново можно', async () => {
  assert.equal((await setWaveStatus(db, FieldValue, { waveId, status: 'closed' })).status, 'ok');
  const r = await submitAnswers(db, FieldValue, { token: tokens[1], answers: fullAnswers(), comment: '' });
  assert.equal(r.status, 'notOpen');
  assert.equal((await getFormState(db, tokens[1])).waveStatus, 'closed');
  assert.equal((await setWaveStatus(db, FieldValue, { waveId, status: 'open' })).status, 'ok');
  assert.equal((await submitAnswers(db, FieldValue, { token: tokens[1], answers: fullAnswers(), comment: '' })).status, 'ok');
  const w = (await db.collection('enpsWaves').doc(waveId).get()).data();
  assert.equal(w.answeredCount, 2);
  assert.equal((await setWaveStatus(db, FieldValue, { waveId, status: 'bogus' })).status, 'invalid');
});

await test('доступ: суперадмин и email из allowedEmails', async () => {
  const r = await setWaveAccess(db, { waveId, emails: ['Hr.Helper@example.com', 'hr.helper@example.com', 'bad'] });
  assert.deepEqual(r.allowedEmails, ['hr.helper@example.com']);
  const w = (await db.collection('enpsWaves').doc(waveId).get()).data();
  assert.equal(canAccessWave(w, SUPER, SUPER), true);
  assert.equal(canAccessWave(w, 'hr.helper@example.com', SUPER), true);
  assert.equal(canAccessWave(w, 'stranger@example.com', SUPER), false);
  assert.equal(canAccessWave(w, undefined, SUPER), false);
});

console.log(`\nПройдено проверок: ${passed}${process.exitCode ? ' — ЕСТЬ ОШИБКИ' : ' — всё в порядке'}`);
