// Самопроверка серверной логики опроса вовлечённости на ПОДСТАВНОЙ базе
// (в памяти, без Firebase и без интернета). Запуск из корня проекта:
//   node scripts/enps-selftest.mjs
// Реальных данных сотрудников здесь нет — только вымышленные.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  parseEnpsToken, getFormState, submitAnswers, createWave, importInvites, removeInvite,
  setWaveStatus, setWaveAccess, markSent, sendInviteEmails, canAccessWave, localDate,
} from '../api/_lib/enpsLogic.mjs';
import { computeEnpsStats, collectComments, spearman, ENPS_BASELINE_2025 } from '../src/enpsStats.js';
import { buildInviteMessage } from '../api/_lib/enpsMail.mjs';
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

await test('письма: уходят только не ответившим, отмечаются, при сбое не отмечаются', async () => {
  const usedId = tokens[0].split('.')[1];
  const freeId = tokens[1].split('.')[1];
  const getInv = async () => (await db.collection('enpsWaves').doc(waveId).collection('invites').doc(freeId).get()).data();
  const before = await getInv();
  const sentMail = [];
  const transporter = { sendMail: async (m) => { sentMail.push(m); } };
  const buildLink = (w, id) => `https://example.test/?enps=${w}.${id}`;
  const base = { waveId, transporter, from: 'HR <hr@example.com>', buildLink };
  const r = await sendInviteEmails(db, FieldValue, { ...base, inviteIds: [usedId, freeId, 'bad-id', freeId], kind: 'invite' });
  assert.equal(r.status, 'ok');
  assert.equal(r.sent, 1);
  assert.equal(r.skipped, 1); // ответивший пропущен; мусорный id и дубль отброшены
  assert.equal(sentMail.length, 1);
  assert.equal(sentMail[0].to, 'anna@example.com');
  assert.ok(sentMail[0].text.includes(`${waveId}.${freeId}`));
  assert.ok(sentMail[0].html.includes(`${waveId}.${freeId}`));
  let inv = await getInv();
  assert.equal(inv.sentCount, (before.sentCount || 0) + 1);
  // напоминание
  await sendInviteEmails(db, FieldValue, { ...base, inviteIds: [freeId], kind: 'reminder' });
  assert.ok(sentMail[1].text.startsWith('Напоминаем'));
  inv = await getInv();
  assert.deepEqual([inv.sentCount, inv.remindersCount], [(before.sentCount || 0) + 2, (before.remindersCount || 0) + 1]);
  // сбой почтового сервера: письмо не ушло — счётчик не растёт, ошибка не падает наружу
  const broken = { sendMail: async () => { throw new Error('SMTP down'); } };
  const f = await sendInviteEmails(db, FieldValue, { ...base, transporter: broken, inviteIds: [freeId], kind: 'invite' });
  assert.deepEqual([f.status, f.sent, f.failed], ['ok', 0, 1]);
  inv = await getInv();
  assert.equal(inv.sentCount, (before.sentCount || 0) + 2); // сбой счётчик не увеличил
});

await test('письма: нельзя больше 20 за раз и пока опрос не открыт', async () => {
  const transporter = { sendMail: async () => { throw new Error('не должно вызываться'); } };
  const base = { transporter, from: 'x', buildLink: () => 'x' };
  const many = Array.from({ length: 21 }, () => randomHex(16));
  assert.equal((await sendInviteEmails(db, FieldValue, { ...base, waveId, inviteIds: many, kind: 'invite' })).status, 'invalid');
  const draft = (await createWave(db, FieldValue, { title: 'Черновик' })).waveId;
  assert.equal((await sendInviteEmails(db, FieldValue, { ...base, waveId: draft, inviteIds: [], kind: 'invite' })).status, 'invalid');
  assert.equal((await sendInviteEmails(db, FieldValue, { ...base, waveId: 'ZZZZZZZZZZZZZZZZ', inviteIds: [], kind: 'invite' })).status, 'notFound');
});

