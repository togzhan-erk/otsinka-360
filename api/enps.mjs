import { randomBytes } from 'node:crypto';
import { getAdminAuth, getAdminDb, SUPERADMIN_EMAIL, FieldValue } from './_lib/firebaseAdmin.mjs';
import {
  getFormState, submitAnswers, canAccessWave, createWave, importInvites, removeInvite,
  setWaveStatus, setWaveAccess, markSent, sendInviteEmails, isValidWaveId,
} from './_lib/enpsLogic.mjs';

// Опрос вовлечённости (eNPS) — единый роутер модуля, по тому же принципу, что
// api/talent.mjs. Существующие файлы и маршруты не трогаются.
//
// Публично (по личному токену из ссылки, без входа):
//   GET  /api/enps?action=form&token=<waveId>.<secret>   — состояние формы
//   POST /api/enps {action:'submit', token, answers, comment}
// Для админки (idToken + доступ: суперадмин или email из allowedEmails волны):
//   POST {action:'create-wave', idToken, title}              — только суперадмин
//   POST {action:'import-invites', idToken, waveId, people:[{fio,email}]}
//   POST {action:'remove-invite', idToken, waveId, inviteId}
//   POST {action:'set-status', idToken, waveId, status}
//   POST {action:'set-access', idToken, waveId, emails}     — только суперадмин
//   POST {action:'mark-sent', idToken, waveId, inviteIds, kind}
//   POST {action:'send-emails', idToken, waveId, inviteIds (до 20), kind:'invite'|'reminder'}
//        — письма уходят по SMTP (переменные SMTP_* в Vercel), без сторонних лимитов
//
// Прямой записи в Firestore из браузера для этого модуля нет: все записи
// идут только отсюда (Admin SDK), правила Firestore дают клиенту лишь чтение.

const randomHex = (bytes) => randomBytes(bytes).toString('hex');

const ENPS_BASE_URL = 'https://otsinka-360.vercel.app';
const buildLink = (waveId, secret) => `${ENPS_BASE_URL}/?enps=${waveId}.${secret}`;

// SMTP-транспорт создаётся только при отправке и подгружает nodemailer лениво:
// так публичная форма опроса работает, даже если почта ещё не настроена.
async function createMailer() {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, SMTP_REPLY_TO } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return { error: 'Почта не настроена: добавьте SMTP_HOST, SMTP_USER и SMTP_PASS в настройках Vercel.' };
  const nodemailer = (await import('nodemailer')).default;
  const port = Number(SMTP_PORT) || 465;
  // 465 — сразу шифрованное соединение; на других портах (587) требуем STARTTLS,
  // чтобы пароль никогда не ушёл по открытому каналу. Проверку сертификата
  // не отключаем. SMTP_REPLY_TO — необязательный адрес для ответов сотрудников.
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST, port, secure: port === 465, requireTLS: port !== 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  }, SMTP_REPLY_TO ? { replyTo: SMTP_REPLY_TO } : undefined);
  return { transporter, from: SMTP_FROM || SMTP_USER };
}

const FORM_ERRORS = {
  notFound: 'Ссылка недействительна или устарела.',
};

function getDb(res, tag) {
  try {
    return getAdminDb();
  } catch (err) {
    console.error(`[enps:${tag}] Admin SDK init failed:`, err.message);
    res.status(500).json({ error: 'Сервис временно недоступен. Попробуйте позже.' });
    return null;
  }
}

async function handleForm(req, res) {
  const { token } = req.query;
  if (!token) {
    res.status(400).json({ error: 'В ссылке не хватает параметров.' });
    return;
  }
  const db = getDb(res, 'form');
  if (!db) return;
  try {
    const state = await getFormState(db, String(token));
    if (state.status === 'notFound') {
      res.status(404).json({ error: FORM_ERRORS.notFound });
      return;
    }
    res.status(200).json({ waveStatus: state.waveStatus, title: state.title, used: state.used });
  } catch (err) {
    console.error('[enps:form] Unexpected error:', err);
    res.status(500).json({ error: 'Не удалось загрузить опрос. Попробуйте позже.' });
  }
}

async function handleSubmit(req, res, body) {
  const { token, answers, comment } = body;
  if (!token) {
    res.status(400).json({ error: 'В ссылке не хватает параметров.' });
    return;
  }
  const db = getDb(res, 'submit');
  if (!db) return;
  try {
    const result = await submitAnswers(db, FieldValue, { token: String(token), answers, comment });
    if (result.status === 'notFound') {
      res.status(404).json({ error: FORM_ERRORS.notFound });
      return;
    }
    if (result.status === 'invalid') {
      res.status(400).json({ error: 'Ответьте на все обязательные вопросы.', missing: result.missing });
      return;
    }
    if (result.status === 'used') {
      res.status(200).json({ success: true, alreadyUsed: true });
      return;
    }
    if (result.status === 'notOpen') {
      res.status(409).json({ error: 'Опрос сейчас не принимает ответы.', waveStatus: result.waveStatus });
      return;
    }
    res.status(200).json({ success: true });
  } catch (err) {
    console.error('[enps:submit] Unexpected error:', err);
    res.status(500).json({ error: 'Не удалось сохранить ответы. Попробуйте ещё раз.' });
  }
}

