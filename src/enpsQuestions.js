// Опрос вовлечённости (eNPS) — единый источник истины по анкете.
// Используется и формой сотрудника (src/components/EnpsForm.jsx), и сервером
// (api/enps.mjs — проверка ответов), и будущим отчётом, поэтому здесь нет
// ничего, что зависит от React или браузера.
//
// ВАЖНО для сравнимости с прошлыми волнами: формулировки и шкалы вопросов со
// статусом comparable НЕ менять. У каждого вопроса постоянный id — при любой
// смене формулировки в будущем динамика по этому id помечается несопоставимой.
//
// Кодировка ответов (так они хранятся в Firestore):
//   agree4   — 1…4, где 4 = «Совершенно согласен»; позитивные ответы: 3–4
//   atmo5    — 1…5, где 1 = «полностью располагает»; позитивные: 1–2
//   state5   — 1…5, где 1 = «спокоен», 5 = «выгорел»; риск выгорания: 4–5
//   enps10   — 0…10; промоутеры 9–10, критики 0–6
//   open     — текст, необязательно

export const ENPS_SCALES = {
  agree4: {
    kind: 'choice',
    options: [
      { value: 1, ru: 'Полностью не согласен', kz: 'Толық келіспеймін' },
      { value: 2, ru: 'Скорее не согласен', kz: 'Онша келіспеймін' },
      { value: 3, ru: 'Скорее согласен', kz: 'Шамамен келісемін' },
      { value: 4, ru: 'Совершенно согласен', kz: 'Толық келісемін' },
    ],
    positive: [3, 4],
  },
  atmo5: {
    kind: 'choice',
    options: [
      { value: 1, ru: '1 (полностью располагает)', kz: '1 (толық қолайлы)' },
      { value: 2, ru: '2 (скорее располагает)', kz: '2 (көбінесе қолайлы)' },
      { value: 3, ru: '3 (нейтрально)', kz: '3 (орташа)' },
      { value: 4, ru: '4 (скорее не располагает)', kz: '4 (көбінесе қолайлы емес)' },
      { value: 5, ru: '5 (совсем не располагает)', kz: '5 (мүлде қолайлы емес)' },
    ],
    positive: [1, 2],
  },
  state5: {
    kind: 'choice',
    options: [
      { value: 1, ru: '1 (спокоен и сосредоточен)', kz: '1 (тыныш әрі зейінді)' },
      { value: 2, ru: '2 (скорее спокоен, но иногда устаю)', kz: '2 (көбінесе тыныш әрі зейінді)' },
      { value: 3, ru: '3 (нейтральное состояние)', kz: '3 (орташа)' },
      { value: 4, ru: '4 (часто чувствую усталость / выгорание)', kz: '4 (көбінесе шаршаған)' },
      { value: 5, ru: '5 (выгорел давно)', kz: '5 (ұзақ уақыттан бері шаршаған)' },
    ],
    risk: [4, 5],
  },
  enps10: {
    kind: 'number',
    min: 0,
    max: 10,
    promoters: [9, 10],
    detractors: [0, 1, 2, 3, 4, 5, 6],
    lowLabel: { ru: '0 — точно не порекомендую', kz: '0 — ұсынбаймын' },
    highLabel: { ru: '10 — обязательно порекомендую', kz: '10 — міндетті түрде ұсынамын' },
  },
  open: { kind: 'text', maxLength: 3000 },
};