await test('текст письма: русский и казахский, ссылка, имя экранируется в HTML', () => {
  const m = buildInviteMessage({ to: 'a@b.kz', name: '<b>Иван</b>', link: 'https://x.test/?enps=1.2', title: 'Опрос 2026', kind: 'invite', from: 'HR' });
  assert.ok(m.subject.includes('Опрос 2026'));
  assert.ok(m.text.includes('Здравствуйте') && m.text.includes('Сәлеметсіз бе'));
  assert.ok(!m.html.includes('<b>Иван</b>') && m.html.includes('&lt;b&gt;'));
  assert.ok(!m.text.includes('Напоминаем'));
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

// ── Расчёт показателей ──────────────────────────────────────────────────────
console.log('Показатели');
await test('Спирмен: известные значения, одинаковые значения, нет разброса', () => {
  assert.equal(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  assert.equal(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1);
  assert.equal(spearman([1, 1, 1, 1], [1, 2, 3, 4]), null);
  assert.equal(spearman([1, 2], [1, 2]), null);
  const r = spearman([1, 2, 2, 3], [1, 3, 2, 4]); // со связанными рангами
  assert.ok(r > 0.9 && r < 1, String(r));
});

// Выдуманный набор: 20 ответивших, известные доли.
function synth() {
  const docs = [];
  for (let i = 0; i < 20; i += 1) {
    const a = fullAnswers();
    a.growth = i < 18 ? 4 : 1;          // 18 из 20 позитивных = 90%
    a.plan = i < 16 ? 3 : 2;            // 16 из 20 = 80%
    a.effort = i < 10 ? 4 : 2;          // 10 из 20 = 50%
    a.equipment = i < 8 ? 4 : 1;        // 8 из 20 = 40%  → красный флаг «мало позитивных»
    a.atmosphere = i < 13 ? 1 : 4;      // 13 из 20 = 65% (1–2 позитив)
    a.state = i < 3 ? 5 : 2;            // риск 3 из 20 = 15%
    a.enps = i < 8 ? 10 : i < 12 ? 8 : 3; // 8 промоутеров, 4 пассивных, 8 критиков → 0
    docs.push({ answers: a, comment: i === 0 ? 'Хотелось бы больше обучения' : '', date: '2026-12-08' });
  }
  return docs;
}
await test('показатели на известном наборе: доли, eNPS, индекс, выгорание, участие', () => {
  const r = computeEnpsStats(synth(), 25);
  const q = (id) => r.questions.find((x) => x.id === id);
  assert.equal(r.n, 20);
  assert.equal(r.participation, 80);
  assert.equal(q('growth').positivePct, 90);
  assert.equal(q('plan').positivePct, 80);
  assert.equal(q('effort').positivePct, 50);
  assert.equal(q('atmosphere').positivePct, 65);
  assert.equal(q('state').riskPct, 15);
  assert.deepEqual([r.enps.promoters, r.enps.passives, r.enps.detractors, r.enps.score], [8, 4, 8, 0]);
  assert.equal(r.engagement.index, 73.3);   // (90+80+50)/3
  assert.equal(r.engagement.core, 85);      // (90+80)/2
  assert.equal(r.engagement.delta, round(85 - ENPS_BASELINE_2025.indexCore));
  assert.equal(r.burnout.pct, 15);
  assert.equal(r.burnout.delta, round(15 - ENPS_BASELINE_2025.burnoutRisk));
});
function round(x) { return Math.round(x * 10) / 10; }
await test('динамика к 2025 и красные флаги', () => {
  const r = computeEnpsStats(synth(), 25);
  const q = (id) => r.questions.find((x) => x.id === id);
  assert.equal(q('equipment').baseline, 78.1);
  assert.equal(q('equipment').delta, round(40 - 78.1));
  assert.equal(q('equipment').trend, 'down');
  assert.deepEqual(q('equipment').flags.sort(), ['drop', 'low']);
  assert.equal(q('growth').trend, 'noise');      // 90 против 93,8: меньше 5 п.п.
  assert.deepEqual(q('growth').flags, []);
  assert.equal(q('pay').baseline, null);          // несравнимый вопрос
  assert.equal(q('pay').delta, null);
  assert.deepEqual(r.burnout.flags, []);          // рост 4,9 п.п. — не флаг
});
await test('мало ответов: результаты не показываются (защита от раскрытия)', () => {
  const r = computeEnpsStats(synth().slice(0, 4), 25);
  assert.equal(r.ready, false);
  assert.equal(r.questions.length, 0);
  assert.equal(r.enps, null);
});
await test('драйверы: приоритет = разрыв × корреляция, сортировка, порог 30 ответов', () => {
  assert.equal(computeEnpsStats(synth(), 25).driversReady, false); // 20 < 30
  const docs = [];
  for (let i = 0; i < 40; i += 1) {
    const a = fullAnswers();
    const hi = i % 2 === 0;
    a.growth = hi ? 4 : 1; a.plan = hi ? 4 : 1; a.effort = hi ? 4 : 1;
    a.manager = hi ? 4 : (i % 4 === 1 ? 3 : 2); // сильно связан с вовлечённостью; позитивных 75%
    a.equipment = i % 3 === 0 ? 1 : 4; // слабо связан
    docs.push({ answers: a, comment: '', date: '2026-12-08' });
  }
  const r = computeEnpsStats(docs, 50);
  assert.equal(r.driversReady, true);
  const m = r.drivers.find((d) => d.id === 'manager');
  assert.ok(m.rho > 0.9);
  assert.equal(m.positivePct, 75);
  assert.equal(m.gap, 25);
  assert.ok(Math.abs(m.priority - m.gap * m.rho) < 0.2) // rho в выдаче округлён до сотых;
  assert.ok(r.drivers.every((d, i, arr) => i === 0 || (arr[i - 1].priority ?? -1) >= (d.priority ?? -1)));
  assert.equal(r.drivers[0].id, 'manager');
  assert.ok(!r.drivers.some((d) => d.id === 'state' || d.id === 'enps' || d.id === 'growth'));
});
await test('комментарии: только текст и дата, пустые отбрасываются', () => {
  const c = collectComments(synth());
  assert.equal(c.length, 1);
  assert.deepEqual(Object.keys(c[0]).sort(), ['date', 'text']);
});

console.log(`\nПройдено проверок: ${passed}${process.exitCode ? ' — ЕСТЬ ОШИБКИ' : ' — всё в порядке'}`);
