import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { Copy, Check, Upload, Send, Bell, Trash2, Play, Lock, Plus, ArrowLeft } from 'lucide-react';
import { db } from '../firebase';
import { buildEnpsLink, enpsAdminCall } from '../enps';
import EnpsResults from './EnpsResults';
import '../enps.css';

// Экран администратора для опроса вовлечённости: волны, загрузка списка
// сотрудников из Excel, личные ссылки, рассылка и напоминания, прогресс явки.
// Читает Firestore напрямую (правила дают только чтение), все изменения идут
// через api/enps. HR видит «кто ответил», но не «что ответил»: ответы лежат
// отдельно и сюда не загружаются.

const STATUS_LABEL = { draft: 'Черновик', open: 'Идёт', closed: 'Закрыт' };
const SEND_CHUNK = 6;

function StatusPill({ status }) {
  return <span className={`enps-pill ${status}`}>{STATUS_LABEL[status] || status}</span>;
}

// Ищем колонки по заголовкам, а не по позиции: «ФИО»/«Сотрудник»/«Имя» и
// «Email»/«Почта»/«E-mail». Если заголовков нет — берём первые две колонки.
function parsePeopleSheet(rows) {
  if (!rows.length) return [];
  const header = rows[0].map((c) => String(c || '').trim().toLowerCase());
  let fioIdx = header.findIndex((h) => /фио|сотрудник|имя|name/.test(h) && !/mail|почт/.test(h));
  let mailIdx = header.findIndex((h) => /mail|почт/.test(h));
  let start = 1;
  if (fioIdx === -1 || mailIdx === -1) {
    fioIdx = 0;
    mailIdx = 1;
    start = /@/.test(String(rows[0][1] || '')) ? 0 : 1;
  }
  return rows.slice(start)
    .map((r) => ({ fio: String(r[fioIdx] || '').trim(), email: String(r[mailIdx] || '').trim() }))
    .filter((p) => p.fio || p.email);
}