// status: 'same' — как в прошлой волне; 'replaced' — заменён; 'new' — новый;
// 'extended' — расширен. comparable — можно ли сравнивать с волной 2025 года.
export const ENPS_QUESTIONS = [
  {
    id: 'pay', num: 1, block: 'drivers', scale: 'agree4', required: true, status: 'replaced', comparable: false,
    ru: 'Я удовлетворён(-на) уровнем своей оплаты труда',
    kz: 'Мен еңбекақымның деңгейіне қанағаттанамын',
  },
  {
    id: 'equipment', num: 2, block: 'drivers', scale: 'agree4', required: true, status: 'same', comparable: true,
    ru: 'Рабочее место оборудовано необходимой техникой',
    kz: 'Жұмыс орным қажетті техникамен жабдықталған',
  },
  {
    id: 'atmosphere', num: 3, block: 'drivers', scale: 'atmo5', required: true, status: 'same', comparable: true,
    ru: 'Атмосфера располагает к командной работе',
    kz: 'Ұжымдағы ахуал командалық жұмысқа қолайлы',
  },
  {
    id: 'manager', num: 4, block: 'drivers', scale: 'agree4', required: true, status: 'same', comparable: true,
    ru: 'Мой руководитель оказывает мне поддержку',
    kz: 'Басшым маған қолдау көрсетеді',
  },
  {
    id: 'interaction', num: 5, block: 'drivers', scale: 'agree4', required: true, status: 'same', comparable: true,
    ru: 'Понимаю, с какими подразделениями взаимодействовать',
    kz: 'Қандай бөлімшелермен өзара әрекеттесу керектігін түсінемін',
  },
  {
    id: 'career', num: 6, block: 'drivers', scale: 'agree4', required: true, status: 'same', comparable: true,
    ru: 'Вижу перспективы своего карьерного роста',
    kz: 'Мансаптық өсуімнің болашағын көремін',
  },
  {
    id: 'growth', num: 7, block: 'engagement', scale: 'agree4', required: true, status: 'same', comparable: true,
    ru: 'Работа позволяет мне профессионально расти',
    kz: 'Жұмыс маған кәсіби тұрғыда өсуге мүмкіндік береді',
  },
  {
    id: 'plan', num: 8, block: 'engagement', scale: 'agree4', required: true, status: 'same', comparable: true,
    ru: 'Планирую работать в компании ближайшие 2–3 года',
    kz: 'Алдағы 2–3 жылда компанияда жұмыс істеуді жоспарлап отырмын',
  },
  {
    id: 'state', num: 9, block: 'state', scale: 'state5', required: true, status: 'same', comparable: true,
    ru: 'Моё состояние на работе (уровень выгорания)',
    kz: 'Жұмыстағы жай-күйім (эмоционалдық күйіп-жану деңгейі)',
  },
  {
    id: 'recognition', num: 10, block: 'drivers', scale: 'agree4', required: true, status: 'new', comparable: false,
    ru: 'Мои усилия замечают и ценят',
    kz: 'Менің еңбегімді байқап, бағалайды',
  },
  {
    id: 'workload', num: 11, block: 'drivers', scale: 'agree4', required: true, status: 'new', comparable: false,
    ru: 'Объём моей нагрузки позволяет мне восстанавливаться',
    kz: 'Жұмыс жүктемемнің көлемі күш-қуатымды қалпына келтіруге мүмкіндік береді',
  },
  {
    id: 'voice', num: 12, block: 'drivers', scale: 'agree4', required: true, status: 'new', comparable: false,
    ru: 'Я могу открыто высказать своё мнение, не опасаясь негативных последствий',
    kz: 'Мен жағымсыз салдардан қорықпай, өз пікірімді ашық айта аламын',
  },
  {
    id: 'effort', num: 13, block: 'engagement', scale: 'agree4', required: true, status: 'new', comparable: false,
    ru: 'Я готов(-а) прикладывать дополнительные усилия ради результата компании',
    kz: 'Компанияның нәтижесі үшін қосымша күш салуға дайынмын',
  },
  {
    id: 'open', num: 14, block: 'open', scale: 'open', required: false, status: 'extended', comparable: false,
    ru: 'Какие аспекты работы в компании стоит улучшить и какие стоит сохранить?',
    kz: 'Компаниядағы жұмыстың қандай тұстарын жақсарту керек, ал қандайларын сақтап қалған жөн?',
  },
  {
    id: 'enps', num: 15, block: 'enps', scale: 'enps10', required: true, status: 'new', comparable: false,
    ru: 'Насколько вероятно, что вы порекомендуете Engineering Services как место работы другу или знакомому?',
    kz: 'Engineering Services компаниясын жұмыс орны ретінде досыңызға немесе танысыңызға ұсынуыңыз қаншалықты ықтимал?',
  },
];

export const ENPS_COMMENT_ID = 'open';
export const ENPS_COMMENT_MAX = ENPS_SCALES.open.maxLength;

// Вопросы с оценкой (без открытого). Порядок = порядок в форме.
export const ENPS_SCORED_QUESTIONS = ENPS_QUESTIONS.filter((q) => q.scale !== 'open');

export function getQuestion(id) {
  return ENPS_QUESTIONS.find((q) => q.id === id) || null;
}

export function isValidAnswerValue(question, value) {
  const scale = ENPS_SCALES[question.scale];
  if (!scale || typeof value !== 'number' || !Number.isInteger(value)) return false;
  if (scale.kind === 'choice') return scale.options.some((o) => o.value === value);
  if (scale.kind === 'number') return value >= scale.min && value <= scale.max;
  return false;
}

// Проверка и очистка ответа сотрудника. Возвращает { ok, answers, comment }
// либо { ok:false, error, missing } — answers содержит ТОЛЬКО известные id
// и только валидные числа (всё лишнее отбрасывается, чтобы в базу не попало
// ничего, по чему можно опознать человека).
export function validateEnpsSubmission(rawAnswers, rawComment) {
  const src = rawAnswers && typeof rawAnswers === 'object' && !Array.isArray(rawAnswers) ? rawAnswers : {};
  const answers = {};
  const missing = [];
  ENPS_SCORED_QUESTIONS.forEach((q) => {
    const v = src[q.id];
    if (isValidAnswerValue(q, v)) {
      answers[q.id] = v;
    } else if (q.required) {
      missing.push(q.id);
    }
  });
  if (missing.length > 0) {
    return { ok: false, error: 'incomplete', missing };
  }
  let comment = '';
  if (typeof rawComment === 'string') {
    comment = rawComment.replace(/\r\n/g, '\n').trim().slice(0, ENPS_COMMENT_MAX);
  }
  return { ok: true, answers, comment };
}

