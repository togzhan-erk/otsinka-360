import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { ArrowUp, ArrowDown, Flag, Download, MessageSquare } from 'lucide-react';
import { db } from '../firebase';
import {
  computeEnpsStats, collectComments, ENPS_BASELINE_2025, MIN_RESULTS, MIN_DRIVER_N, NOISE_PP,
} from '../enpsStats';
import '../enps.css';

// Результаты опроса вовлечённости: явка, eNPS, индекс вовлечённости, риск
// выгорания, динамика к 2025 году, приоритеты действий и комментарии. Читает
// анонимные ответы напрямую из Firestore (доступ даёт правило: суперадмин или
// email из allowedEmails). Все расчёты — в src/enpsStats.js, здесь только показ.
// Пока ответов меньше MIN_RESULTS, цифры не показываются: иначе по нескольким
// анкетам можно угадать автора.

const fmt = (v, digits = 1) => (v == null ? '—' : Number(v).toFixed(digits).replace('.', ',').replace(/,0$/, ''));
const fmtPct = (v) => (v == null ? '—' : `${fmt(v)}%`);
const fmtDelta = (d) => (d == null ? '—' : `${d > 0 ? '+' : d < 0 ? '−' : ''}${fmt(Math.abs(d))} п.п.`);

// good — рост это хорошо (для риска выгорания наоборот).
function Delta({ delta, trend, goodWhenUp = true }) {
  if (delta == null) return <span className="enps-note">—</span>;
  if (trend === 'noise') return <span className="enps-note">{fmtDelta(delta)} · в пределах шума</span>;
  const good = trend === 'up' ? goodWhenUp : !goodWhenUp;
  const Icon = trend === 'up' ? ArrowUp : ArrowDown;
  return (
    <span style={{ color: good ? 'var(--color-primary)' : 'var(--color-danger)', display: 'inline-flex', alignItems: 'center', gap: 3, fontWeight: 600 }}>
      <Icon size={14} strokeWidth={2.2} /> {fmtDelta(delta)}
    </span>
  );
}

function EnpsBar({ e }) {
  const seg = (v, color, label) => (
    <div title={`${label}: ${fmtPct(v)}`} style={{ width: `${v}%`, background: color, minWidth: v > 0 ? 2 : 0 }} />
  );
  return (
    <div>
      <div style={{ display: 'flex', height: 10, borderRadius: 999, overflow: 'hidden', background: 'var(--color-hover-tint)', marginTop: 8 }}>
        {seg(e.detractorsPct, 'var(--color-danger)', 'Критики')}
        {seg(e.passivesPct, '#B9BEC6', 'Пассивные')}
        {seg(e.promotersPct, 'var(--color-primary)', 'Промоутеры')}
      </div>
      <div className="enps-note" style={{ marginTop: 6 }}>
        критики {fmtPct(e.detractorsPct)} · пассивные {fmtPct(e.passivesPct)} · промоутеры {fmtPct(e.promotersPct)}
      </div>
    </div>
  );
}