function EnpsAdmin({ currentUser, isSuperadminUser }) {
  const [waves, setWaves] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [wave, setWave] = useState(null);
  const [invites, setInvites] = useState([]);
  const [newTitle, setNewTitle] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null); // { type: 'ok'|'error', text }
  const [pendingPeople, setPendingPeople] = useState(null);
  const [newFio, setNewFio] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [filter, setFilter] = useState('all');
  const [copiedId, setCopiedId] = useState(null);
  const [accessText, setAccessText] = useState('');
  const fileRef = useRef(null);

  const email = currentUser?.email;

  const loadWaves = useCallback(async () => {
    try {
      const col = collection(db, 'enpsWaves');
      const q = isSuperadminUser ? col : query(col, where('allowedEmails', 'array-contains', email));
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      setWaves(list);
    } catch (err) {
      console.error('[EnpsAdmin] load waves failed:', err);
      setWaves([]);
      setMessage({ type: 'error', text: 'Не удалось загрузить опросы. Проверьте, что правила Firestore опубликованы.' });
    }
  }, [email, isSuperadminUser]);

  useEffect(() => { loadWaves(); }, [loadWaves]);

  // Живая подписка на выбранную волну и её приглашения.
  useEffect(() => {
    if (!selectedId) { setWave(null); setInvites([]); return undefined; }
    const unsubWave = onSnapshot(doc(db, 'enpsWaves', selectedId), (snap) => {
      const data = snap.exists() ? { id: snap.id, ...snap.data() } : null;
      setWave(data);
      if (data) setAccessText((data.allowedEmails || []).join(', '));
    }, (err) => console.error('[EnpsAdmin] wave snapshot error:', err));
    const unsubInvites = onSnapshot(collection(db, 'enpsWaves', selectedId, 'invites'), (snap) => {
      setInvites(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    }, (err) => console.error('[EnpsAdmin] invites snapshot error:', err));
    return () => { unsubWave(); unsubInvites(); };
  }, [selectedId]);

  const run = async (label, fn) => {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      console.error(`[EnpsAdmin] ${label} failed:`, err);
      setMessage({ type: 'error', text: err.message || 'Не удалось выполнить действие.' });
    } finally {
      setBusy('');
    }
  };

  const handleCreate = () => run('create', async () => {
    const res = await enpsAdminCall(currentUser, { action: 'create-wave', title: newTitle });
    setNewTitle('');
    await loadWaves();
    setSelectedId(res.waveId);
  });

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false });
      const people = parsePeopleSheet(rows);
      if (people.length === 0) {
        setMessage({ type: 'error', text: 'В файле не нашлось строк. Нужны две колонки: ФИО и Email.' });
        return;
      }
      setPendingPeople(people);
      setMessage(null);
    } catch (err) {
      console.error('[EnpsAdmin] read excel failed:', err);
      setMessage({ type: 'error', text: 'Не удалось прочитать файл. Подойдёт Excel (.xlsx) или CSV.' });
    }
  };

  const handleImport = () => run('import', async () => {
    const res = await enpsAdminCall(currentUser, { action: 'import-invites', waveId: selectedId, people: pendingPeople });
    const skipped = res.skipped || [];
    const dup = skipped.filter((s) => s.reason === 'duplicate').length;
    const bad = skipped.filter((s) => s.reason === 'invalid').length;
    setPendingPeople(null);
    setMessage({
      type: 'ok',
      text: `Добавлено: ${res.added}. Пропущено дублей: ${dup}. Строк с ошибкой (нет ФИО или неверная почта): ${bad}.`,
    });
  });

  // Ручное добавление одного сотрудника (например, о ком забыли): тот же
  // серверный импорт, поэтому дубли по почте и неверные адреса отсеиваются.
  const handleAddOne = () => run('add', async () => {
    const res = await enpsAdminCall(currentUser, {
      action: 'import-invites', waveId: selectedId, people: [{ fio: newFio, email: newEmail }],
    });
    const reason = res.skipped?.[0]?.reason;
    if (res.added === 1) {
      setNewFio('');
      setNewEmail('');
      setMessage({
        type: 'ok',
        text: status === 'open'
          ? 'Сотрудник добавлен. Нажмите «Отправить письма» в блоке «Рассылка» или скопируйте его личную ссылку в таблице.'
          : 'Сотрудник добавлен.',
      });
    } else if (reason === 'duplicate') {
      setMessage({ type: 'error', text: 'Сотрудник с такой почтой уже есть в списке.' });
    } else {
      setMessage({ type: 'error', text: 'Проверьте ФИО и почту: нужно имя и корректный адрес.' });
    }
  });

  const handleStatus = (status) => run('status', async () => {
    await enpsAdminCall(currentUser, { action: 'set-status', waveId: selectedId, status });
  });

  const handleRemove = (invite) => {
    if (!window.confirm(`Удалить из списка: ${invite.fio}? Её ссылка перестанет работать.`)) return;
    run('remove', async () => {
      await enpsAdminCall(currentUser, { action: 'remove-invite', waveId: selectedId, inviteId: invite.id });
    });
  };

  const handleCopy = async (invite) => {
    try {
      await navigator.clipboard.writeText(buildEnpsLink(selectedId, invite.id));
      setCopiedId(invite.id);
      setTimeout(() => setCopiedId((prev) => (prev === invite.id ? null : prev)), 2000);
    } catch (err) {
      console.error('[EnpsAdmin] clipboard error:', err);
      setMessage({ type: 'error', text: 'Не удалось скопировать ссылку. Разрешите доступ к буферу обмена в браузере.' });
    }
  };

  // Письма уходят с сервера по SMTP (api/enps, action send-emails) небольшими
  // пачками: так не упираемся во время ответа функции. Не ушедшим письмо можно
  // отправить повторно.
  const sendEmails = (targets, kind) => run('send', async () => {
    let sent = 0;
    let failed = 0;
    for (let i = 0; i < targets.length; i += SEND_CHUNK) {
      const chunk = targets.slice(i, i + SEND_CHUNK);
      try {
        const res = await enpsAdminCall(currentUser, {
          action: 'send-emails', waveId: selectedId, inviteIds: chunk.map((t) => t.id), kind,
        });
        sent += res.sent || 0;
        failed += res.failed || 0;
      } catch (err) {
        if (err.status === 503 || err.status === 401 || err.status === 403) throw err;
        console.error('[EnpsAdmin] send chunk failed:', err);
        failed += chunk.length;
      }
    }
    setMessage({
      type: failed ? 'error' : 'ok',
      text: `Отправлено: ${sent}${failed ? `. Не ушло: ${failed} — повторите отправку, неотправленным письмо уйдёт ещё раз` : ''}.`,
    });
  });

  const handleSaveAccess = () => run('access', async () => {
    const emails = accessText.split(/[\s,;]+/).filter(Boolean);
    await enpsAdminCall(currentUser, { action: 'set-access', waveId: selectedId, emails });
    setMessage({ type: 'ok', text: 'Доступ обновлён.' });
  });

  const stats = useMemo(() => {
    const invited = invites.length;
    const answered = invites.filter((i) => i.used).length;
    const sent = invites.filter((i) => (i.sentCount || 0) > 0).length;
    return { invited, answered, sent, rate: invited ? Math.round((answered / invited) * 1000) / 10 : 0 };
  }, [invites]);

  const visibleInvites = useMemo(() => {
    const list = invites.filter((i) => (filter === 'done' ? i.used : filter === 'wait' ? !i.used : true));
    return list.sort((a, b) => String(a.fio).localeCompare(String(b.fio), 'ru'));
  }, [invites, filter]);

  // ── Список волн ──────────────────────────────────────────────────────────
  if (!selectedId) {
    return (
      <div className="enps-admin enps-admin-grid">
        <div className="card">
          <h2>Опрос вовлечённости</h2>
          <p className="subtitle">Волны опроса, личные ссылки сотрудников и явка. Ответы анонимны: здесь видно, кто ответил, но не что.</p>
          {message && <p className={message.type === 'error' ? 'enps-warn' : 'enps-note'}>{message.text}</p>}

          {waves === null && <p className="enps-note">Загрузка…</p>}
          {waves && waves.length === 0 && <p className="enps-note">Опросов пока нет.</p>}
          <div className="enps-wave-list">
            {(waves || []).map((w) => (
              <button key={w.id} type="button" className="enps-wave-item" onClick={() => { setSelectedId(w.id); setMessage(null); }}>
                <span style={{ fontWeight: 600 }}>{w.title}</span>
                <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <span className="enps-note">{w.answeredCount || 0} из {w.invitedCount || 0}</span>
                  <StatusPill status={w.status} />
                </span>
              </button>
            ))}
          </div>
        </div>

        {isSuperadminUser && (
          <div className="card">
            <h3>Новый опрос</h3>
            <div className="enps-toolbar" style={{ marginTop: 10 }}>
              <input
                className="enps-input" placeholder="Например: Опрос вовлечённости 2026" value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <button type="button" className="btn btn-primary" disabled={!newTitle.trim() || busy === 'create'} onClick={handleCreate}>
                <Plus size={16} strokeWidth={2} /> Создать
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── Одна волна ───────────────────────────────────────────────────────────
  const status = wave?.status;
  const sendable = invites.filter((i) => !i.used);
  const unsent = sendable.filter((i) => !(i.sentCount > 0));

  return (
    <div className="enps-admin enps-admin-grid">
      <div className="card">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setSelectedId(null); loadWaves(); }}>
          <ArrowLeft size={15} strokeWidth={2} /> Все опросы
        </button>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
          <h2 style={{ margin: 0 }}>{wave?.title || '…'}</h2>
          {status && <StatusPill status={status} />}
        </div>
        {message && <p className={message.type === 'error' ? 'enps-warn' : 'enps-note'} style={{ marginTop: 10 }}>{message.text}</p>}

        <div className="enps-stats" style={{ margin: '16px 0' }}>
          <div className="enps-stat"><b>{stats.invited}</b><span>приглашено</span></div>
          <div className="enps-stat"><b>{stats.answered}</b><span>ответили</span></div>
          <div className="enps-stat"><b>{stats.rate}%</b><span>участие (цель ≥ 85%)</span></div>
          <div className="enps-stat"><b>{stats.sent}</b><span>получили письмо</span></div>
        </div>

        <div className="enps-toolbar">
          {status === 'draft' && (
            <button type="button" className="btn btn-primary" disabled={busy === 'status' || stats.invited === 0} onClick={() => handleStatus('open')}>
              <Play size={16} strokeWidth={2} /> Открыть опрос
            </button>
          )}
          {status === 'open' && (
            <button type="button" className="btn btn-secondary" disabled={busy === 'status'} onClick={() => handleStatus('closed')}>
              <Lock size={16} strokeWidth={2} /> Закрыть опрос
            </button>
          )}
          {status === 'closed' && (
            <button type="button" className="btn btn-secondary" disabled={busy === 'status'} onClick={() => handleStatus('open')}>
              <Play size={16} strokeWidth={2} /> Открыть снова
            </button>
          )}
          {status !== 'closed' && (
            <>
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }} onChange={handleFile} />
              <button type="button" className="btn btn-secondary" onClick={() => fileRef.current?.click()}>
                <Upload size={16} strokeWidth={2} /> Загрузить список (Excel)
              </button>
            </>
          )}
        </div>
        {status === 'draft' && stats.invited === 0 && (
          <p className="enps-note" style={{ marginTop: 10 }}>Начните с загрузки списка: колонки «ФИО» и «Email», по одному сотруднику в строке.</p>
        )}

        {status !== 'closed' && (
          <div style={{ marginTop: 14 }}>
            <div className="enps-note" style={{ marginBottom: 6 }}>Или добавьте одного сотрудника вручную:</div>
            <div className="enps-toolbar">
              <input className="enps-input" style={{ flex: '1 1 200px' }} placeholder="ФИО" value={newFio} onChange={(e) => setNewFio(e.target.value)} />
              <input className="enps-input" style={{ flex: '1 1 220px' }} placeholder="Рабочая почта" type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
              <button type="button" className="btn btn-secondary" disabled={!newFio.trim() || !newEmail.trim() || busy === 'add'} onClick={handleAddOne}>
                <Plus size={16} strokeWidth={2} /> Добавить
              </button>
            </div>
          </div>
        )}

        {pendingPeople && (
          <div className="enps-stat" style={{ marginTop: 14 }}>
            <b style={{ fontSize: '1.05rem' }}>В файле найдено строк: {pendingPeople.length}</b>
            <span>
              Пример: {pendingPeople.slice(0, 2).map((p) => `${p.fio} — ${p.email}`).join('; ')}
            </span>
            <div className="enps-toolbar" style={{ marginTop: 10 }}>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy === 'import'} onClick={handleImport}>Загрузить в опрос</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPendingPeople(null)}>Отмена</button>
            </div>
          </div>
        )}
      </div>

      {status && status !== 'draft' && (
        <EnpsResults waveId={selectedId} waveTitle={wave?.title} invitedCount={stats.invited} />
      )}

      <div className="card">
        <h3>Рассылка</h3>
        <p className="enps-note" style={{ margin: '4px 0 12px' }}>
          Письма уходят только тем, кто ещё не ответил. Для сотрудников, у кого письмо не дошло, скопируйте личную ссылку в таблице ниже и отправьте в удобный мессенджер лично.
        </p>
        <div className="enps-toolbar">
          <button
            type="button" className="btn btn-primary"
            disabled={status !== 'open' || unsent.length === 0 || busy === 'send'}
            onClick={() => sendEmails(unsent, 'invite')}
          >
            <Send size={16} strokeWidth={2} /> {busy === 'send' ? 'Отправляем…' : `Отправить письма (${unsent.length})`}
          </button>
          <button
            type="button" className="btn btn-secondary"
            disabled={status !== 'open' || sendable.length === 0 || busy === 'send'}
            onClick={() => {
              if (window.confirm(`Напомнить ${sendable.length} сотрудникам, которые ещё не ответили?`)) sendEmails(sendable, 'reminder');
            }}
          >
            <Bell size={16} strokeWidth={2} /> Напомнить неответившим ({sendable.length})
          </button>
        </div>
        {status !== 'open' && <p className="enps-note" style={{ marginTop: 10 }}>Рассылка доступна, пока опрос открыт.</p>}
      </div>

      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>Сотрудники</h3>
          <select className="enps-input" style={{ minWidth: 0 }} value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">Все</option>
            <option value="wait">Не ответили</option>
            <option value="done">Ответили</option>
          </select>
        </div>
        <div className="enps-table-wrap">
          <table className="enps-table">
            <thead>
              <tr><th>ФИО</th><th>Почта</th><th>Статус</th><th>Письмо</th><th /></tr>
            </thead>
            <tbody>
              {visibleInvites.map((inv) => (
                <tr key={inv.id}>
                  <td>{inv.fio}</td>
                  <td>{inv.email}</td>
                  <td>{inv.used ? <span className="enps-pill done">Ответил(-а)</span> : <span className="enps-pill wait">Не ответил(-а)</span>}</td>
                  <td>{inv.sentCount > 0 ? `отправлено${inv.remindersCount > 0 ? ` (+${inv.remindersCount} напом.)` : ''}` : '—'}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => handleCopy(inv)} title="Скопировать личную ссылку">
                      {copiedId === inv.id ? <Check size={15} strokeWidth={2} /> : <Copy size={15} strokeWidth={2} />}
                      {copiedId === inv.id ? 'Скопировано' : 'Скопировать ссылку'}
                    </button>
                    {!inv.used && status !== 'closed' && (
                      <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => handleRemove(inv)} title="Убрать из списка">
                        <Trash2 size={15} strokeWidth={2} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {visibleInvites.length === 0 && (
                <tr><td colSpan={5} className="enps-note">Пока никого нет.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {isSuperadminUser && (
        <div className="card">
          <h3>Кто видит результаты</h3>
          <p className="enps-note" style={{ margin: '4px 0 10px' }}>
            Всегда видите вы. Здесь можно добавить почты коллег (через запятую): они увидят этот опрос, список и итоги.
          </p>
          <div className="enps-toolbar">
            <input className="enps-input" style={{ flex: 1 }} value={accessText} placeholder="name@company.kz, name2@company.kz" onChange={(e) => setAccessText(e.target.value)} />
            <button type="button" className="btn btn-secondary" disabled={busy === 'access'} onClick={handleSaveAccess}>Сохранить</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default EnpsAdmin;
