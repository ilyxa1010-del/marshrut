// Демо-данные для новой PWA-версии. Даты считаются от дня первого запуска,
// чтобы поездка всегда была «через неделю», а не уезжала в прошлое.

import {
  addDays, todayIso, newTrip, makeTravelers, toBase, uid, defaultState,
} from './store.js';

export const DEMO_TRIP_ID = 'demo-ist';
export const DEMO_TRIP_IDS = ['demo-ist', 'demo-tbilisi'];

// Учебные курсы: демо работает офлайн и не зависит от биржи.
export const DEMO_RATES = {
  RUB: 1,
  USD: 92,
  EUR: 101,
  TRY: 2.65,
  THB: 2.85,
  CNY: 12.6,
  GEL: 33.5,
  GBP: 118,
  AED: 25,
  JPY: 0.6,
};

export const DEMO_CURRENCIES = [
  { code: 'RUB', symbol: '₽', name: 'Рубль' },
  { code: 'TRY', symbol: '₺', name: 'Лира' },
  { code: 'EUR', symbol: '€', name: 'Евро' },
  { code: 'USD', symbol: '$', name: 'Доллар' },
  { code: 'THB', symbol: '฿', name: 'Бат' },
  { code: 'CNY', symbol: '¥', name: 'Юань' },
  { code: 'GEL', symbol: '₾', name: 'Лари' },
];