function EnpsResults({ waveId, waveTitle, invitedCount }) {
  const [docs, setDocs] = useState(null);
  const [showComments, setShowComments] = useState(false);

  useEffect(() => {
    if (!waveId) return undefined;
    setDocs(null);
    return onSnapshot(collection(db, 'enpsWaves', waveId, 'answers'), (snap) => {
      setDocs(snap.docs.map((d) => d.data()));
    }, (err) => {
      console.error('[EnpsResults] answers snapshot error:', err);
      setDocs([]);
    });
  }, [waveId]);

  const stats = useMemo(() => computeEnpsStats(docs || [], invitedCount), [docs, invitedCount]);
  const comments = useMemo(() => collectComments(docs || []), [docs]);

  const exportExcel = () => {
    const wb = XLSX.utils.book_new();
    const summary = [
      ['Опрос', waveTitle || ''],
      ['Ответили', stats.n],
      ['Приглашено', stats.invited],
      ['Участие, %', stats.participation, `2025: ${ENPS_BASELINE_2025.participation}`],
      ['eNPS', stats.enps?.score ?? ''],
      ['Промоутеры, %', stats.enps?.promotersPct ?? ''],
      ['Пассивные, %', stats.enps?.passivesPct ?? ''],
      ['Критики, %', stats.enps?.detractorsPct ?? ''],
      ['Индекс вовлечённости (7, 8, 13), %', stats.engagement?.index ?? ''],
      ['Ядро индекса (7, 8), %', stats.engagement?.core ?? '', `2025: ${ENPS_BASELINE_2025.indexCore}`],
      ['Риск выгорания (4–5), %', stats.burnout?.pct ?? '', `2025: ${ENPS_BASELINE_2025.burnoutRisk}`],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), 'Итоги');

    const qRows = [['№', 'Вопрос', 'Ответили', 'Позитивных, %', 'Риск (4–5), %', '2025, %', 'Динамика, п.п.', 'Флаги']];
    stats.questions.filter((q) => q.id !== 'enps').forEach((q) => {
      qRows.push([q.num, q.ru, q.n, q.positivePct ?? '', q.riskPct ?? '', q.baseline ?? '', q.delta ?? '', q.flags.join(', ')]);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(qRows), 'Вопросы');

    if (stats.drivers.length) {
      const dRows = [['№', 'Вопрос', 'Позитивных, %', 'Разрыв до 100%', 'Связь с вовлечённостью (Спирмен)', 'Приоритет']];
      stats.drivers.forEach((d) => dRows.push([d.num, d.ru, d.positivePct ?? '', d.gap ?? '', d.rho ?? '', d.priority ?? '']));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(dRows), 'Приоритеты');
    }
    if (comments.length) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Дата', 'Комментарий'], ...comments.map((c) => [c.date, c.text])]), 'Комментарии');
    }
    XLSX.writeFile(wb, `enps-results-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  if (docs === null) return <div className="card"><h3>Результаты</h3><p className="enps-note">Загрузка…</p></div>;

  if (!stats.ready) {
    return (
      <div className="card">
        <h3>Результаты</h3>
        <p className="enps-note" style={{ marginTop: 6 }}>
          Цифры появятся, когда ответят минимум {MIN_RESULTS} человек (сейчас {stats.n}). Пока ответов мало, по ним можно угадать автора, поэтому мы ничего не показываем.
        </p>
      </div>
    );
  }

  const tableRows = stats.questions.filter((q) => q.id !== 'enps');
  const flagged = stats.questions.filter((q) => q.flags.length > 0);

  return (
    <>
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0 }}>Результаты</h3>
          <button type="button" className="btn btn-secondary btn-sm" onClick={exportExcel}>
            <Download size={15} strokeWidth={2} /> Скачать Excel
          </button>
        </div>
        <p className="enps-note" style={{ margin: '6px 0 14px' }}>
          Ответов: {stats.n}. Сравнение с 2025 годом (КЗ и УЗ вместе) — по вопросам с теми же формулировками. Изменение меньше {NOISE_PP} п.п. считаем пределами шума.
        </p>

        <div className="enps-stats">
          <div className="enps-stat">
            <b>{fmtPct(stats.participation)}</b><span>участие (2025: {fmtPct(ENPS_BASELINE_2025.participation)})</span>
            <div style={{ marginTop: 4 }}><Delta {...stats.participationDelta} /></div>
          </div>
          <div className="enps-stat">
            <b>{stats.enps ? (stats.enps.score > 0 ? `+${stats.enps.score}` : stats.enps.score) : '—'}</b><span>eNPS (база 2026, сравнение с 2027)</span>
            {stats.enps && <EnpsBar e={stats.enps} />}
          </div>
          <div className="enps-stat">
            <b>{fmtPct(stats.engagement?.index)}</b><span>индекс вовлечённости (вопросы 7, 8, 13): база 2026</span>
            <div style={{ marginTop: 4 }} className="enps-note">
              ядро 7+8: {fmtPct(stats.engagement?.core)} (2025: {fmtPct(ENPS_BASELINE_2025.indexCore)})
            </div>
            <div style={{ marginTop: 2 }}><Delta delta={stats.engagement?.delta} trend={stats.engagement?.trend} /></div>
          </div>
          <div className="enps-stat">
            <b>{fmtPct(stats.burnout?.pct)}</b><span>риск выгорания, ответы 4–5 (2025: {fmtPct(ENPS_BASELINE_2025.burnoutRisk)})</span>
            <div style={{ marginTop: 4 }}><Delta delta={stats.burnout?.delta} trend={stats.burnout?.trend} goodWhenUp={false} /></div>
          </div>
        </div>

        {flagged.length > 0 && (
          <div className="enps-flags">
            <b><Flag size={15} strokeWidth={2.2} /> Красные флаги</b>
            <ul>
              {flagged.map((q) => (
                <li key={q.id}>
                  <b>{q.num}.</b> {q.ru}:{' '}
                  {q.flags.includes('low') && `меньше 50% позитивных (${fmtPct(q.positivePct)}). `}
                  {q.flags.includes('drop') && `упало на ${fmt(Math.abs(q.delta))} п.п. к 2025. `}
                  {q.flags.includes('rise') && `риск вырос на ${fmt(q.delta)} п.п. к 2025. `}
                </li>
              ))}
            </ul>
            <p className="enps-note">Флаг по темам комментариев (5 упоминаний и больше) появится после разбора комментариев.</p>
          </div>
        )}
      </div>

      <div className="card">
        <h3>Вопросы и динамика к 2025</h3>
        <div className="enps-table-wrap" style={{ marginTop: 10 }}>
          <table className="enps-table">
            <thead>
              <tr><th>№</th><th>Вопрос</th><th>Позитивных</th><th>2025</th><th>Динамика</th><th /></tr>
            </thead>
            <tbody>
              {tableRows.map((q) => (
                <tr key={q.id}>
                  <td>{q.num}</td>
                  <td style={{ minWidth: 220 }}>{q.ru}</td>
                  <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>
                    {q.scale === 'state5' ? `риск ${fmtPct(q.riskPct)}` : fmtPct(q.positivePct)}
                  </td>
                  <td>{q.baseline == null ? <span className="enps-note">нет</span> : fmtPct(q.baseline)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {q.baseline == null ? <span className="enps-note">{q.comparable ? '—' : 'новый вопрос, база 2026'}</span> : <Delta delta={q.delta} trend={q.trend} goodWhenUp={q.scale !== 'state5'} />}
                  </td>
                  <td>{q.flags.length > 0 && <Flag size={15} strokeWidth={2.2} color="var(--color-danger)" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h3>Приоритеты действий</h3>
        <p className="enps-note" style={{ margin: '4px 0 10px' }}>
          Приоритет = (100% − доля позитивных) × связь с индексом вовлечённости (корреляция Спирмена). Вверху списка то, что сильнее всего связано с вовлечённостью и при этом оценено ниже. Корреляция показывает связь, а не причину. Из верха списка выбираем не больше 5 действий.
        </p>
        {!stats.driversReady && (
          <p className="enps-note">Список появится, когда ответят минимум {MIN_DRIVER_N} человек (сейчас {stats.n}): на меньшем числе связи нестабильны.</p>
        )}
        {stats.driversReady && (
          <div className="enps-table-wrap">
            <table className="enps-table">
              <thead>
                <tr><th>№</th><th>Вопрос</th><th>Позитивных</th><th>Связь</th><th>Приоритет</th></tr>
              </thead>
              <tbody>
                {stats.drivers.map((d) => (
                  <tr key={d.id}>
                    <td>{d.num}</td>
                    <td style={{ minWidth: 220 }}>{d.ru}</td>
                    <td>{fmtPct(d.positivePct)}</td>
                    <td>{d.rho == null ? '—' : fmt(d.rho, 2)}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ width: Math.min(100, (d.priority || 0) * 3), height: 8, background: 'var(--color-primary)', borderRadius: 999 }} />
                        <b>{d.priority == null ? '—' : fmt(d.priority)}</b>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0 }}>Комментарии ({comments.length})</h3>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowComments((v) => !v)}>
            <MessageSquare size={15} strokeWidth={2} /> {showComments ? 'Скрыть' : 'Показать'}
          </button>
        </div>
        <p className="enps-note" style={{ margin: '6px 0 0' }}>
          Видны только вам и тем, кому дан доступ к опросу. Цитата может выдать автора: перед публикацией руководству уберите имена, названия объектов и детали.
        </p>
        {showComments && (
          <div className="enps-comments">
            {comments.length === 0 && <p className="enps-note">Комментариев нет.</p>}
            {comments.map((c, i) => (
              <div key={`${c.date}-${i}`} className="enps-comment">
                <span className="enps-note">{c.date}</span>
                <p>{c.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

export default EnpsResults;
