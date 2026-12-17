// Опрос вовлечённости (eNPS) — расчёт показателей. Чистые функции без React и
// сети: на вход список ответов (документы answers) и число приглашённых, на
// выход — готовые цифры для дашборда и Excel. Формулы — из методологии:
//   участие = ответившие ÷ приглашённые
//   доля позитивных = позитивные ответы ÷ ответившие на вопрос
//   eNPS = % промоутеров (9–10) − % критиков (0–6)
//   индекс вовлечённости = среднее долей позитивных по вопросам 7, 8 и 13
//   приоритет драйвера = (100 − доля позитивных) × ранговая корреляция
//     Спирмена с индивидуальным индексом вовлечённости (только вопросы
//     1–6 и 10–12, корреляция показывает связь, а не причину)
// Срезов (грейд, подразделение) нет и не будет: считаем только по компании.

import { ENPS_QUESTIONS, ENPS_SCALES } from './enpsQuestions.js';

// База 2025: КЗ и УЗ вместе, взвешено по числу ответивших (341 и 73).
// Значения расчётные, возможна разница в десятых долях п.п.
export const ENPS_BASELINE_2025 = {
  participation: 90.0,
  questions: {
    equipment: 78.1,
    atmosphere: 65.5,
    manager: 90.7,
    interaction: 92.7,
    career: 80.7,
    growth: 93.8,
    plan: 89.8,
  },
  indexCore: 91.8, // вопросы 7 и 8
  burnoutRisk: 10.1, // ответы 4–5 по вопросу 9
  oldRecommend: 90.0, // справочно, в анкету не входит
};

export const NOISE_PP = 5; // изменение меньше — в пределах шума
export const RED_FLAG_LOW = 50; // меньше 50% позитивных
export const RED_FLAG_DROP = 10; // падение на 10 п.п. и больше
export const MIN_RESULTS = 5; // меньше ответов результаты не показываем
export const MIN_DRIVER_N = 30; // для корреляций нужно хотя бы столько ответов

export const ENGAGEMENT_IDS = ['growth', 'plan', 'effort'];
export const ENGAGEMENT_CORE_IDS = ['growth', 'plan'];
export const DRIVER_IDS = ['pay', 'equipment', 'atmosphere', 'manager', 'interaction', 'career', 'recognition', 'workload', 'voice'];

const round1 = (x) => Math.round(x * 10) / 10;
const pct = (part, whole) => (whole > 0 ? (part / whole) * 100 : null);
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

function validValue(question, value) {
  const scale = ENPS_SCALES[question.scale];
  if (!scale || typeof value !== 'number' || !Number.isInteger(value)) return false;
  if (scale.kind === 'choice') return scale.options.some((o) => o.value === value);
  if (scale.kind === 'number') return value >= scale.min && value <= scale.max;
  return false;
}

// Ранги со средним значением для одинаковых (нужны для Спирмена).
function ranks(values) {
  const idx = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(values.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j += 1;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) out[idx[k][1]] = r;
    i = j + 1;
  }
  return out;
}

export function spearman(xs, ys) {
  if (xs.length !== ys.length || xs.length < 3) return null;
  const rx = ranks(xs);
  const ry = ranks(ys);
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < rx.length; i += 1) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  if (dx === 0 || dy === 0) return null; // у одного из рядов нет разброса
  return num / Math.sqrt(dx * dy);
}

// «Чем больше, тем лучше» для корреляций: у шкал 1–5 лучший ответ — 1.
function goodness(question, value) {
  return question.scale === 'atmo5' || question.scale === 'state5' ? 6 - value : value;
}

function deltaInfo(value, baseline) {
  if (value == null || baseline == null) return { delta: null, trend: null };
  const delta = round1(value - baseline);
  const trend = Math.abs(delta) < NOISE_PP ? 'noise' : delta > 0 ? 'up' : 'down';
  return { delta, trend };
}