export function hasDemo(state) {
  return Boolean(state?.trips?.some((trip) => trip.id === DEMO_TRIP_ID));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function demoExpense(factory, rates) {
  return ({
    id: uid('exp'), date: '', title: '', amount: 0, currency: 'RUB',
    category: 'other', comment: '', createdAt: '', ...factory,
    base: round2(toBase(factory.amount, factory.currency || 'RUB', 'RUB', rates)),
  });
}

function buildIstanbul(today, rates) {
  const start = addDays(today, 7);
  const end = addDays(start, 5);
  const trip = newTrip({
    title: 'Стамбул',
    start,
    end,
    currency: 'RUB',
    budget: 150000,
  });

  trip.id = DEMO_TRIP_ID;
  trip.note = 'Город, где встречаются два континента';
  trip.travelers = makeTravelers(['Я', 'Аня']);
  const [me, anya] = trip.travelers;

  const at = (offset, time, title, place, category, cost = 0, currency = 'RUB', extra = {}) => ({
    id: uid('act'),
    date: addDays(start, offset),
    time,
    title,
    place,
    category,
    cost,
    currency: cost ? currency : 'RUB',
    note: '',
    done: false,
    attachments: [],
    ...extra,
  });

  trip.activities = [
    at(0, '14:20', 'Прилёт в Стамбул', 'Аэропорт IST, терминал 1', 'flight'),
    at(0, '16:30', 'Заселение в отель', 'Бейоглу, квартал Галата', 'stay'),
    at(0, '19:30', 'Ужин в Каракёе', 'Karaköy Lokantası', 'food', 1450, 'TRY'),

    at(1, '09:30', 'Айя-София', 'Sultanahmet', 'excursion', 55, 'EUR'),
    at(1, '11:30', 'Цистерна Базилика', 'Yerebatan, вход со стороны площади', 'excursion', 30, 'EUR'),
    at(1, '13:30', 'Обед на Гранд-базаре', 'Beyazıt', 'food', 650, 'TRY'),
    at(1, '17:00', 'Галатская башня на закате', 'Galata, билет на верхнюю смотровую', 'fun', 30, 'EUR'),

    at(2, '10:00', 'Прогулка на Босфоре', 'Причал Эминёню', 'fun', 900, 'TRY'),
    at(2, '13:00', 'Ортакёй и мечеть', 'Ortaköy, набережная', 'excursion'),
    at(2, '19:00', 'Ужин с видом на мост', 'Kumkapı', 'food', 2200, 'TRY'),

    at(3, '10:30', 'Дворец Долмабахче', 'Beşiktaş', 'excursion', 1200, 'TRY'),
    at(3, '14:00', 'Баклава и чай', 'Karaköy Güllüoğlu', 'food', 240, 'TRY'),
    at(3, '18:00', 'Шопинг на Истикляль', 'İstiklal Caddesi', 'shopping'),

    at(4, '10:00', 'Турецкая баня', 'Kılıç Ali Paşa Hamamı', 'fun', 1400, 'TRY'),
    at(4, '14:00', 'Рынок специй', 'Mısır Çarşısı', 'shopping', 700, 'TRY'),
    at(4, '20:00', 'Прощальный ужин', 'Karaköy, набережная', 'food', 1600, 'TRY'),

    at(5, '10:00', 'Завтрак и неспешные сборы', 'Отель, Бейоглу', 'food'),
    at(5, '12:30', 'Трансфер в аэропорт', 'IST, выезд заранее', 'transport', 850, 'TRY'),
    at(5, '16:00', 'Вылет домой', 'Аэропорт IST', 'flight'),
  ];

  const rows = [
    [0, 'Авиабилеты Москва — Стамбул', 34800, 'RUB', 'flight', 'Туда и обратно, ручная кладь'],
    [0, 'Отель в Бейоглу · 5 ночей', 24000, 'RUB', 'stay', 'Завтрак включён'],
    [0, 'Ужин в Каракёе', 1450, 'TRY', 'food', 'Мезе, рыба и чай'],
    [0, 'Трансфер из аэропорта', 800, 'TRY', 'transport', ''],
    [1, 'Айя-София и Цистерна', 85, 'EUR', 'excursion', 'Два билета'],
    [1, 'Завтрак и кофе', 380, 'TRY', 'food', ''],
    [1, 'Специи на Гранд-базаре', 650, 'TRY', 'shopping', 'Шафран и чай'],
    [1, 'Галатская башня на закате', 30, 'EUR', 'fun', ''],
    [2, 'Прогулка на Босфоре', 45, 'EUR', 'fun', ''],
    [2, 'Ужин с видом на мост', 2200, 'TRY', 'food', ''],
    [2, 'Паромы и трамваи', 300, 'TRY', 'transport', 'Проездной на день'],
    [3, 'Баклава и чай', 240, 'TRY', 'food', ''],
    [3, 'Дворец Долмабахче', 1200, 'TRY', 'excursion', ''],
    [3, 'Керамика ручной работы', 1800, 'TRY', 'shopping', ''],
    [4, 'Турецкая баня', 1400, 'TRY', 'fun', 'Хаммам и пилинг'],
    [4, 'Прощальный ужин', 1600, 'TRY', 'food', ''],
    [4, 'Такси вечером', 450, 'TRY', 'transport', ''],
    [5, 'Завтрак в отеле', 300, 'TRY', 'food', ''],
    [5, 'Сувениры домой', 1800, 'RUB', 'other', ''],
    [5, 'Трансфер в аэропорт', 850, 'TRY', 'transport', ''],
  ];

  trip.expenses = rows.map(([offset, title, amount, currency, category, comment], index) => (
    demoExpense({
      date: addDays(start, offset),
      title,
      amount,
      currency,
      category,
      comment,
      createdAt: new Date(2027, 0, 1, 9, index).toISOString(),
    }, rates)
  ));

  const check = (traveler, text, done = false) => ({
    id: uid('chk'),
    travelerId: traveler.id,
    text,
    done,
    updatedAt: new Date().toISOString(),
  });

  trip.checklist = [
    check(me, 'Паспорт и копии', true),
    check(me, 'Билеты и брони', true),
    check(me, 'Страховка', true),
    check(me, 'Зарядки и повербанк'),
    check(me, 'Аптечка'),
    check(me, 'Офлайн-карты Стамбула', true),
    check(me, 'Наличные лиры'),
    check(me, 'Купальник для хаммама'),

    check(anya, 'Паспорт и копии', true),
    check(anya, 'Билеты и брони', true),
    check(anya, 'Страховка', true),
    check(anya, 'Косметичка'),
    check(anya, 'Зарядка и повербанк', true),
    check(anya, 'Аптечка'),
    check(anya, 'Платье для ужина'),
    check(anya, 'Наличные лиры'),
  ];

  return trip;
}

function buildTbilisi(today, rates) {
  const start = addDays(today, -46);
  const end = addDays(start, 4);
  const trip = newTrip({
    title: 'Тбилиси',
    start,
    end,
    currency: 'RUB',
    budget: 70000,
  });

  trip.id = 'demo-tbilisi';
  trip.note = 'Тёплый город, где всё заканчивается застольем';
  trip.travelers = makeTravelers(['Я', 'Аня']);
  const [me, anya] = trip.travelers;

  const at = (offset, time, title, place, category, cost = 0, currency = 'RUB') => ({
    id: uid('act'),
    date: addDays(start, offset),
    time,
    title,
    place,
    category,
    cost,
    currency: cost ? currency : 'RUB',
    note: '',
    done: true,
    attachments: [],
  });

  trip.activities = [
    at(0, '13:00', 'Прилёт в Тбилиси', 'Аэропорт TBS', 'flight'),
    at(0, '16:00', 'Заселение в Сололаки', 'Старый город', 'stay'),
    at(0, '19:30', 'Ужин в «Шавi»', 'ул. Чавчавадзе', 'food', 1800, 'RUB'),
    at(1, '10:00', 'Серные бани', 'Абанотубани', 'fun', 1200, 'RUB'),
    at(1, '13:00', 'Мтацминда и канатка', 'Парк Мтацминда', 'fun', 600, 'RUB'),
    at(1, '19:00', 'Ужин с видом на город', 'Мтацминда', 'food', 2200, 'RUB'),
    at(2, '11:00', 'Метехи и Нарикала', 'Старый город', 'excursion'),
    at(2, '15:00', 'Рынок Дезертирка', 'Vagzali', 'shopping', 1500, 'RUB'),
    at(2, '20:00', 'Хинкали и вино', 'Кутаисская улица', 'food', 1600, 'RUB'),
    at(3, '10:30', 'Мцхета и Джвари', 'Мцхета', 'excursion', 800, 'RUB'),
    at(3, '19:00', 'Прощальный ужин', 'Старый город', 'food'),
    at(4, '11:00', 'Такси в аэропорт', 'Аэропорт TBS', 'taxi', 900, 'RUB'),
  ];

  const rows = [
    [0, 'Авиабилеты туда и обратно', 28400, 'RUB', 'flight', ''],
    [0, 'Апартаменты · 4 ночи', 19500, 'RUB', 'stay', 'С видом на горы'],
    [0, 'Ужин в «Шавi»', 1800, 'RUB', 'food', ''],
    [1, 'Серные бани и канатка', 2600, 'RUB', 'fun', ''],
    [1, 'Ужин с видом на город', 2200, 'RUB', 'food', ''],
    [2, 'Рынок Дезертирка', 2800, 'RUB', 'shopping', ''],
    [2, 'Хинкали и вино', 1600, 'RUB', 'food', ''],
    [3, 'Мцхета и Джвари', 1200, 'RUB', 'excursion', 'Входные билеты'],
    [4, 'Такси в аэропорт', 900, 'RUB', 'transport', ''],
  ];

  trip.expenses = rows.map(([offset, title, amount, currency, category, comment], index) => (
    demoExpense({
      date: addDays(start, offset),
      title,
      amount,
      currency,
      category,
      comment,
      createdAt: new Date(2026, 10, 1, 9, index).toISOString(),
    }, rates)
  ));

  const check = (traveler, text) => ({
    id: uid('chk'),
    travelerId: traveler.id,
    text,
    done: true,
    updatedAt: new Date().toISOString(),
  });

  trip.checklist = [
    check(me, 'Паспорт и копии'),
    check(me, 'Билеты и брони'),
    check(me, 'Страховка'),
    check(me, 'Зарядки и повербанк'),
    check(me, 'Аптечка'),
    check(anya, 'Паспорт и копии'),
    check(anya, 'Билеты и брони'),
    check(anya, 'Косметичка'),
  ];

  return trip;
}

/**
 * Добавляет демо-поездки в состояние. Возвращает то же состояние.
 * force=true полностью пересоздаёт демо-данные.
 */
export function seedDemoState(state, { force = false, today = todayIso() } = {}) {
  const target = state || defaultState();
  if (!force && hasDemo(target)) return target;

  const rates = { ...DEMO_RATES, ...(target.settings?.customRates || {}) };
  target.settings = {
    ...target.settings,
    baseCurrency: 'RUB',
    rates,
    ratesUpdated: new Date().toISOString(),
    rateMode: 'demo',
  };
  target.trips = (target.trips || []).filter((trip) => !DEMO_TRIP_IDS.includes(trip.id));
  target.trips.push(buildIstanbul(today, DEMO_RATES), buildTbilisi(today, DEMO_RATES));
  target.dirty = [];
  target.deletedIds = [];
  target.lastSync = null;
  return target;
}

export function resetDemoState() {
  return seedDemoState(defaultState(), { force: true });
}