// Проверка администратора: idToken → email → доступ к волне.
// requireSuperadmin — для действий, которые не делегируются.
async function authorizeAdmin(res, body, { requireSuperadmin = false, needWave = true, tag }) {
  const db = getDb(res, tag);
  if (!db) return null;

  let decoded;
  try {
    decoded = await getAdminAuth().verifyIdToken(body.idToken);
  } catch (err) {
    console.error(`[enps:${tag}] idToken verification failed:`, err.message);
    res.status(401).json({ error: 'Не удалось подтвердить личность. Войдите заново.' });
    return null;
  }
  const email = decoded.email;

  if (requireSuperadmin && email !== SUPERADMIN_EMAIL) {
    res.status(403).json({ error: 'Недостаточно прав для этого действия' });
    return null;
  }
  if (!needWave) return { db, email };

  if (!isValidWaveId(body.waveId)) {
    res.status(400).json({ error: 'Не указан опрос.' });
    return null;
  }
  const snap = await db.collection('enpsWaves').doc(body.waveId).get();
  if (!snap.exists) {
    res.status(404).json({ error: 'Опрос не найден.' });
    return null;
  }
  if (!canAccessWave(snap.data(), email, SUPERADMIN_EMAIL)) {
    res.status(403).json({ error: 'Недостаточно прав для этого действия' });
    return null;
  }
  return { db, email };
}

function sendResult(res, result, okExtra = {}) {
  if (result.status === 'ok') {
    res.status(200).json({ success: true, ...okExtra, ...result, status: undefined });
    return;
  }
  if (result.status === 'notFound') {
    res.status(404).json({ error: 'Не найдено.' });
    return;
  }
  if (result.status === 'used') {
    res.status(409).json({ error: 'Эта ссылка уже использована, удалить её нельзя.' });
    return;
  }
  res.status(400).json({ error: result.error || 'Некорректные данные.' });
}

async function handleAdminAction(req, res, body) {
  const { action } = body;
  try {
    if (action === 'create-wave') {
      const auth = await authorizeAdmin(res, body, { requireSuperadmin: true, needWave: false, tag: action });
      if (!auth) return;
      sendResult(res, await createWave(auth.db, FieldValue, { title: body.title, createdBy: auth.email }));
      return;
    }

    const superOnly = action === 'set-access';
    const auth = await authorizeAdmin(res, body, { requireSuperadmin: superOnly, tag: action });
    if (!auth) return;

    if (action === 'import-invites') {
      sendResult(res, await importInvites(auth.db, FieldValue, { waveId: body.waveId, people: body.people, randomHex }));
      return;
    }
    if (action === 'remove-invite') {
      sendResult(res, await removeInvite(auth.db, FieldValue, { waveId: body.waveId, inviteId: body.inviteId }));
      return;
    }
    if (action === 'set-status') {
      sendResult(res, await setWaveStatus(auth.db, FieldValue, { waveId: body.waveId, status: body.status }));
      return;
    }
    if (action === 'set-access') {
      sendResult(res, await setWaveAccess(auth.db, { waveId: body.waveId, emails: body.emails }));
      return;
    }
    if (action === 'mark-sent') {
      sendResult(res, await markSent(auth.db, FieldValue, { waveId: body.waveId, inviteIds: body.inviteIds, kind: body.kind }));
      return;
    }
    if (action === 'send-emails') {
      const mailer = await createMailer();
      if (mailer.error) {
        res.status(503).json({ error: mailer.error });
        return;
      }
      sendResult(res, await sendInviteEmails(auth.db, FieldValue, {
        waveId: body.waveId, inviteIds: body.inviteIds, kind: body.kind,
        transporter: mailer.transporter, from: mailer.from, buildLink,
      }));
      return;
    }
    res.status(400).json({ error: 'Неизвестное действие' });
  } catch (err) {
    console.error(`[enps:${action}] Unexpected error:`, err);
    res.status(500).json({ error: 'Не удалось выполнить действие. Попробуйте ещё раз.' });
  }
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    if (req.query.action === 'form') {
      await handleForm(req, res);
      return;
    }
    res.status(400).json({ error: 'Неизвестное действие' });
    return;
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    } catch (err) {
      res.status(400).json({ error: 'Некорректное тело запроса' });
      return;
    }
    if (body.action === 'submit') {
      await handleSubmit(req, res, body);
      return;
    }
    await handleAdminAction(req, res, body);
    return;
  }

  res.status(405).json({ error: 'Метод не поддерживается' });
}
