// Опрос вовлечённости (eNPS) — клиентские помощники. Все записи идут через
// api/enps.mjs (Admin SDK); из браузера в Firestore для этого модуля только
// читает админка (см. правила firestore.rules).
const ENPS_BASE_URL = 'https://otsinka-360.vercel.app';

export function buildEnpsLink(waveId, secret) {
  return `${ENPS_BASE_URL}/?enps=${waveId}.${secret}`;
}

async function parseJson(res) {
  return res.json().catch(() => ({}));
}

export async function fetchEnpsFormState(token) {
  const res = await fetch(`/api/enps?action=form&token=${encodeURIComponent(token)}`);
  const data = await parseJson(res);
  return { ok: res.ok, status: res.status, data };
}

export async function submitEnpsAnswers(token, answers, comment) {
  const res = await fetch('/api/enps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'submit', token, answers, comment }),
  });
  const data = await parseJson(res);
  return { ok: res.ok, status: res.status, data };
}

// Вызов админского действия: подставляет свежий idToken вошедшего пользователя.
export async function enpsAdminCall(currentUser, payload) {
  const idToken = await currentUser.getIdToken();
  const res = await fetch('/api/enps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, idToken }),
  });
  const data = await parseJson(res);
  if (!res.ok) {
    const err = new Error(data?.error || 'Не удалось выполнить действие.');
    err.status = res.status;
    throw err;
  }
  return data;
}
