import { validateEnpsSubmission } from '../../src/enpsQuestions.js';
import { buildInviteMessage } from './enpsMail.mjs';

// Опрос вовлечённости (eNPS) — серверная логика БЕЗ привязки к req/res, чтобы
// её можно было проверять тестом на подставной базе (scripts/enps-selftest.mjs).
// Каждая функция получает db и FieldValue снаружи (в проде — Admin SDK).
//
// Модель данных (всё пишется ТОЛЬКО отсюда, через Admin SDK):
//   enpsWaves/{waveId}                — волна: title, status, allowedEmails, счётчики
//   enpsWaves/{waveId}/invites/{secret} — приглашение. ID документа = секретная
//                                       часть личной ссылки. Хранит ФИО/почту
//                                       и флаг used — но НЕ ответы.
//   enpsWaves/{waveId}/answers/{auto} — ответ. Случайный ID, только числа,
//                                       комментарий и ДАТА (без времени).
//                                       Ни токена, ни почты, ни имени.
//
// Честная оговорка по анонимности: флаг used и ответ пишутся одной
// транзакцией (иначе двойная отправка по одной ссылке). Из-за этого у двух
// документов совпадает служебное время записи Firestore. Через консоль и
// клиентский SDK оно не видно; увидеть его может только тот, у кого есть
// ключ сервис-аккаунта (Admin SDK / REST). Поэтому ключ нельзя раздавать.

export const WAVE_STATUSES = ['draft', 'open', 'closed'];
const WAVE_ID_RE = /^[A-Za-z0-9]{10,40}$/;
const SECRET_RE = /^[a-f0-9]{32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_PEOPLE_PER_CALL = 2000;
const BATCH_SIZE = 400;

export function parseEnpsToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [waveId, secret] = parts;
  if (!WAVE_ID_RE.test(waveId) || !SECRET_RE.test(secret)) return null;
  return { waveId, secret };
}

export function isValidWaveId(waveId) {
  return typeof waveId === 'string' && WAVE_ID_RE.test(waveId);
}

