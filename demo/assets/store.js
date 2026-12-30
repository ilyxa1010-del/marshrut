// Данные, расчёты и форматирование. Без DOM — этот модуль тестируется в Node.

export const CATEGORIES = [
  { id: 'food',      label: 'Еда',             emoji: '🍜', core: true },
  { id: 'stay',      label: 'Жильё',           emoji: '🏨', core: true },
  { id: 'flight',    label: 'Авиа',            emoji: '✈️', core: true },
  { id: 'train',     label: 'ЖД',              emoji: '🚆', core: true },
  { id: 'taxi',      label: 'Такси',           emoji: '🚕', core: true },
  { id: 'excursion', label: 'Экскурсии',       emoji: '🗺️', core: true },
  { id: 'shopping',  label: 'Покупки',        emoji: '🛍️', core: true },
  { id: 'fun',       label: 'Развлечения',     emoji: '🎟️', core: true },
  { id: 'other',     label: 'Другое',          emoji: '💳', core: true },
  { id: 'transport', label: 'Транспорт',       emoji: '🚕' },
  { id: 'connect',   label: 'Связь',           emoji: '📶' },
  { id: 'docs',      label: 'Виза и документы', emoji: '🛂' },
  { id: 'tips',      label: 'Чаевые',          emoji: '💵' },
];

export const CURRENCIES = [
  { code: 'RUB', label: '₽ Российский рубль', short: '₽ Рубль' },
  { code: 'USD', label: '$ Доллар США', short: '$ Доллар' },
  { code: 'EUR', label: '€ Евро', short: '€ Евро' },
  { code: 'CNY', label: '¥ Китайский юань', short: '¥ Юань' },
  { code: 'HKD', label: 'HK$ Гонконгский доллар', short: 'HK$ Гонконг' },
  { code: 'VND', label: '₫ Вьетнамский донг', short: '₫ Донг' },
  { code: 'MYR', label: 'RM Малайзийский ринггит', short: 'RM Ринггит' },
  { code: 'SGD', label: 'S$ Сингапурский доллар', short: 'S$ Сингапур' },
  { code: 'JPY', label: '¥ Японская иена', short: '¥ Иена' },
  { code: 'THB', label: '฿ Тайский бат', short: '฿ Бат' },
  { code: 'TRY', label: '₺ Турецкая лира', short: '₺ Лира' },
  { code: 'UZS', label: 'soʻm Узбекский сум', short: 'soʻm Сум' },
  { code: 'GEL', label: '₾ Грузинский лари', short: '₾ Лари' },
  { code: 'KZT', label: '₸ Казахстанский тенге', short: '₸ Тенге' },
  { code: 'AED', label: 'د.إ Дирхам ОАЭ', short: 'د.إ Дирхам' },
  { code: 'GBP', label: '£ Фунт стерлингов', short: '£ Фунт' },
  { code: 'KRW', label: '₩ Южнокорейская вона', short: '₩ Вона' },
  { code: 'INR', label: '₹ Индийская рупия', short: '₹ Рупия' },
  { code: 'IDR', label: 'Rp Индонезийская рупия', short: 'Rp Рупия' },
  { code: 'EGP', label: 'E£ Египетский фунт', short: 'E£ Фунт' },
  { code: 'RSD', label: 'дин Сербский динар', short: 'дин Динар' },
  { code: 'AMD', label: '֏ Армянский драм', short: '֏ Драм' },
];

// Валюты для конвертера — только те, что реально нужны в поездке.
export const CONVERTER_CODES = ['RUB', 'USD', 'EUR', 'CNY', 'HKD', 'SGD', 'VND', 'IDR', 'MYR', 'JPY', 'THB', 'TRY', 'UZS'];

export const DEFAULT_TRAVELERS = ['Я', 'Попутчик 1', 'Попутчик 2', 'Попутчик 3'];

export function makeTravelers(names = DEFAULT_TRAVELERS) {
  const now = new Date().toISOString();
  return names.map((name) => ({ id: uid('trv'), name, updatedAt: now }));
}

export const CHECKLIST_TEMPLATE = [
  'Паспорт и копии',
  'Билеты и брони',
  'Страховка',
  'Зарядки и повербанк',
  'Аптечка',
];

// У демо своё хранилище: оно не должно пересекаться с рабочей версией «Маршрута».
const STORAGE_KEY = 'marshrut.demo.v1';