// ── Тексты интерфейса формы (RU / KZ). Казахский перевод служебных текстов
// сделан черновой — перед запуском его должен проверить носитель языка. ──
export const ENPS_UI = {
  ru: {
    langRu: 'Русский',
    langKz: 'Қазақша',
    heading: 'Опрос вовлечённости',
    anonTitle: 'Опрос анонимный',
    anonText:
      'Личная ссылка нужна только для того, чтобы каждый мог ответить один раз: она не связана с вашими ответами. ' +
      'Мы не спрашиваем должность, подразделение и стаж. Ответы видит только HR-директор и те, кому она дала доступ. ' +
      'Тексты комментариев (без имён) анализируются AI-сервисом Anthropic, чтобы выделить темы. ' +
      'Опрос займёт около 5 минут.',
    scaleHint: 'Выберите один вариант в каждом вопросе.',
    optional: 'необязательно',
    commentPlaceholder: 'Напишите своими словами. Не указывайте имена и подробности, по которым можно вас узнать.',
    progress: (done, total) => `Отвечено ${done} из ${total}`,
    submit: 'Отправить ответы',
    submitting: 'Отправляем…',
    needAll: 'Ответьте на все обязательные вопросы — они подсвечены.',
    errorSend: 'Не удалось отправить ответы. Проверьте интернет и попробуйте ещё раз.',
    thankTitle: 'Спасибо за ответы!',
    thankText: 'Ваши ответы сохранены. Итоги и план действий мы расскажем всем сотрудникам.',
    usedTitle: 'Вы уже прошли опрос',
    usedText: 'Спасибо! Ваши ответы уже сохранены, повторно проходить опрос не нужно.',
    closedTitle: 'Опрос закрыт',
    closedText: 'Приём ответов завершён. Спасибо за интерес!',
    draftTitle: 'Опрос ещё не начался',
    draftText: 'Откройте ссылку, когда придёт сообщение о старте опроса.',
    invalidTitle: 'Ссылка недействительна',
    invalidText: 'Воспользуйтесь личной ссылкой из письма или сообщения. Если ссылки нет, напишите в HR.',
  },
  kz: {
    langRu: 'Русский',
    langKz: 'Қазақша',
    heading: 'Қызметке тартылу сауалнамасы',
    anonTitle: 'Сауалнама анонимді',
    anonText:
      'Жеке сілтеме әр қызметкер бір рет қана жауап беруі үшін қажет: ол сіздің жауаптарыңызбен байланыспайды. ' +
      'Біз лауазымды, бөлімшені және жұмыс өтілін сұрамаймыз. Жауаптарды тек HR-директор және ол қолжетімділік берген адамдар көреді. ' +
      'Пікірлердің мәтіндері (аттарсыз) тақырыптарды анықтау үшін Anthropic AI-сервисімен талданады. ' +
      'Сауалнама шамамен 5 минутты алады.',
    scaleHint: 'Әр сұрақта бір нұсқаны таңдаңыз.',
    optional: 'міндетті емес',
    commentPlaceholder: 'Өз сөзіңізбен жазыңыз. Сізді танытатын аттар мен мәліметтерді көрсетпеңіз.',
    progress: (done, total) => `${total} сұрақтың ${done}-іне жауап берілді`,
    submit: 'Жауаптарды жіберу',
    submitting: 'Жіберіліп жатыр…',
    needAll: 'Барлық міндетті сұрақтарға жауап беріңіз — олар белгіленген.',
    errorSend: 'Жауаптарды жіберу мүмкін болмады. Интернетті тексеріп, қайталап көріңіз.',
    thankTitle: 'Жауаптарыңыз үшін рахмет!',
    thankText: 'Жауаптарыңыз сақталды. Қорытындылар мен іс-шаралар жоспарын барлық қызметкерлерге жеткіземіз.',
    usedTitle: 'Сіз сауалнамадан өтіп қойдыңыз',
    usedText: 'Рахмет! Жауаптарыңыз сақталған, қайта өтудің қажеті жоқ.',
    closedTitle: 'Сауалнама жабылды',
    closedText: 'Жауаптарды қабылдау аяқталды. Қызығушылығыңыз үшін рахмет!',
    draftTitle: 'Сауалнама әлі басталған жоқ',
    draftText: 'Сауалнаманың басталғаны туралы хабарлама келгенде сілтемені ашыңыз.',
    invalidTitle: 'Сілтеме жарамсыз',
    invalidText: 'Хаттағы немесе хабарламадағы жеке сілтемені пайдаланыңыз. Сілтеме болмаса, HR-ға жазыңыз.',
  },
};
