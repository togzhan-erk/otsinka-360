// Письма опроса вовлечённости (RU + KZ в одном письме). Чистые функции без
// сети — собирают тему, текст и HTML. Отправляет их api/enps.mjs через SMTP.
// Казахский текст — черновик, его должен прочитать носитель языка.

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const REMINDER_RU = 'Напоминаем: пожалуйста, пройдите опрос по личной ссылке ниже.';
const REMINDER_KZ = 'Еске саламыз: төмендегі жеке сілтеме бойынша сауалнамадан өтуіңізді сұраймыз.';

export function buildInviteMessage({ to, name, link, title, kind, from }) {
  const isReminder = kind === 'reminder';
  const surveyTitle = title || 'Опрос вовлечённости';
  const subject = `${surveyTitle} / Қызметкерлердің жұмысқа қызығушылығы туралы сауалнама`;

  const ru = [
    isReminder ? REMINDER_RU : null,
    `Здравствуйте, ${name}!`,
    'Приглашаем вас пройти опрос вовлечённости. Он займёт около 5 минут.',
    'Опрос анонимный: ваши ответы не связываются с именем и почтой. Ссылка личная, пожалуйста, никому её не пересылайте.',
    `Пройти опрос: ${link}`,
    'Спасибо, что делитесь мнением, это помогает нам улучшать условия работы.',
  ].filter(Boolean);

  const kz = [
    isReminder ? REMINDER_KZ : null,
    `Сәлеметсіз бе, ${name}!`,
    'Сізді қызметкерлердің жұмысқа қызығушылығы туралы сауалнамаға қатысуға шақырамыз. Шамамен 5 минут алады.',
    'Сауалнама анонимді: жауаптарыңыз аты-жөніңізбен және поштаңызбен байланыстырылмайды. Сілтеме жеке, оны ешкімге жібермеңіз.',
    `Сауалнамадан өту: ${link}`,
    'Пікіріңізбен бөліскеніңіз үшін рахмет.',
  ].filter(Boolean);

  const sign = 'HR Engineering Services';
  const text = `${ru.join('\n\n')}\n\n${sign}\n\n———\n\n${kz.join('\n\n')}\n\n${sign}\n`;

  const htmlPart = (lines) => lines.map((l) => {
    if (l.includes(link)) {
      const label = l.slice(0, l.indexOf(link)).trim();
      return `<p style="margin:16px 0"><a href="${esc(link)}" style="display:inline-block;background:#2f5d50;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600">${esc(label.replace(/:$/, ''))}</a></p>`;
    }
    return `<p style="margin:10px 0">${esc(l)}</p>`;
  }).join('');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#222;max-width:560px">${htmlPart(ru)}<p style="margin:10px 0;color:#555">${sign}</p><hr style="border:none;border-top:1px solid #ddd;margin:24px 0">${htmlPart(kz)}<p style="margin:10px 0;color:#555">${sign}</p></div>`;

  return { from, to, subject, text, html };
}