export function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`;
}

export function defaultState() {
  return {
    v: 1,
    settings: { rates: { RUB: 1 }, ratesUpdated: null, baseCurrency: 'RUB', rateHistory: [], customRates: {}, rateMode: 'auto', placesOrigin: '', imageProvider: 'bing', mapProvider: 'apple' },
    trips: [],
    // Синхронизация: что изменено локально, что удалено, докуда дочитали облако.
    dirty: [],
    deletedIds: [],
    lastSync: null,
  };
}

/* ---------- Даты (локальные, без UTC-сдвигов) ---------- */

export function parseDate(isoStr) {
  const [y, m, d] = String(isoStr).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function toIso(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

export function todayIso() {
  return toIso(new Date());
}

export function addDays(isoStr, n) {
  const d = parseDate(isoStr);
  d.setDate(d.getDate() + n);
  return toIso(d);
}

export function datesBetween(start, end) {
  if (!start) return [];
  const out = [];
  let cur = start;
  let guard = 0;
  while (cur <= end && guard < 400) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard++;
  }
  if (!out.length) out.push(start);
  return out;
}

export function tripDates(trip) {
  const start = trip.start || todayIso();
  const end = trip.end && trip.end >= start ? trip.end : start;
  return datesBetween(start, end);
}

export function daysLeft(trip, today = todayIso()) {
  const end = trip.end || trip.start || today;
  if (end < today) return 0;
  const one = 86400000;
  return Math.round((parseDate(end) - parseDate(today)) / one) + 1;
}

export function tripStatus(trip, today = todayIso()) {
  const start = trip.start || today;
  const end = trip.end || start;
  if (end < today) return 'past';
  if (start > today) return 'future';
  return 'live';
}

/* ---------- Форматирование ---------- */

const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTHS_FULL = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

export function fmtRange(start, end) {
  if (!start) return '';
  const a = parseDate(start);
  const b = parseDate(end || start);
  const sameMonth = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
  if (toIso(a) === toIso(b)) return `${a.getDate()} ${MONTHS_SHORT[a.getMonth()]} ${a.getFullYear()}`;
  if (sameMonth) return `${a.getDate()}–${b.getDate()} ${MONTHS_SHORT[a.getMonth()]} ${a.getFullYear()}`;
  return `${a.getDate()} ${MONTHS_SHORT[a.getMonth()]} ${a.getFullYear()} – ${b.getDate()} ${MONTHS_SHORT[b.getMonth()]} ${b.getFullYear()}`;
}

export function fmtDayLong(isoStr) {
  const d = parseDate(isoStr);
  return `${d.getDate()} ${MONTHS_FULL[d.getMonth()]}, ${WEEKDAYS[d.getDay()]}`;
}

export function fmtDayShort(isoStr) {
  const d = parseDate(isoStr);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}, ${WEEKDAYS[d.getDay()]}`;
}

export function fmtMonthYear(isoStr) {
  const d = parseDate(isoStr);
  return `${MONTHS_FULL[d.getMonth()]} ${d.getFullYear()}`;
}

export function money(value, currency = 'RUB') {
  const n = Number(value) || 0;
  try {
    return new Intl.NumberFormat('ru-RU', {
      style: 'currency',
      currency,
      maximumFractionDigits: Math.abs(n % 1) > 0.004 ? 2 : 0,
      minimumFractionDigits: 0,
    }).format(n);
  } catch {
    return `${Math.round(n).toLocaleString('ru-RU')} ${currency}`;
  }
}

export function num(value) {
  return (Number(value) || 0).toLocaleString('ru-RU');
}

/* ---------- Курсы ---------- */

// rates[X] = сколько рублей стоит 1 единица X (рубль за единицу)
export function toBase(amount, currency, baseCurrency, rates) {
  const a = Number(amount) || 0;
  if (currency === baseCurrency) return a;
  const from = rates?.[currency];
  const to = rates?.[baseCurrency];
  if (!from || !to) return a;
  return (a * from) / to;
}

/* ---------- Итоги поездки ---------- */