export function computeEnpsStats(answerDocs, invitedCount) {
  const docs = (answerDocs || []).filter((d) => d && d.answers && typeof d.answers === 'object');
  const n = docs.length;
  const invited = Number(invitedCount) || 0;
  const participation = invited > 0 ? round1(pct(n, invited)) : null;
  const ready = n >= MIN_RESULTS;

  const result = {
    n, invited, participation, ready,
    participationDelta: deltaInfo(participation, ENPS_BASELINE_2025.participation),
    questions: [], enps: null, engagement: null, burnout: null, drivers: [], driversReady: n >= MIN_DRIVER_N,
  };
  if (!ready) return result;

  // Доли и распределения по вопросам.
  const byId = {};
  for (const q of ENPS_QUESTIONS) {
    if (q.scale === 'open') continue;
    const scale = ENPS_SCALES[q.scale];
    const values = docs.map((d) => d.answers[q.id]).filter((v) => validValue(q, v));
    const qn = values.length;
    const counts = {};
    values.forEach((v) => { counts[v] = (counts[v] || 0) + 1; });
    const row = { id: q.id, num: q.num, ru: q.ru, scale: q.scale, comparable: q.comparable, n: qn, counts, positivePct: null, riskPct: null, baseline: null, delta: null, trend: null, flags: [] };
    if (scale.positive) {
      row.positivePct = round1(pct(values.filter((v) => scale.positive.includes(v)).length, qn));
      row.baseline = q.comparable ? (ENPS_BASELINE_2025.questions[q.id] ?? null) : null;
      Object.assign(row, deltaInfo(row.positivePct, row.baseline));
      if (row.positivePct != null && row.positivePct < RED_FLAG_LOW) row.flags.push('low');
      if (row.delta != null && row.delta <= -RED_FLAG_DROP) row.flags.push('drop');
    }
    if (scale.risk) {
      row.riskPct = round1(pct(values.filter((v) => scale.risk.includes(v)).length, qn));
      row.baseline = ENPS_BASELINE_2025.burnoutRisk;
      Object.assign(row, deltaInfo(row.riskPct, row.baseline));
      // для выгорания плохо, когда доля растёт; тренд «вверх» — это ухудшение
      if (row.delta != null && row.delta >= RED_FLAG_DROP) row.flags.push('rise');
    }
    byId[q.id] = row;
    result.questions.push(row);
  }

  // eNPS.
  const e = byId.enps;
  if (e && e.n > 0) {
    const sc = ENPS_SCALES.enps10;
    let pro = 0; let det = 0;
    Object.entries(e.counts).forEach(([v, c]) => {
      if (sc.promoters.includes(Number(v))) pro += c;
      if (sc.detractors.includes(Number(v))) det += c;
    });
    const pas = e.n - pro - det;
    result.enps = {
      n: e.n, promoters: pro, passives: pas, detractors: det,
      promotersPct: round1(pct(pro, e.n)), passivesPct: round1(pct(pas, e.n)), detractorsPct: round1(pct(det, e.n)),
      score: Math.round(pct(pro, e.n) - pct(det, e.n)),
    };
  }

  // Индекс вовлечённости и его ядро для сравнения с 2025.
  const shares = (ids) => ids.map((id) => byId[id]?.positivePct).filter((v) => v != null);
  const idx = mean(shares(ENGAGEMENT_IDS));
  const core = mean(shares(ENGAGEMENT_CORE_IDS));
  result.engagement = {
    index: idx == null ? null : round1(idx),
    core: core == null ? null : round1(core),
    baselineCore: ENPS_BASELINE_2025.indexCore,
    ...deltaInfo(core == null ? null : round1(core), ENPS_BASELINE_2025.indexCore),
  };

  // Риск выгорания.
  const s = byId.state;
  if (s) result.burnout = { pct: s.riskPct, baseline: s.baseline, delta: s.delta, trend: s.trend, flags: s.flags };

  // Ключевые драйверы: связь с индивидуальным индексом × разрыв до 100%.
  if (result.driversReady) {
    const full = docs.filter((d) => ENGAGEMENT_IDS.every((id) => validValue(ENPS_QUESTIONS.find((q) => q.id === id), d.answers[id])));
    const index = full.map((d) => mean(ENGAGEMENT_IDS.map((id) => d.answers[id])));
    for (const id of DRIVER_IDS) {
      const q = ENPS_QUESTIONS.find((x) => x.id === id);
      const rows = full.map((d, i) => [d.answers[id], index[i]]).filter(([v]) => validValue(q, v));
      const rho = spearman(rows.map(([v]) => goodness(q, v)), rows.map(([, ix]) => ix));
      const gap = byId[id].positivePct == null ? null : round1(100 - byId[id].positivePct);
      const priority = rho == null || gap == null ? null : round1(gap * Math.max(0, rho));
      result.drivers.push({ id, num: q.num, ru: q.ru, positivePct: byId[id].positivePct, gap, rho: rho == null ? null : Math.round(rho * 100) / 100, priority });
    }
    result.drivers.sort((a, b) => (b.priority ?? -1) - (a.priority ?? -1));
  }
  return result;
}

// Комментарии: только текст и дата, без какой-либо связи с человеком.
export function collectComments(answerDocs) {
  return (answerDocs || [])
    .filter((d) => d && typeof d.comment === 'string' && d.comment.trim())
    .map((d) => ({ text: d.comment.trim(), date: d.date || '' }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