// Дата по Астане/Ташкенту (UTC+5) в формате ГГГГ-ММ-ДД. Только дата, без
// времени: порядок отправки ответов не должен совпадать с порядком отметок.
export function localDate(nowMs = Date.now()) {
  return new Date(nowMs + 5 * 3600 * 1000).toISOString().slice(0, 10);
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmail(email) {
  return EMAIL_RE.test(normalizeEmail(email));
}

function waveRef(db, waveId) {
  return db.collection('enpsWaves').doc(waveId);
}

// ── Публичная часть (по личному токену, без входа) ──────────────────────────

// Что показать сотруднику при открытии ссылки. Ответы и чужие данные сюда
// не попадают: только название волны, её статус и «ссылка уже использована».
export async function getFormState(db, token) {
  const parsed = parseEnpsToken(token);
  if (!parsed) return { status: 'notFound' };
  const waveSnap = await waveRef(db, parsed.waveId).get();
  if (!waveSnap.exists) return { status: 'notFound' };
  const inviteSnap = await waveRef(db, parsed.waveId).collection('invites').doc(parsed.secret).get();
  if (!inviteSnap.exists) return { status: 'notFound' };
  const wave = waveSnap.data();
  return {
    status: 'ok',
    waveStatus: wave.status,
    title: wave.title || '',
    used: inviteSnap.data().used === true,
  };
}

export async function submitAnswers(db, FieldValue, { token, answers, comment, nowMs = Date.now() }) {
  const parsed = parseEnpsToken(token);
  if (!parsed) return { status: 'notFound' };

  const checked = validateEnpsSubmission(answers, comment);
  if (!checked.ok) return { status: 'invalid', missing: checked.missing };

  const wRef = waveRef(db, parsed.waveId);
  const iRef = wRef.collection('invites').doc(parsed.secret);
  const aRef = wRef.collection('answers').doc();

  return db.runTransaction(async (tx) => {
    const waveSnap = await tx.get(wRef);
    if (!waveSnap.exists) return { status: 'notFound' };
    const inviteSnap = await tx.get(iRef);
    if (!inviteSnap.exists) return { status: 'notFound' };

    if (inviteSnap.data().used === true) return { status: 'used' };
    const waveStatus = waveSnap.data().status;
    if (waveStatus !== 'open') return { status: 'notOpen', waveStatus };

    const date = localDate(nowMs);
    tx.update(iRef, { used: true, usedDate: date });
    tx.set(aRef, { answers: checked.answers, comment: checked.comment, date });
    tx.update(wRef, { answeredCount: FieldValue.increment(1) });
    return { status: 'ok' };
  });
}

// ── Администрирование (вызывающий уже проверен по idToken) ──────────────────

export function canAccessWave(wave, email, superadminEmail) {
  if (!email) return false;
  if (email === superadminEmail) return true;
  return Array.isArray(wave?.allowedEmails) && wave.allowedEmails.includes(email);
}

export async function createWave(db, FieldValue, { title, createdBy }) {
  const cleanTitle = String(title || '').trim().slice(0, 120);
  if (!cleanTitle) return { status: 'invalid', error: 'Укажите название опроса.' };
  const ref = db.collection('enpsWaves').doc();
  await ref.set({
    title: cleanTitle,
    status: 'draft',
    allowedEmails: [],
    invitedCount: 0,
    answeredCount: 0,
    createdBy: createdBy || '',
    createdAt: FieldValue.serverTimestamp(),
  });
  return { status: 'ok', waveId: ref.id };
}

function newSecret(cryptoRandomHex) {
  return cryptoRandomHex(16);
}

// people: [{ fio, email }]. Дубли по почте (и внутри списка, и с уже
// загруженными) пропускаются. Возвращает счётчики и список пропущенных.
export async function importInvites(db, FieldValue, { waveId, people, randomHex }) {
  if (!Array.isArray(people) || people.length === 0) {
    return { status: 'invalid', error: 'Список сотрудников пуст.' };
  }
  if (people.length > MAX_PEOPLE_PER_CALL) {
    return { status: 'invalid', error: `За один раз можно загрузить не больше ${MAX_PEOPLE_PER_CALL} человек.` };
  }
  const wRef = waveRef(db, waveId);
  const waveSnap = await wRef.get();
  if (!waveSnap.exists) return { status: 'notFound' };

  const existing = await wRef.collection('invites').get();
  const seen = new Set();
  existing.forEach((d) => seen.add(d.data().emailLower));

  const toAdd = [];
  const skipped = [];
  people.forEach((p, i) => {
    const fio = String(p?.fio || '').trim().slice(0, 200);
    const email = normalizeEmail(p?.email);
    if (!fio || !isValidEmail(email)) {
      skipped.push({ row: i + 1, reason: 'invalid', fio, email });
      return;
    }
    if (seen.has(email)) {
      skipped.push({ row: i + 1, reason: 'duplicate', fio, email });
      return;
    }
    seen.add(email);
    toAdd.push({ fio, email });
  });

  for (let i = 0; i < toAdd.length; i += BATCH_SIZE) {
    const batch = db.batch();
    toAdd.slice(i, i + BATCH_SIZE).forEach(({ fio, email }) => {
      const secret = newSecret(randomHex);
      batch.set(wRef.collection('invites').doc(secret), {
        fio,
        email,
        emailLower: email,
        used: false,
        usedDate: null,
        sentCount: 0,
        remindersCount: 0,
        lastSentAt: null,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    await batch.commit();
  }
  if (toAdd.length > 0) {
    await wRef.update({ invitedCount: FieldValue.increment(toAdd.length) });
  }
  return { status: 'ok', added: toAdd.length, skipped };
}

// Удалять можно только неиспользованное приглашение (например, сотрудник
// уволился) — использованное удалять нельзя, иначе сломается учёт явки.
export async function removeInvite(db, FieldValue, { waveId, inviteId }) {
  if (!SECRET_RE.test(String(inviteId || ''))) return { status: 'notFound' };
  const wRef = waveRef(db, waveId);
  const iRef = wRef.collection('invites').doc(inviteId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(iRef);
    if (!snap.exists) return { status: 'notFound' };
    if (snap.data().used === true) return { status: 'used' };
    tx.delete(iRef);
    tx.update(wRef, { invitedCount: FieldValue.increment(-1) });
    return { status: 'ok' };
  });
}

const ALLOWED_TRANSITIONS = {
  draft: ['open'],
  open: ['closed'],
  closed: ['open'],
};

export async function setWaveStatus(db, FieldValue, { waveId, status }) {
  if (!WAVE_STATUSES.includes(status)) return { status: 'invalid', error: 'Неизвестный статус.' };
  const wRef = waveRef(db, waveId);
  const snap = await wRef.get();
  if (!snap.exists) return { status: 'notFound' };
  const wave = snap.data();
  if (wave.status === status) return { status: 'ok', unchanged: true };
  if (!ALLOWED_TRANSITIONS[wave.status]?.includes(status)) {
    return { status: 'invalid', error: 'Так менять статус нельзя.' };
  }
  if (status === 'open' && !(wave.invitedCount > 0)) {
    return { status: 'invalid', error: 'Сначала загрузите список сотрудников.' };
  }
  const patch = { status };
  if (status === 'open') patch.openedAt = FieldValue.serverTimestamp();
  if (status === 'closed') patch.closedAt = FieldValue.serverTimestamp();
  await wRef.update(patch);
  return { status: 'ok' };
}

export async function setWaveAccess(db, { waveId, emails }) {
  if (!Array.isArray(emails)) return { status: 'invalid', error: 'Некорректный список.' };
  const clean = [...new Set(emails.map(normalizeEmail).filter(isValidEmail))].slice(0, 50);
  const wRef = waveRef(db, waveId);
  const snap = await wRef.get();
  if (!snap.exists) return { status: 'notFound' };
  await wRef.update({ allowedEmails: clean });
  return { status: 'ok', allowedEmails: clean };
}

// Отметка «письмо отправлено» (счётчики на приглашениях).
export async function markSent(db, FieldValue, { waveId, inviteIds, kind }) {
  if (!Array.isArray(inviteIds) || inviteIds.length === 0) return { status: 'ok', marked: 0 };
  const ids = inviteIds.filter((id) => SECRET_RE.test(String(id))).slice(0, 2000);
  const wRef = waveRef(db, waveId);
  let marked = 0;
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = db.batch();
    ids.slice(i, i + BATCH_SIZE).forEach((id) => {
      const patch = { sentCount: FieldValue.increment(1), lastSentAt: FieldValue.serverTimestamp() };
      if (kind === 'reminder') patch.remindersCount = FieldValue.increment(1);
      batch.update(wRef.collection('invites').doc(id), patch);
      marked += 1;
    });
    await batch.commit();
  }
  return { status: 'ok', marked };
}

// Отправка писем-приглашений и напоминаний по SMTP. transporter приходит
// снаружи (в проде — nodemailer, в тесте — подставной), buildLink собирает
// личную ссылку. Письма уходят только волне в статусе «Идёт» и только тем, кто
// ещё не ответил; успешно отправленным сразу ставится отметка. Часть писем
// может не уйти — это не ошибка всей пачки: возвращаем sent и failed.
const MAX_SEND_PER_CALL = 20;

export async function sendInviteEmails(db, FieldValue, { waveId, inviteIds, kind, transporter, from, buildLink }) {
  const wRef = waveRef(db, waveId);
  const wSnap = await wRef.get();
  if (!wSnap.exists) return { status: 'notFound' };
  const wave = wSnap.data();
  if (wave.status !== 'open') return { status: 'invalid', error: 'Сначала откройте опрос: письма уходят только пока он идёт.' };
  if (!Array.isArray(inviteIds)) return { status: 'invalid', error: 'Не выбраны получатели.' };

  const ids = [...new Set(inviteIds.map(String).filter((id) => SECRET_RE.test(id)))];
  if (ids.length > MAX_SEND_PER_CALL) return { status: 'invalid', error: `За один раз можно отправить не больше ${MAX_SEND_PER_CALL} писем.` };

  const sentIds = [];
  const failedIds = [];
  const skippedIds = [];
  for (const id of ids) {
    const iRef = wRef.collection('invites').doc(id);
    const snap = await iRef.get();
    const inv = snap.exists ? snap.data() : null;
    if (!inv || inv.used || !EMAIL_RE.test(String(inv.email || ''))) {
      skippedIds.push(id);
      continue;
    }
    try {
      await transporter.sendMail(buildInviteMessage({
        to: inv.email, name: inv.fio, link: buildLink(waveId, id),
        title: wave.title, kind: kind === 'reminder' ? 'reminder' : 'invite', from,
      }));
      const patch = { sentCount: FieldValue.increment(1), lastSentAt: FieldValue.serverTimestamp() };
      if (kind === 'reminder') patch.remindersCount = FieldValue.increment(1);
      await iRef.update(patch);
      sentIds.push(id);
    } catch (err) {
      console.error('[enps:send-emails] send failed for invite', id, err && err.message);
      failedIds.push(id);
    }
  }
  return { status: 'ok', sent: sentIds.length, failed: failedIds.length, skipped: skippedIds.length, failedIds };
}