export function tripTotals(trip, rates) {
  const base = trip.currency || 'RUB';
  const spent = (trip.expenses || []).reduce((s, e) => s + (Number(e.base) || 0), 0);
  const planned = (trip.activities || [])
    .filter((a) => Number(a.cost) > 0)
    .reduce((s, a) => s + toBase(a.cost, a.currency || base, base, rates), 0);

  const byCategory = {};
  for (const cat of CATEGORIES) byCategory[cat.id] = 0;
  for (const e of trip.expenses || []) {
    byCategory[e.category] = (byCategory[e.category] || 0) + (Number(e.base) || 0);
  }

  const budget = Number(trip.budget) || 0;
  const remaining = budget - spent;
  const dates = tripDates(trip);
  const left = daysLeft(trip);
  const status = tripStatus(trip);

  // «В день»: до поездки делим на все её дни, во время — на оставшиеся.
  const spendDays = status === 'future' ? dates.length : status === 'live' ? left : 0;
  const perDay = spendDays > 0 && remaining > 0 ? remaining / spendDays : 0;

  return {
    base,
    budget,
    spent,
    planned,
    remaining,
    perDay,
    spendDays,
    daysLeft: left,
    dates,
    byCategory,
    progress: budget > 0 ? spent / budget : 0,
  };
}

/* ---------- Проживание по дням ---------- */

// Расходы-отели с датами заезда и выезда — из них строится проживание в плане.
export function stayExpenses(trip) {
  return (trip.expenses || []).filter((e) => (
    e.category === 'stay'
    && e.details?.checkIn
    && e.details?.checkOut
    && e.details.checkIn < e.details.checkOut
  ));
}

export function staysOn(stays, date) {
  return (stays || []).filter((e) => e.details.checkIn <= date && date < e.details.checkOut);
}

/* ---------- Создание и нормализация ---------- */

export function newTrip({ title, start, end, currency = 'RUB', budget = 0 }) {
  const now = new Date().toISOString();
  return {
    id: uid('trip'),
    title: title.trim(),
    start,
    end: end || start,
    currency,
    budget: Number(budget) || 0,
    note: '',
    timezone: '',
    travelers: makeTravelers(),
    activities: [],
    expenses: [],
    checklist: [],
    places: [],
    tombstones: { activities: {}, expenses: {}, checklist: {}, places: {} },
    metaUpdatedAt: now,
    updatedAt: now,
    createdAt: now,
  };
}

export function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const state = {
    ...base,
    ...raw,
    settings: { ...base.settings, ...(raw.settings || {}) },
  };
  if (!state.settings.rates || typeof state.settings.rates !== 'object') state.settings.rates = { RUB: 1 };
  if (!Array.isArray(state.settings.rateHistory)) state.settings.rateHistory = [];
  if (!Array.isArray(state.trips)) state.trips = [];
  if (!Array.isArray(state.dirty)) state.dirty = [];
  if (!Array.isArray(state.deletedIds)) state.deletedIds = [];
  if (!state.lastSync) state.lastSync = null;

  const stamp = (value) => value || new Date().toISOString();

  state.trips = state.trips.filter(Boolean).map((t) => {
    const base = stamp(t.updatedAt || t.createdAt);
    const items = (list) => (Array.isArray(list) ? list.filter(Boolean) : []).map((item) => ({
      ...item,
      updatedAt: item.updatedAt || base,
    }));

    const travelers = (Array.isArray(t.travelers) && t.travelers.length
      ? t.travelers.filter(Boolean).map((person) => ({
          id: person.id || uid('trv'),
          name: person.name || 'Без имени',
          updatedAt: person.updatedAt || base,
        }))
      : makeTravelers());

    const firstTraveler = travelers[0].id;

    return {
      id: t.id || uid('trip'),
      title: t.title || 'Поездка',
      start: t.start || todayIso(),
      end: t.end || t.start || todayIso(),
      currency: t.currency || 'RUB',
      budget: Number(t.budget) || 0,
      note: t.note || '',
      timezone: t.timezone || '',
      travelers,
      activities: items(t.activities),
      expenses: items(t.expenses),
      checklist: items(t.checklist).map((item) => ({
        ...item,
        travelerId: item.travelerId || firstTraveler,
      })),
      places: items(t.places).map((place) => ({ ...place, visited: Boolean(place.visited) })),
      tombstones: {
        activities: t.tombstones?.activities || {},
        expenses: t.tombstones?.expenses || {},
        checklist: t.tombstones?.checklist || {},
        places: t.tombstones?.places || {},
      },
      metaUpdatedAt: t.metaUpdatedAt || base,
      updatedAt: base,
      createdAt: t.createdAt || base,
    };
  });

  return state;
}

/* ---------- Хранилище ---------- */

export function loadState() {
  try {
    if (typeof localStorage === 'undefined') return defaultState();
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    return normalizeState(JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

export function saveState(state) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export { STORAGE_KEY };
