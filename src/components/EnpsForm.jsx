import React, { useMemo, useState } from 'react';
import { CheckCircle2, Info, Lock } from 'lucide-react';
import {
  ENPS_QUESTIONS, ENPS_SCALES, ENPS_UI, ENPS_SCORED_QUESTIONS, ENPS_COMMENT_MAX, validateEnpsSubmission,
} from '../enpsQuestions';
import { submitEnpsAnswers } from '../enps';
import '../enps.css';

// Форма сотрудника для опроса вовлечённости. Открывается по личной ссылке
// ?enps=<waveId>.<секрет> (App.js). Ничего не пишет в Firestore сама: ответы
// уходят на api/enps (submit). Двуязычная (RU / KZ), рассчитана на телефон.

function ChoiceQuestion({ question, scale, lang, value, onChange, invalid }) {
  return (
    <div className="enps-options" role="radiogroup" aria-label={question[lang]}>
      {scale.options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          className={`enps-option${value === opt.value ? ' selected' : ''}${invalid ? ' invalid' : ''}`}
          onClick={() => onChange(opt.value)}
        >
          <span className="enps-option-dot" />
          <span>{opt[lang]}</span>
        </button>
      ))}
    </div>
  );
}

function NumberQuestion({ question, scale, lang, value, onChange, invalid }) {
  const values = [];
  for (let i = scale.min; i <= scale.max; i += 1) values.push(i);
  return (
    <div>
      <div className="enps-number-row" role="radiogroup" aria-label={question[lang]}>
        {values.map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            className={`enps-number${value === n ? ' selected' : ''}${invalid ? ' invalid' : ''}`}
            onClick={() => onChange(n)}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="enps-number-labels">
        <span>{scale.lowLabel[lang]}</span>
        <span>{scale.highLabel[lang]}</span>
      </div>
    </div>
  );
}

function EnpsMessageCard({ icon, title, text }) {
  return (
    <div className="container">
      <div className="card enps-card enps-message">
        {icon}
        <h2>{title}</h2>
        <p className="subtitle">{text}</p>
      </div>
    </div>
  );
}

// info: { waveStatus, title, used } из api/enps?action=form
function EnpsForm({ token, info }) {
  const [lang, setLang] = useState('ru');
  const [answers, setAnswers] = useState({});
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [showMissing, setShowMissing] = useState(false);
  const [done, setDone] = useState(false);

  const t = ENPS_UI[lang];

  const requiredIds = useMemo(() => ENPS_SCORED_QUESTIONS.filter((q) => q.required).map((q) => q.id), []);
  const answeredCount = requiredIds.filter((id) => answers[id] !== undefined).length;
  const missing = requiredIds.filter((id) => answers[id] === undefined);

  const langSwitch = (
    <div className="enps-lang" role="group" aria-label="Language / Тіл">
      <button type="button" className={lang === 'ru' ? 'active' : ''} onClick={() => setLang('ru')}>{ENPS_UI.ru.langRu}</button>
      <button type="button" className={lang === 'kz' ? 'active' : ''} onClick={() => setLang('kz')}>{ENPS_UI.kz.langKz}</button>
    </div>
  );

  if (done || info.used) {
    return (
      <EnpsMessageCard
        icon={<div className="thank-you-icon"><CheckCircle2 size={40} strokeWidth={1.75} /></div>}
        title={done ? t.thankTitle : t.usedTitle}
        text={done ? t.thankText : t.usedText}
      />
    );
  }
  if (info.waveStatus === 'closed') {
    return <EnpsMessageCard icon={<Lock size={36} strokeWidth={1.75} className="enps-muted-icon" />} title={t.closedTitle} text={t.closedText} />;
  }
  if (info.waveStatus !== 'open') {
    return <EnpsMessageCard icon={<Info size={36} strokeWidth={1.75} className="enps-muted-icon" />} title={t.draftTitle} text={t.draftText} />;
  }

  const handleSubmit = async () => {
    setError('');
    const checked = validateEnpsSubmission(answers, comment);
    if (!checked.ok) {
      setShowMissing(true);
      setError(t.needAll);
      const firstId = checked.missing[0];
      const el = document.getElementById(`enps-q-${firstId}`);
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await submitEnpsAnswers(token, checked.answers, checked.comment);
      if (res.ok) {
        setDone(true);
        window.scrollTo(0, 0);
      } else if (res.status === 409) {
        setError(res.data?.error || t.errorSend);
      } else {
        setError(t.errorSend);
      }
    } catch (err) {
      console.error('[EnpsForm] submit failed:', err);
      setError(t.errorSend);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="container">
      <div className="card enps-card">
        <div className="enps-top">
          <div>
            <h2>{info.title || t.heading}</h2>
          </div>
          {langSwitch}
        </div>

        <div className="enps-anon">
          <Lock size={18} strokeWidth={2} />
          <div>
            <strong>{t.anonTitle}</strong>
            {t.anonText && <p>{t.anonText}</p>}
          </div>
        </div>

        <p className="enps-hint">{t.scaleHint}</p>

        {ENPS_QUESTIONS.map((q) => {
          const scale = ENPS_SCALES[q.scale];
          const invalid = showMissing && missing.includes(q.id);
          return (
            <section key={q.id} id={`enps-q-${q.id}`} className={`enps-question${invalid ? ' invalid' : ''}`}>
              <h3>
                <span className="enps-qnum">{q.num}</span>
                <span>{q[lang]}</span>
              </h3>
              {scale.kind === 'choice' && (
                <ChoiceQuestion
                  question={q} scale={scale} lang={lang} invalid={invalid}
                  value={answers[q.id]}
                  onChange={(v) => setAnswers((prev) => ({ ...prev, [q.id]: v }))}
                />
              )}
              {scale.kind === 'number' && (
                <NumberQuestion
                  question={q} scale={scale} lang={lang} invalid={invalid}
                  value={answers[q.id]}
                  onChange={(v) => setAnswers((prev) => ({ ...prev, [q.id]: v }))}
                />
              )}
              {scale.kind === 'text' && (
                <div>
                  <textarea
                    className="enps-textarea"
                    rows={5}
                    maxLength={ENPS_COMMENT_MAX}
                    value={comment}
                    placeholder={t.commentPlaceholder}
                    onChange={(e) => setComment(e.target.value)}
                  />
                  <div className="enps-optional">({t.optional})</div>
                </div>
              )}
            </section>
          );
        })}

        <div className="enps-footer">
          <div className="enps-progress" aria-live="polite">
            <div className="enps-progress-bar"><div style={{ width: `${(answeredCount / requiredIds.length) * 100}%` }} /></div>
            <span>{t.progress(answeredCount, requiredIds.length)}</span>
          </div>
          {error && <div className="enps-error" role="alert">{error}</div>}
          <button type="button" className="btn btn-primary btn-block" disabled={submitting} onClick={handleSubmit}>
            {submitting ? t.submitting : t.submit}
          </button>
        </div>
      </div>
    </div>
  );
}

export function EnpsInvalidLink() {
  return (
    <EnpsMessageCard
      icon={null}
      title={`${ENPS_UI.ru.invalidTitle} / ${ENPS_UI.kz.invalidTitle}`}
      text={`${ENPS_UI.ru.invalidText} ${ENPS_UI.kz.invalidText}`}
    />
  );
}

export default EnpsForm;
