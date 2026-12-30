// «Маршрут · демо» — новый интерфейс поверх той же модели данных.
// Отдельное хранилище, отдельный service worker, основная версия не затрагивается.

import {
  CATEGORIES, parseDate, todayIso, tripDates, tripTotals, tripStatus,
  fmtRange, money, num, toBase, uid, loadState, saveState,
} from './store.js';
import { DEMO_CURRENCIES, DEMO_TRIP_ID, DEMO_TRIP_IDS, resetDemoState, seedDemoState } from './demo.js';
import {
  isConfigured, currentUser, signIn, signUp, signOut,
  pushRows, pullRows, mergeRows,
} from './sync.js';
import { refreshRates, ratesAreStale } from './rates.js';

const app = document.getElementById('app');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

let state = loadState();
seedDemoState(state);
saveState(state);

// Личный кабинет и синхронизация. Сессия у демо своя, чтобы выход отсюда
// не выбивал вход в основном «Маршруте» на том же домене.
let syncing = false;
let lastSyncError = '';
let syncTimer = null;
const SYNC_OWNER_KEY = 'marshrut.demo.syncOwner.v1';
const isDemoTripId = (id) => DEMO_TRIP_IDS.includes(id) || String(id || '').startsWith('demo-');

const selected = {
  date: null,
  category: 'all',
  travelerId: null,
  fx: { amount: 1000, from: 'TRY', to: 'RUB' },
};

const CORE_CATS = ['food', 'stay', 'flight', 'transport', 'excursion', 'shopping', 'fun', 'other'];
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const WD_FULL = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const MON = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

const CAT_META = {
  food: { label: 'Еда', color: '#FF6B4A', soft: '#FFE4DC', icon: 'food' },
  stay: { label: 'Жильё', color: '#6C63FF', soft: '#E9E6FF', icon: 'bed' },
  flight: { label: 'Авиа', color: '#2E7CE6', soft: '#E1EDFF', icon: 'plane' },
  transport: { label: 'Транспорт', color: '#0E9F94', soft: '#DDF4F0', icon: 'tram' },
  taxi: { label: 'Такси', color: '#0E9F94', soft: '#DDF4F0', icon: 'car' },
  excursion: { label: 'Экскурсии', color: '#DD9900', soft: '#FFF0CC', icon: 'pin' },
  shopping: { label: 'Покупки', color: '#DE4B8B', soft: '#FFE1EE', icon: 'bag' },
  fun: { label: 'Развлечения', color: '#9657E0', soft: '#EFE2FF', icon: 'ticket' },
  other: { label: 'Другое', color: '#77877F', soft: '#E8EEE9', icon: 'wallet' },
  train: { label: 'ЖД', color: '#2E7CE6', soft: '#E1EDFF', icon: 'train' },
  connect: { label: 'Связь', color: '#0E9F94', soft: '#DDF4F0', icon: 'signal' },
  docs: { label: 'Документы', color: '#169B62', soft: '#DDF4E8', icon: 'docs' },
  tips: { label: 'Чаевые', color: '#DD9900', soft: '#FFF0CC', icon: 'wallet' },
};

const CUR_BY_CODE = Object.fromEntries(DEMO_CURRENCIES.map((c) => [c.code, c]));
const TABS = [
  { id: 'overview', label: 'Обзор', icon: 'home' },
  { id: 'plan', label: 'План', icon: 'map' },
  { id: 'money', label: 'Деньги', icon: 'wallet' },
  { id: 'checklist', label: 'Сборы', icon: 'suitcase' },
];

/* ───────── Мелкие помощники ───────── */

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function icon(name, className = '') {
  return `<svg class="icon ${className}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function plural(n, one, few, many) {
  const a = Math.abs(Number(n)) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function cap(str) {
  return str ? str[0].toUpperCase() + str.slice(1) : str;
}

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}

function dateBits(iso) {
  const d = parseDate(iso);
  return {
    day: d.getDate(),
    month: MON[d.getMonth()],
    monthShort: MON[d.getMonth()].slice(0, 3),
    weekday: WD[d.getDay()],
    weekdayFull: WD_FULL[d.getDay()],
  };
}

function symbolOf(code) {
  return CUR_BY_CODE[code]?.symbol || code || '';
}

function nativeMoney(value, currency) {
  const n = Number(value) || 0;
  const text = new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: Math.abs(n % 1) > 0.004 ? 2 : 0,
    minimumFractionDigits: 0,
  }).format(n);
  return `${text} ${symbolOf(currency)}`;
}

function compactMoney(value, currency = 'RUB') {
  const n = Number(value) || 0;
  let text;
  try {
    text = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
  } catch {
    text = num(Math.round(n));
  }
  return `${text} ${symbolOf(currency)}`;
}

function catMeta(catId) {
  return CAT_META[catId] || CAT_META.other;
}

function catList(trip, totals) {
  return CATEGORIES
    .map((cat) => {
      const meta = catMeta(cat.id);
      const sum = Number(totals.byCategory[cat.id]) || 0;
      return { ...cat, ...meta, sum, share: totals.spent > 0 ? (sum / totals.spent) * 100 : 0 };
    })
    .filter((cat) => cat.sum > 0)
    .sort((a, b) => b.sum - a.sum);
}

function countSpan(target, { format = 'number', currency = '', round = false, className = '' } = {}) {
  return `<span class="${className}" data-count="${target}" data-format="${format}"${currency ? ` data-currency="${currency}"` : ''}${round ? ' data-round="1"' : ''}>${formatCount(target, { format, currency, round })}</span>`;
}

function formatCount(value, { format = 'number', currency = 'RUB', round = false } = {}) {
  let v = Number(value) || 0;
  if (round) v = Math.round(v);
  if (format === 'money') return money(v, currency);
  if (format === 'percent') return `${Math.round(v)}%`;
  return num(v);
}

function formatFx(value, currency) {
  return nativeMoney(value, currency);
}

function getRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  if (parts[0] === 'trip' && parts[1]) {
    return {
      tripId: parts[1],
      tab: TABS.some((t) => t.id === parts[2]) ? parts[2] : 'overview',
      view: 'trip',
    };
  }
  if (parts[0] === 'account') return { tripId: null, tab: null, view: 'account' };
  return { tripId: null, tab: null, view: 'trips' };
}

function findTrip(id) {
  return state.trips.find((trip) => trip.id === id) || null;
}

function currentTrip() {
  const route = getRoute();
  return (route.tripId && findTrip(route.tripId)) || findTrip(DEMO_TRIP_ID) || state.trips[0] || null;
}

function tripUrl(trip, tab = 'overview') {
  return `#/trip/${encodeURIComponent(trip.id)}/${tab}`;
}

function activeDate(trip) {
  const dates = tripDates(trip);
  if (selected.date && dates.includes(selected.date)) return selected.date;
  const status = tripStatus(trip);
  if (status === 'live' && dates.includes(todayIso())) return todayIso();
  return dates[0] || trip.start;
}

function activeTraveler(trip) {
  const travelers = trip.travelers || [];
  if (selected.travelerId && travelers.some((p) => p.id === selected.travelerId)) return selected.travelerId;
  return travelers[0]?.id || null;
}

function activeCategory() {
  return selected.category !== 'all' && CAT_META[selected.category] ? selected.category : 'all';
}

function touchTrip(trip) {
  const now = new Date().toISOString();
  trip.updatedAt = now;
  trip.metaUpdatedAt = now;
  if (!isDemoTripId(trip.id)) {
    if (!state.dirty.includes(trip.id)) state.dirty.push(trip.id);
    scheduleSync();
  }
}

function go(hash) {
  if (location.hash === hash) {
    render({ keepScroll: false, animateNumbers: false });
  } else {
    location.hash = hash;
  }
}

function refresh() {
  saveState(state);
  render({ keepScroll: true, animateNumbers: false });
}

/* ───────── Расчёты для экранов ───────── */

function spentByDate(trip) {
  const map = {};
  for (const e of trip.expenses || []) {
    map[e.date] = (map[e.date] || 0) + (Number(e.base) || 0);
  }
  return map;
}

function plannedByDate(trip) {
  const map = {};
  const rates = state.settings.rates || {};
  const base = trip.currency || 'RUB';
  for (const a of trip.activities || []) {
    const cost = Number(a.cost) || 0;
    if (cost > 0) {
      map[a.date] = (map[a.date] || 0) + toBase(cost, a.currency || base, base, rates);
    }
  }
  return map;
}

function dayStats(trip, dates, { excludeFixed = false } = {}) {
  const spentAll = spentByDate(trip);
  const spent = excludeFixed
    ? (trip.expenses || []).reduce((map, e) => {
        if (e.category === 'flight' || e.category === 'stay') return map;
        map[e.date] = (map[e.date] || 0) + (Number(e.base) || 0);
        return map;
      }, {})
    : spentAll;
  const planned = plannedByDate(trip);
  return dates.map((date, index) => {
    const acts = (trip.activities || []).filter((a) => a.date === date);
    return {
      date,
      index,
      spent: spent[date] || 0,
      planned: planned[date] || 0,
      count: acts.length,
      done: acts.filter((a) => a.done).length,
    };
  });
}

function activityCostBase(trip, activity) {
  const cost = Number(activity.cost) || 0;
  if (!(cost > 0)) return 0;
  return toBase(cost, activity.currency || trip.currency || 'RUB', trip.currency || 'RUB', state.settings.rates);
}

function nextActivity(trip, status, dates) {
  const sorted = [...(trip.activities || [])].sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`));
  if (!sorted.length) return null;
  if (status === 'past') {
    return { activity: sorted[sorted.length - 1], when: 'Последний пункт' };
  }
  const now = Date.now();
  const next = sorted.find((a) => {
    if (a.done) return false;
    const time = a.time || '00:00';
    return new Date(`${a.date}T${time}:00`).getTime() >= now;
  });
  if (!next) return null;
  return { activity: next, when: whenLabel(next, status) };
}

function whenLabel(activity, status) {
  if (status === 'past') return 'Воспоминание';
  const today = todayIso();
  const days = Math.round((parseDate(activity.date) - parseDate(today)) / 86400000);
  const time = activity.time || '';
  if (days < 0) return 'Уже прошло';
  if (days === 0) {
    if (!time) return 'Сегодня';
    const target = new Date(`${activity.date}T${time}:00`);
    const diffMin = Math.round((target.getTime() - Date.now()) / 60000);
    if (diffMin > 0 && diffMin < 90) return `Через ${diffMin} мин`;
    return `Сегодня в ${time}`;
  }
  if (days === 1) return time ? `Завтра в ${time}` : 'Завтра';
  return `Через ${days} ${plural(days, 'день', 'дня', 'дней')}`;
}

function checklistStats(trip) {
  const items = trip.checklist || [];
  const done = items.filter((i) => i.done).length;
  return { total: items.length, done, pct: items.length ? Math.round((done / items.length) * 100) : 0 };
}

function travelerStats(trip, travelerId) {
  const items = (trip.checklist || []).filter((i) => i.travelerId === travelerId);
  const done = items.filter((i) => i.done).length;
  return { total: items.length, done, pct: items.length ? Math.round((done / items.length) * 100) : 0 };
}

function budgetState(totals) {
  const hasBudget = totals.budget > 0;
  const pct = hasBudget ? totals.progress * 100 : 0;
  return {
    hasBudget,
    pct,
    ring: clamp(pct, 0, 100),
    over: hasBudget && totals.spent > totals.budget,
  };
}

/* ───────── Общие куски разметки ───────── */

function brandHTML(href = `#/trip/${DEMO_TRIP_ID}/overview`, small = false) {
  return `<a class="brand${small ? ' brand--small' : ''}" href="${href}" aria-label="Маршрут — к поездке">
    <span class="brand__mark">${icon('route')}</span>
    <span class="brand__name">маршрут<small>demo atlas</small></span>
  </a>`;
}

function pageHead({ eyebrow, title, sub = '', actions = '' }) {
  return `<header class="page-head">
    <div class="page-head__copy">
      <p class="eyebrow">${esc(eyebrow)}</p>
      <h1 class="page-title">${esc(title)}</h1>
      ${sub ? `<p class="page-sub">${esc(sub)}</p>` : ''}
    </div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}
  </header>`;
}

function emptyState({ iconName = 'spark', title, text, action = '' }) {
  return `<div class="empty-state">
    <span class="empty-state__icon">${icon(iconName)}</span>
    <h3>${esc(title)}</h3>
    <p>${esc(text)}</p>
    ${action}
  </div>`;
}

function cardHead({ iconName, color, soft, title, sub = '', link = '' }) {
  return `<header class="card__head">
    <div class="card__title">
      <span class="tile-icon" style="--c:${color};--cs:${soft}">${icon(iconName)}</span>
      <div><h2>${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
    </div>
    ${link}
  </header>`;
}

function tabbarHTML(trip, tab) {
  return `<nav class="tabbar" aria-label="Разделы поездки">
    ${TABS.map((item) => `
      <a class="tab${tab === item.id ? ' is-active' : ''}" href="${tripUrl(trip, item.id)}"${tab === item.id ? ' aria-current="page"' : ''}>
        ${icon(item.icon)}
        <span>${item.label}</span>
      </a>`).join('')}
  </nav>`;
}

function railHTML(trip, tab, totals, dates) {
  const status = tripStatus(trip);
  const b = budgetState(totals);
  const per = (trip.travelers || []).length;
  const railStatus = status === 'live' ? 'Идёт сейчас' : status === 'future' ? `Через ${Math.max(0, Math.round((parseDate(trip.start) - parseDate(todayIso())) / 86400000))} ${plural(Math.max(0, Math.round((parseDate(trip.start) - parseDate(todayIso())) / 86400000)), 'день', 'дня', 'дней')}` : 'Воспоминание';

  return `<aside class="rail">
    <div class="rail__top">
      ${brandHTML(tripUrl(trip))}
      <span class="demo-chip">demo</span>
    </div>

    <a class="rail__trip" href="${tripUrl(trip)}">
      <span class="rail__trip-art" aria-hidden="true"><i></i></span>
      <span class="rail__trip-kicker">${esc(railStatus)}</span>
      <strong>${esc(trip.title)}</strong>
      <span class="rail__trip-dates">${esc(fmtRange(trip.start, trip.end))}</span>
      <span class="rail__trip-bar"><i style="width:${b.hasBudget ? Math.min(100, b.pct) : 0}%"></i></span>
      <span class="rail__trip-money">${b.hasBudget ? `${Math.round(b.pct)}% бюджета` : 'Без лимита'} · ${per} ${plural(per, 'путешественник', 'путешественника', 'путешественников')}</span>
    </a>

    <nav class="rail-nav" aria-label="Разделы поездки">
      <span class="rail-nav__label">Поездка</span>
      ${TABS.map((item) => `
        <a class="rail-nav__item${tab === item.id ? ' is-active' : ''}" href="${tripUrl(trip, item.id)}"${tab === item.id ? ' aria-current="page"' : ''}>
          ${icon(item.icon)}
          <span>${item.label}</span>
          ${tab === item.id ? '<i class="rail-nav__dot"></i>' : ''}
        </a>`).join('')}
      <a class="rail-nav__item" href="#/trips">${icon('route')}<span>Все поездки</span></a>
    </nav>

    <div class="rail__bottom">
      <a class="rail__menu" href="#/account">
        ${icon('users')}
        <span><b>${currentUser() ? 'Личный кабинет' : 'Войти в кабинет'}</b><small>${currentUser() ? esc(currentUser().email || 'Аккаунт') : 'Синхронизация с облаком'}</small></span>
      </a>
      <button type="button" class="rail__menu" data-action="open-menu">
        ${icon('more')}
        <span><b>Демо-меню</b><small>Установка, экспорт, сброс</small></span>
      </button>
      <p class="rail__fine">Работает офлайн. Поездки кабинета синхронизируются, демо-истории остаются на устройстве.</p>
    </div>
  </aside>`;
}

/* ───────── Обзор ───────── */

function heroHTML(trip, totals, dates, status) {
  const b = budgetState(totals);
  const datediff = Math.round((parseDate(trip.start) - parseDate(todayIso())) / 86400000);
  const until = Math.max(0, datediff);
  const people = (trip.travelers || []).length;
  let badge;
  let countNum;
  let countLabel;
  if (status === 'future') {
    badge = until === 0 ? 'Старт сегодня' : `Через ${until} ${plural(until, 'день', 'дня', 'дней')}`;
    countNum = until;
    countLabel = 'до старта';
  } else if (status === 'live') {
    badge = 'Идёт сейчас';
    countNum = Math.max(1, totals.daysLeft);
    countLabel = 'впереди';
  } else {
    badge = 'Воспоминание';
    countNum = dates.length;
    countLabel = 'длилась';
  }
  const countUnit = plural(countNum, 'день', 'дня', 'дней');
  const cta = status === 'past' ? 'Открыть архив' : 'Открыть план';
  const footNote = b.over
    ? 'Бюджет уже перерасходован'
    : status === 'past'
      ? 'Все траты и впечатления на месте'
      : 'Билеты и отель уже заложены в бюджет';

  return `<section class="hero reveal" style="--i:0">
    <div class="hero__glow" aria-hidden="true"></div>
    <div class="hero__sun" aria-hidden="true"></div>
    <svg class="hero__art" viewBox="0 0 620 330" aria-hidden="true">
      <g opacity=".95">
        <rect x="24" y="112" width="13" height="218" rx="6.5" fill="#0A2521"/>
        <rect x="19" y="150" width="23" height="8" rx="4" fill="#0A2521"/>
        <polygon points="30.5,56 43,112 18,112" fill="#0A2521"/>
        <path d="M62 330V252c0-40 34-66 78-73-21-10-34-28-34-51 0-32 25-57 57-57 12 0 22 3 31 9 9-6 19-9 31-9 32 0 57 25 57 57 0 23-13 41-34 51 44 7 78 33 78 73v78z" fill="#09231F"/>
        <path d="M204 70c11-13 25-19 43-22v-14h8v14c18 3 32 9 43 22" fill="none" stroke="#09231F" stroke-width="10" stroke-linecap="round"/>
        <rect x="386" y="76" width="15" height="254" rx="7.5" fill="#0A2521"/>
        <rect x="380" y="142" width="27" height="9" rx="4.5" fill="#0A2521"/>
        <polygon points="393.5,16 408,76 379,76" fill="#0A2521"/>
        <path d="M428 330V264c0-32 28-53 63-59-17-8-27-23-27-41 0-26 20-46 46-46s46 20 46 46c0 18-10 33-27 41 35 6 63 27 63 59v66z" fill="#09231F"/>
        <path d="M512 330V190h8v-12l-5-7 5-7v-22h6v22l5 7-5 7v12h8v140z" fill="#0A2521"/>
      </g>
      <g fill="#F5C451" opacity=".62">
        <circle cx="126" cy="250" r="3"/><circle cx="156" cy="250" r="3"/><circle cx="186" cy="250" r="3"/>
        <circle cx="126" cy="278" r="3"/><circle cx="156" cy="278" r="3"/><circle cx="186" cy="278" r="3"/>
        <circle cx="472" cy="262" r="2.6"/><circle cx="498" cy="262" r="2.6"/><circle cx="524" cy="262" r="2.6"/>
        <circle cx="448" cy="288" r="2.6"/><circle cx="476" cy="288" r="2.6"/><circle cx="504" cy="288" r="2.6"/>
      </g>
      <g fill="none" stroke="#F7D58F" stroke-linecap="round" opacity=".5">
        <path d="M30 330h580" stroke-width="2"/>
        <path d="M336 300c48-10 84-34 100-76" stroke-width="2" stroke-dasharray="2 9"/>
        <path d="M40 96c88-42 176-26 250 12" stroke-width="1.5" stroke-dasharray="2 10"/>
      </g>
    </svg>
    <svg class="hero__plane" viewBox="0 0 800 420" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g>
        <path d="M-13 0 21 10 -2 18 5 9z" fill="#FFD27A"/>
        <animateMotion dur="13s" repeatCount="indefinite" rotate="auto" path="M420 124 C 500 44 590 154 760 56"/>
      </g>
    </svg>

    <header class="hero__top">
      <span class="hero__pill"><i></i>${esc(badge)}</span>
      <span class="hero__eyebrow">${status === 'past' ? 'из архива поездки' : 'следующая остановка'}</span>
    </header>

    <div class="hero__body">
      <div class="hero__copy">
        <h1 class="hero__title">${esc(trip.title)}</h1>
        <p class="hero__tagline">${esc(trip.note || 'Новая история уже в планах')}</p>
        <div class="hero__meta">
          <span>${icon('calendar')}${esc(fmtRange(trip.start, trip.end))}</span>
          <span>${icon('clock')}${dates.length} ${plural(dates.length, 'день', 'дня', 'дней')}</span>
          <span>${icon('users')}${people} ${plural(people, 'путешественник', 'путешественника', 'путешественников')}</span>
        </div>
      </div>
      <div class="hero__count" aria-label="${countNum} ${countUnit} ${countLabel}">
        <span>${countLabel}</span>
        <strong>${countNum}</strong>
        <em>${countUnit}</em>
      </div>
    </div>

    <footer class="hero__foot">
      <a class="btn btn--cream" href="${tripUrl(trip, 'plan')}">${icon('map')}<span>${cta}</span>${icon('arrow-right')}</a>
      <span class="hero__foot-note">${icon(b.over ? 'info' : 'check-circle')}${esc(footNote)}</span>
    </footer>
  </section>`;
}

function budgetCardHTML(trip, totals, status = 'future') {
  const cur = trip.currency || 'RUB';
  const b = budgetState(totals);
  const pctLabel = b.hasBudget ? Math.round(b.pct) : 0;
  const bigValue = b.hasBudget ? (b.over ? Math.abs(totals.remaining) : totals.remaining) : totals.spent;
  const label = !b.hasBudget ? 'Потрачено' : b.over ? 'Перерасход' : status === 'past' ? 'Не потрачено' : 'Осталось';
  const sub = b.hasBudget ? `из ${money(totals.budget, cur)}` : 'лимит не задан';
  const pill = b.over
    ? `${icon('info')}<span>бюджет превышен</span>`
    : b.hasBudget && totals.perDay > 0
      ? `${icon('trend')}<span>≈ ${money(Math.round(totals.perDay), cur)} в день</span>`
      : b.hasBudget
        ? `${icon('check-circle')}<span>планка взята</span>`
        : `${icon('spark')}<span>можно добавить лимит</span>`;

  return `<section class="card card--spot bento__budget reveal" style="--i:1">
    ${cardHead({
      iconName: 'wallet', color: '#FF6B4A', soft: '#FFE4DC',
      title: 'Бюджет', sub: 'Расходы поездки',
      link: `<a class="card-link" href="${tripUrl(trip, 'money')}">Детали ${icon('arrow-right')}</a>`,
    })}
    <div class="budget-card">
      <div class="donut donut--lg${b.over ? ' is-over' : ''}">
        <svg viewBox="0 0 132 132" aria-hidden="true">
          <defs>
            <linearGradient id="budget-ring" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stop-color="#FF8A5C"/><stop offset="1" stop-color="#FF5C3D"/>
            </linearGradient>
          </defs>
          <circle class="donut__track" cx="66" cy="66" r="53" pathLength="100"/>
          <circle class="donut__ring" cx="66" cy="66" r="53" pathLength="100" data-ring="${b.ring}" transform="rotate(-90 66 66)"/>
        </svg>
        <div class="donut__center"><strong>${pctLabel}%</strong><span>${b.over ? 'перерасход' : b.hasBudget ? 'бюджета' : 'без лимита'}</span></div>
      </div>
      <div class="budget-card__copy">
        <span class="label">${label}</span>
        <div class="money-big">${countSpan(Math.round(bigValue), { format: 'money', currency: cur, round: true })}</div>
        <p class="money-sub">${sub}</p>
        <span class="stat-pill${b.over ? ' is-bad' : ''}">${pill}</span>
      </div>
    </div>
  </section>`;
}

function nextCardHTML(trip, dates, status) {
  const next = nextActivity(trip, status, dates);
  const head = cardHead({
    iconName: 'spark', color: '#9B5DE5', soft: '#EFE2FF',
    title: status === 'past' ? 'Последний пункт' : 'Дальше по плану',
    sub: status === 'past' ? 'Чем закончилась поездка' : 'Ближайшее событие',
    link: `<a class="card-link" href="${tripUrl(trip, 'plan')}">План ${icon('arrow-right')}</a>`,
  });
  if (!next) {
    return `<section class="card card--spot bento__next reveal" style="--i:2">
      ${head}
      ${emptyState({ iconName: 'calendar', title: 'Пока свободно', text: 'Добавь событие в план — оно появится здесь.' })}
      <button type="button" class="btn btn--soft btn--sm btn--block" data-action="add-activity">${icon('plus')} Добавить событие</button>
    </section>`;
  }
  const a = next.activity;
  const meta = catMeta(a.category);
  const bits = dateBits(a.date);
  const dayNo = dates.indexOf(a.date) + 1;
  const cost = activityCostBase(trip, a);
  const href = `${tripUrl(trip, 'plan')}`;
  return `<section class="card card--spot bento__next reveal" style="--i:2">
    ${head}
    <a class="next-event" href="${href}" data-action="open-day" data-date="${esc(a.date)}" style="--c:${meta.color};--cs:${meta.soft}">
      <div class="next-event__top">
        <span class="next-event__time">${esc(a.time || '—')}</span>
        <span class="next-event__when">${esc(next.when)}</span>
      </div>
      <span class="tile-icon tile-icon--sm" style="--c:${meta.color};--cs:${meta.soft}">${icon(meta.icon)}</span>
      <h3>${esc(a.title)}</h3>
      ${a.place ? `<p class="next-event__place">${icon('pin')}${esc(a.place)}</p>` : ''}
      <div class="next-event__foot">
        <span>${dayNo > 0 ? `День ${dayNo}` : 'Архив'} · ${bits.day} ${bits.monthShort}</span>
        <span>${cost > 0 ? money(Math.round(cost), trip.currency) : next.when === 'Последний пункт' ? 'Финал' : 'Бесплатно'}</span>
      </div>
    </a>
  </section>`;
}

function packCardHTML(trip) {
  const stats = checklistStats(trip);
  const travelers = trip.travelers || [];
  return `<section class="card card--spot bento__pack reveal" style="--i:3">
    ${cardHead({
      iconName: 'suitcase', color: '#0E9F94', soft: '#DDF4F0', title: 'Сборы',
      link: `<a class="card-link card-link--icon" href="${tripUrl(trip, 'checklist')}" aria-label="Открыть сборы">${icon('arrow-right')}</a>`,
    })}
    <div class="pack-card">
      <div class="donut donut--sm donut--teal">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle class="donut__track" cx="50" cy="50" r="40" pathLength="100"/>
          <circle class="donut__ring" cx="50" cy="50" r="40" pathLength="100" data-ring="${stats.pct}" transform="rotate(-90 50 50)"/>
        </svg>
        <div class="donut__center"><strong>${stats.pct}%</strong></div>
      </div>
      <div class="pack-card__copy">
        <span class="label">Упаковано</span>
        <strong>${stats.done} <small>из ${stats.total}</small></strong>
        <span class="pack-card__hint">${stats.pct === 100 ? 'Всё на месте' : 'вещей в списке'}</span>
      </div>
    </div>
    <div class="pack-card__people">
      ${travelers.map((p) => {
        const ts = travelerStats(trip, p.id);
        return `<span class="person-mini"><i>${esc((p.name || '?').trim().charAt(0).toUpperCase())}</i><span>${esc(p.name)}</span><small>${ts.done}/${ts.total}</small></span>`;
      }).join('')}
    </div>
    <a class="btn btn--soft btn--sm btn--block" href="${tripUrl(trip, 'checklist')}">Открыть список ${icon('arrow-right')}</a>
  </section>`;
}

function rhythmCardHTML(trip, totals, dates) {
  const stats = dayStats(trip, dates, { excludeFixed: true });
  const cur = trip.currency || 'RUB';
  const max = Math.max(1, ...stats.map((s) => Math.max(s.spent, s.planned)));
  const groups = stats.map((s, i) => {
    const bits = dateBits(s.date);
    const spentH = clamp(s.spent / max, 0, 1) * 100;
    const planH = clamp(s.planned / max, 0, 1) * 100;
    return `<button type="button" class="chart-group" data-action="open-day" data-date="${esc(s.date)}" aria-label="День ${i + 1}, ${bits.weekday} ${bits.day} ${bits.month}: потрачено ${money(Math.round(s.spent), cur)}, по плану ${money(Math.round(s.planned), cur)}">
      <span class="chart-group__tip"><b>${money(Math.round(s.spent), cur)}</b> траты<br><b>${money(Math.round(s.planned), cur)}</b> план</span>
      <span class="chart-group__bars">
        <i class="chart-bar chart-bar--spent${s.spent === 0 ? ' is-zero' : ''}" style="--h:${Math.max(3, spentH)}%;--d:${i * 60}ms"></i>
        <i class="chart-bar chart-bar--plan${s.planned === 0 ? ' is-zero' : ''}" style="--h:${Math.max(3, planH)}%;--d:${i * 60 + 90}ms"></i>
      </span>
      <span class="chart-group__label"><b>${bits.weekday}</b><span>${bits.day}</span></span>
    </button>`;
  }).join('');

  return `<section class="card card--spot bento__rhythm reveal" style="--i:4">
    ${cardHead({
      iconName: 'trend', color: '#2E7CE6', soft: '#E1EDFF', title: 'Ритм поездки', sub: 'Ежедневные траты и план, без авиа и жилья',
      link: `<a class="card-link" href="${tripUrl(trip, 'money')}">Бюджет ${icon('arrow-right')}</a>`,
    })}
    <div class="chart">
      <div class="chart__y" aria-hidden="true">
        <span>${esc(compactMoney(max, cur))}</span>
        <span>${esc(compactMoney(max / 2, cur))}</span>
        <span>0</span>
      </div>
      <div class="chart__groups">${groups}</div>
    </div>
    <div class="chart__legend">
      <span><i class="legend-dot legend-dot--spent"></i>Потрачено</span>
      <span><i class="legend-dot legend-dot--plan"></i>По плану</span>
      <span class="chart__hint">Нажми на день — откроется план</span>
    </div>
  </section>`;
}

function categoriesCardHTML(trip, totals, mode = 'overview') {
  const cur = trip.currency || 'RUB';
  const all = catList(trip, totals);
  const list = mode === 'overview' ? all.slice(0, 5) : all;
  const max = all[0]?.sum || 1;
  const active = activeCategory();
  const filterOn = mode === 'money' && active !== 'all';
  const shown = filterOn ? list.filter((c) => c.id === active) : list;

  const rows = shown.map((c, i) => {
    const action = mode === 'overview' ? 'open-category' : 'filter-cat';
    return `<button type="button" class="cat-row${active === c.id && mode === 'money' ? ' is-active' : ''}" data-action="${action}" data-cat="${c.id}" style="--c:${c.color};--cs:${c.soft};--i:${i}">
      <span class="cat-row__icon">${icon(c.icon)}</span>
      <span class="cat-row__label"><b>${esc(c.label)}</b><small>${Math.round(c.share)}% трат</small></span>
      <span class="cat-row__sum">${money(Math.round(c.sum), cur)}</span>
      <span class="cat-row__bar"><i style="--w:${clamp(c.sum / max, 0, 1) * 100}%"></i></span>
    </button>`;
  }).join('');

  const link = mode === 'overview'
    ? `<a class="card-link" href="${tripUrl(trip, 'money')}">Все траты ${icon('arrow-right')}</a>`
    : filterOn
      ? `<button type="button" class="chip-btn" data-action="clear-filter">${icon('close')} Сбросить</button>`
      : `<span class="count-chip">${all.length} ${plural(all.length, 'категория', 'категории', 'категорий')}</span>`;

  const body = all.length
    ? `<div class="cat-list">${rows || all.map((c) => `<div class="cat-row cat-row--static" style="--c:${c.color};--cs:${c.soft}"><span class="cat-row__icon">${icon(c.icon)}</span><span class="cat-row__label"><b>${esc(c.label)}</b></span><span class="cat-row__sum">${money(Math.round(c.sum), cur)}</span><span class="cat-row__bar"><i style="--w:${clamp(c.sum / max, 0, 1) * 100}%"></i></span></div>`).join('')}</div>`
    : `<div class="mini-empty">${icon('wallet')}<span>Трат пока нет. Добавь первый расход, и здесь появится инфографика.</span></div>`;

  return `<section class="card card--spot ${mode === 'overview' ? 'bento__cats' : ''} reveal" style="--i:${mode === 'overview' ? 5 : 1}">
    ${cardHead({
      iconName: 'wallet', color: '#DE4B8B', soft: '#FFE1EE',
      title: mode === 'overview' ? 'Куда уходят деньги' : 'По категориям',
      sub: mode === 'overview' ? 'Главные статьи расходов' : (filterOn ? 'Нажми ещё раз, чтобы показать все' : 'Нажми на категорию, чтобы отфильтровать историю'),
      link,
    })}
    ${body}
    ${mode === 'overview' && all.length > 5 ? `<p class="card-footnote">Ещё ${all.length - 5} ${plural(all.length - 5, 'категория', 'категории', 'категорий')} — на экране «Деньги».</p>` : ''}
  </section>`;
}

function viewOverview(trip) {
  const totals = tripTotals(trip, state.settings.rates);
  const dates = tripDates(trip);
  const status = tripStatus(trip);
  const until = Math.max(0, Math.round((parseDate(trip.start) - parseDate(todayIso())) / 86400000));
  let title;
  let sub;
  if (status === 'future') {
    title = until === 0 ? 'Старт сегодня' : 'Скоро в путь';
    sub = until > 0
      ? `До старта ${until} ${plural(until, 'день', 'дня', 'дней')} · маршрут и бюджет под рукой`
      : 'Старт сегодня · маршрут и бюджет под рукой';
  } else if (status === 'live') {
    const dayNo = Math.max(1, dates.indexOf(todayIso()) + 1);
    title = 'Ты на месте';
    sub = `День ${dayNo} из ${dates.length} · смотри, что по плану сегодня`;
  } else {
    title = 'Как это было';
    sub = `${dates.length} ${plural(dates.length, 'день', 'дня', 'дней')} воспоминаний · расходы и маршрут сохранены`;
  }

  return `<div id="page" class="page">
    ${pageHead({
      eyebrow: 'Обзор поездки', title, sub,
      actions: `<button type="button" class="btn btn--ink btn--sm" data-action="add-expense">${icon('plus')}<span>Расход</span></button>`,
    })}
    ${heroHTML(trip, totals, dates, status)}
    <div class="bento">
      ${budgetCardHTML(trip, totals, status)}
      ${nextCardHTML(trip, dates, status)}
      ${packCardHTML(trip)}
      ${rhythmCardHTML(trip, totals, dates)}
      ${categoriesCardHTML(trip, totals, 'overview')}
    </div>
  </div>`;
}

/* ───────── План ───────── */

function dayChipHTML(trip, date, index, stats) {
  const bits = dateBits(date);
  const active = activeDate(trip) === date;
  return `<button type="button" class="day-chip${active ? ' is-active' : ''}" data-action="pick-day" data-date="${esc(date)}" aria-pressed="${active}" aria-label="День ${index + 1}, ${bits.day} ${bits.month}">
    <span class="day-chip__dow">${bits.weekday}</span>
    <strong>${bits.day}</strong>
    <span class="day-chip__mon">${bits.monthShort}</span>
    <i class="day-chip__dot${stats.count ? ' has-events' : ''}${stats.spent > 0 ? ' has-spent' : ''}"></i>
  </button>`;
}

function eventHTML(trip, activity, index) {
  const meta = catMeta(activity.category);
  const cost = activityCostBase(trip, activity);
  const title = esc(activity.title || 'Событие');
  return `<article class="event${activity.done ? ' is-done' : ''} reveal" style="--c:${meta.color};--cs:${meta.soft};--i:${Math.min(index + 2, 9)}">
    <div class="event__time">${esc(activity.time || '—')}</div>
    <div class="event__rail"><span class="event__node">${icon(meta.icon)}</span></div>
    <div class="event__card">
      <button type="button" class="event__main" data-action="edit-activity" data-id="${esc(activity.id)}">
        <span class="event__top">
          <span class="tag" style="--c:${meta.color};--cs:${meta.soft}"><i></i>${esc(meta.label)}</span>
          ${cost > 0 ? `<span class="event__cost">${money(Math.round(cost), trip.currency)}</span>` : ''}
        </span>
        <span class="event__title">${title}</span>
        ${activity.place ? `<span class="event__place">${icon('pin')}${esc(activity.place)}</span>` : ''}
        ${activity.note ? `<span class="event__note">${esc(activity.note)}</span>` : ''}
      </button>
      <div class="event__foot">
        <button type="button" class="check-toggle${activity.done ? ' is-on' : ''}" data-action="toggle-activity" data-id="${esc(activity.id)}" aria-pressed="${Boolean(activity.done)}">
          <span class="check-toggle__box">${icon('check')}</span>
          <span data-done-label>${activity.done ? 'Готово' : 'Отметить'}</span>
        </button>
        <button type="button" class="event__edit" data-action="edit-activity" data-id="${esc(activity.id)}" aria-label="Изменить событие">${icon('edit')}</button>
      </div>
    </div>
  </article>`;
}

function viewPlan(trip) {
  const dates = tripDates(trip);
  const date = activeDate(trip);
  const index = Math.max(0, dates.indexOf(date));
  const stats = dayStats(trip, dates);
  const current = stats[index] || { spent: 0, planned: 0, count: 0, done: 0 };
  const bits = dateBits(date);
  const acts = (trip.activities || [])
    .filter((a) => a.date === date)
    .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));
  const cur = trip.currency || 'RUB';
  const donePct = current.count ? Math.round((current.done / current.count) * 100) : 0;

  return `<div id="page" class="page">
    ${pageHead({
      eyebrow: 'Маршрут', title: 'План по дням', sub: 'Расписание поездки, день за днём',
      actions: `<button type="button" class="btn btn--ink btn--sm" data-action="add-activity">${icon('plus')}<span>Событие</span></button>`,
    })}

    <div class="day-strip" role="group" aria-label="Дни поездки">
      ${stats.map((s, i) => dayChipHTML(trip, s.date, i, s)).join('')}
    </div>

    <section class="day-hero reveal" style="--i:1">
      <div class="day-hero__copy">
        <p class="eyebrow eyebrow--light">День ${index + 1} из ${dates.length}</p>
        <h2>${cap(bits.weekdayFull)}, ${bits.day} ${bits.month}</h2>
        <p>${acts.length} ${plural(acts.length, 'событие', 'события', 'событий')} · выполнено ${current.done} из ${current.count}</p>
      </div>
      <div class="day-hero__stats">
        <div><span>Потрачено</span><strong>${money(Math.round(current.spent), cur)}</strong></div>
        <div><span>По плану</span><strong>${money(Math.round(current.planned), cur)}</strong></div>
      </div>
      <div class="day-hero__progress" aria-hidden="true"><i style="width:${donePct}%"></i></div>
    </section>

    ${acts.length
      ? `<div class="timeline">${acts.map((a, i) => eventHTML(trip, a, i)).join('')}</div>
         <button type="button" class="add-dashed" data-action="add-activity">${icon('plus')}<span>Добавить событие в этот день</span></button>`
      : emptyState({
          iconName: 'calendar',
          title: 'День пока свободен',
          text: 'Самое время добавить первое событие: прогулку, ужин или переезд.',
          action: `<button type="button" class="btn btn--ink" data-action="add-activity">${icon('plus')} Добавить событие</button>`,
        })}
  </div>`;
}

/* ───────── Деньги ───────── */

function moneyHeroHTML(trip, totals, status = 'future') {
  const cur = trip.currency || 'RUB';
  const b = budgetState(totals);
  const cats = catList(trip, totals);
  const bigValue = b.hasBudget ? (b.over ? Math.abs(totals.remaining) : totals.remaining) : totals.spent;
  const label = !b.hasBudget ? 'Потрачено' : b.over ? 'Перерасход' : status === 'past' ? 'Не потрачено' : 'Осталось';
  const pctLabel = b.hasBudget ? Math.round(b.pct) : 0;
  let offset = 0;

  const segments = cats.map((c, i) => {
    const share = clamp(c.sum / (totals.spent || 1), 0, 1) * 100;
    const gap = cats.length > 1 ? Math.min(0.9, share * 0.18) : 0;
    const len = Math.max(share - gap, 0.25);
    const item = `<circle class="segment" cx="78" cy="78" r="60" pathLength="100" fill="none" stroke="${c.color}" stroke-width="22" stroke-dasharray="0 100" stroke-dashoffset="${-offset}" data-seg="${len}" transform="rotate(-90 78 78)"><title>${esc(c.label)} — ${Math.round(c.share)}%</title></circle>`;
    offset += share;
    return item;
  }).join('');

  const perDay = b.hasBudget && !b.over && totals.perDay > 0
    ? `<span class="hero-chip">${icon('calendar')}≈ ${money(Math.round(totals.perDay), cur)} в день</span>`
    : b.over
      ? `<span class="hero-chip hero-chip--bad">${icon('info')}Перерасход ${money(Math.abs(Math.round(totals.remaining)), cur)}</span>`
      : '';
  const plannedChip = totals.planned > 0 ? `<span class="hero-chip">${icon('ticket')}В планах ещё ${money(Math.round(totals.planned), cur)}</span>` : '';

  return `<section class="money-hero reveal" style="--i:0">
    <div class="money-hero__glow" aria-hidden="true"></div>
    <div class="money-hero__copy">
      <p class="eyebrow eyebrow--light">Бюджет поездки</p>
      <span class="money-hero__label">${label}</span>
      <div class="money-hero__amount">${countSpan(Math.round(bigValue), { format: 'money', currency: cur, round: true })}</div>
      <p class="money-hero__sub">${b.hasBudget ? `${money(Math.round(totals.spent), cur)} потрачено из ${money(totals.budget, cur)}` : `Лимит не задан · потрачено ${money(Math.round(totals.spent), cur)}`}</p>
      <div class="money-hero__chips">${perDay}${plannedChip}</div>
    </div>
    <div class="money-hero__chart">
      <div class="donut donut--xl">
        <svg viewBox="0 0 156 156" aria-hidden="true">
          <circle class="donut__track" cx="78" cy="78" r="60" fill="none" stroke-width="22" pathLength="100"/>
          ${segments}
        </svg>
        <div class="donut__center"><strong>${pctLabel}%</strong><span>${b.over ? 'перерасход' : b.hasBudget ? 'бюджета' : 'без лимита'}</span></div>
      </div>
    </div>
  </section>`;
}

function fxCardHTML() {
  const { amount, from, to } = selected.fx;
  return `<section class="card card--spot fx-card reveal" style="--i:2">
    ${cardHead({
      iconName: 'swap', color: '#0E9F94', soft: '#DDF4F0', title: 'Курс без паники', sub: 'Быстрый пересчёт валют',
    })}
    <div class="fx">
      <label class="field">
        <span class="field__label">Сколько меняем</span>
        <span class="fx__amount-wrap">
          <input class="input fx__amount" type="number" inputmode="decimal" min="0" step="any" value="${esc(amount)}" data-fx-amount aria-label="Сумма для пересчёта">
          <b class="fx__symbol" data-fx-symbol="from">${symbolOf(from)}</b>
        </span>
      </label>
      <div class="fx__selects">
        <label class="fx__select">
          <span class="field__label">Из</span>
          <select class="input input--select" data-fx-select="from">
            ${DEMO_CURRENCIES.map((c) => `<option value="${c.code}"${c.code === from ? ' selected' : ''}>${c.symbol} ${c.name}</option>`).join('')}
          </select>
        </label>
        <button type="button" class="swap-btn" data-action="swap-fx" aria-label="Поменять валюты местами">${icon('swap')}</button>
        <label class="fx__select">
          <span class="field__label">В</span>
          <select class="input input--select" data-fx-select="to">
            ${DEMO_CURRENCIES.map((c) => `<option value="${c.code}"${c.code === to ? ' selected' : ''}>${c.symbol} ${c.name}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="fx__quick" role="group" aria-label="Быстрая сумма">
        ${[100, 500, 1000, 5000].map((v) => `<button type="button" class="quick-chip${Number(amount) === v ? ' is-active' : ''}" data-action="fx-quick" data-amount="${v}">${num(v)}</button>`).join('')}
      </div>
      <div class="fx__result">
        <span class="fx__result-label">Получается</span>
        <strong data-fx-result>${esc(formatFx((Number(amount) || 0) * ((state.settings.rates[from] || 1) / (state.settings.rates[to] || 1)), to))}</strong>
        <small data-fx-rate></small>
      </div>
    </div>
  </section>`;
}

function expenseRowHTML(trip, expense) {
  const meta = catMeta(expense.category);
  const cur = trip.currency || 'RUB';
  const same = expense.currency === cur;
  return `<button type="button" class="exp-row" data-action="edit-expense" data-id="${esc(expense.id)}">
    <span class="exp-row__icon" style="--c:${meta.color};--cs:${meta.soft}">${icon(meta.icon)}</span>
    <span class="exp-row__body">
      <b>${esc(expense.title || meta.label)}</b>
      <small>${esc(meta.label)}${expense.comment ? ` · ${esc(expense.comment)}` : ''}${same ? '' : ` · ${nativeMoney(expense.amount, expense.currency)}`}</small>
    </span>
    <span class="exp-row__sum">
      <b>${money(Math.round(Number(expense.base) || 0), cur)}</b>
      ${same ? '' : `<small>${nativeMoney(expense.amount, expense.currency)}</small>`}
    </span>
  </button>`;
}

function historyCardHTML(trip, totals) {
  const cur = trip.currency || 'RUB';
  const filter = activeCategory();
  const all = trip.expenses || [];
  const filtered = (filter === 'all' ? all : all.filter((e) => e.category === filter))
    .slice()
    .sort((a, b) => `${b.date} ${b.createdAt || ''}`.localeCompare(`${a.date} ${a.createdAt || ''}`));
  const byDate = new Map();
  for (const e of filtered) {
    if (!byDate.has(e.date)) byDate.set(e.date, []);
    byDate.get(e.date).push(e);
  }
  const filterLabel = filter === 'all' ? '' : (catMeta(filter).label || filter);
  const groups = [...byDate.entries()].map(([date, list]) => {
    const bits = dateBits(date);
    const dayTotal = list.reduce((sum, e) => sum + (Number(e.base) || 0), 0);
    return `<div class="exp-group">
      <div class="exp-group__head"><span>${cap(bits.weekday)}, ${bits.day} ${bits.month}</span><span>${money(Math.round(dayTotal), cur)}</span></div>
      ${list.map((e) => expenseRowHTML(trip, e)).join('')}
    </div>`;
  }).join('');

  return `<section class="card history-card reveal" id="history" style="--i:3">
    <header class="card__head">
      <div class="card__title">
        <span class="tile-icon" style="--c:#DE4B8B;--cs:#FFE1EE">${icon('wallet')}</span>
        <div><h2>История трат</h2><p>${filter === 'all' ? `Всего ${all.length} ${plural(all.length, 'запись', 'записи', 'записей')}` : `Показано ${filtered.length} из ${all.length}`}</p></div>
      </div>
      <button type="button" class="btn btn--ink btn--sm" data-action="add-expense">${icon('plus')}<span>Расход</span></button>
    </header>
    ${filter !== 'all' ? `<div class="filter-note"><span>${icon('wallet')}Категория: <b>${esc(filterLabel)}</b></span><button type="button" class="chip-btn" data-action="clear-filter">${icon('close')} Убрать фильтр</button></div>` : ''}
    ${filtered.length
      ? `<div class="exp-groups">${groups}</div>`
      : emptyState({
          iconName: 'wallet',
          title: filter === 'all' ? 'Пока ни одной траты' : 'В этой категории пусто',
          text: filter === 'all' ? 'Добавь первый расход — бюджет и диаграммы пересчитаются сами.' : 'Выбери другую категорию или добавь новый расход.',
          action: `<button type="button" class="btn btn--ink" data-action="add-expense">${icon('plus')} Добавить расход</button>`,
        })}
  </section>`;
}

function viewMoney(trip) {
  const totals = tripTotals(trip, state.settings.rates);
  const dates = tripDates(trip);
  const status = tripStatus(trip);
  return `<div id="page" class="page">
    ${pageHead({
      eyebrow: 'Деньги', title: 'Бюджет поездки', sub: 'Сколько потрачено, куда уходит и что осталось',
      actions: `<button type="button" class="btn btn--ink btn--sm" data-action="add-expense">${icon('plus')}<span>Расход</span></button>`,
    })}
    ${moneyHeroHTML(trip, totals, status)}
    <div class="money-grid">
      <div class="money-grid__cats">${categoriesCardHTML(trip, totals, 'money')}</div>
      <div class="money-grid__right">
        ${rhythmCardHTML(trip, totals, dates)}
        ${fxCardHTML()}
      </div>
      <div class="money-grid__history">${historyCardHTML(trip, totals)}</div>
    </div>
  </div>`;
}

/* ───────── Сборы ───────── */

function checkHeroHTML(trip) {
  const stats = checklistStats(trip);
  const phrase = stats.pct === 100 ? 'Всё на месте' : stats.pct >= 70 ? 'Почти готово' : stats.pct >= 35 ? 'Хорошее начало' : 'Начинаем собирать';
  const left = stats.total - stats.done;
  return `<section class="pack-hero reveal" style="--i:0">
    <div class="pack-hero__blob pack-hero__blob--a" aria-hidden="true"></div>
    <div class="pack-hero__blob pack-hero__blob--b" aria-hidden="true"></div>
    <div class="pack-hero__copy">
      <p class="eyebrow">Чемоданы</p>
      <h2>${esc(phrase)}</h2>
      <p>${left === 0 ? 'Все пункты отмечены — можно выдыхать и наслаждаться поездкой.' : `Осталось ${left} ${plural(left, 'пункт', 'пункта', 'пунктов')} — отметь их, когда положишь вещи.`}</p>
    </div>
    <div class="donut donut--xl pack-hero__donut">
      <svg viewBox="0 0 156 156" aria-hidden="true">
        <circle class="donut__track" cx="78" cy="78" r="60" pathLength="100"/>
        <circle class="donut__ring" cx="78" cy="78" r="60" pathLength="100" data-ring="${stats.pct}" transform="rotate(-90 78 78)"/>
      </svg>
      <div class="donut__center"><strong>${stats.pct}%</strong><span>${stats.done} из ${stats.total}</span></div>
    </div>
  </section>`;
}

function checkRowHTML(item) {
  return `<div class="check-row${item.done ? ' is-done' : ''}">
    <button type="button" class="check-row__toggle" data-action="toggle-check" data-id="${esc(item.id)}" aria-pressed="${Boolean(item.done)}">
      <span class="checkbox">${icon('check')}</span>
      <span class="check-row__text">${esc(item.text)}</span>
    </button>
    <button type="button" class="icon-btn icon-btn--ghost icon-btn--sm" data-action="delete-check" data-id="${esc(item.id)}" aria-label="Удалить пункт: ${esc(item.text)}">${icon('trash')}</button>
  </div>`;
}

function viewChecklist(trip) {
  const stats = checklistStats(trip);
  const travelers = trip.travelers || [];
  const activeId = activeTraveler(trip);
  const active = travelers.find((p) => p.id === activeId) || travelers[0] || null;
  const items = active ? (trip.checklist || []).filter((i) => i.travelerId === active.id) : [];
  const ts = active ? travelerStats(trip, active.id) : { total: 0, done: 0, pct: 0 };

  return `<div id="page" class="page">
    ${pageHead({
      eyebrow: 'Сборы', title: 'Сборы', sub: 'Чек-лист вещей для каждого путешественника',
      actions: `<button type="button" class="btn btn--ink btn--sm" data-action="add-check">${icon('plus')}<span>Пункт</span></button>`,
    })}
    ${checkHeroHTML(trip)}

    ${travelers.length ? `
      <div class="traveler-tabs" role="tablist" aria-label="Путешественники">
        ${travelers.map((p) => {
          const s = travelerStats(trip, p.id);
          const isActive = active && p.id === active.id;
          return `<button type="button" class="traveler-tab${isActive ? ' is-active' : ''}" role="tab" aria-selected="${Boolean(isActive)}" data-action="pick-person" data-id="${esc(p.id)}">
            <i class="avatar">${esc((p.name || '?').trim().charAt(0).toUpperCase())}</i>
            <span class="traveler-tab__copy"><b>${esc(p.name)}</b><small>${s.done} из ${s.total} собрано</small></span>
            <span class="traveler-tab__count">${s.pct}%</span>
          </button>`;
        }).join('')}
      </div>

      <section class="card check-card reveal" style="--i:2">
        <header class="check-card__head">
          <div>
            <p class="eyebrow">Список · ${esc(active?.name || '')}</p>
            <h2>${ts.done} из ${ts.total} ${plural(ts.total, 'пункта', 'пунктов', 'пунктов')}</h2>
          </div>
          <div class="check-card__bar" aria-hidden="true"><i style="width:${ts.pct}%"></i></div>
        </header>
        ${items.length
          ? `<div class="check-list">${items.map(checkRowHTML).join('')}</div>`
          : emptyState({ iconName: 'suitcase', title: 'Список пуст', text: 'Добавь то, что нельзя забыть: документы, зарядки, любимую футболку.' })}
        <button type="button" class="add-dashed" data-action="add-check">${icon('plus')}<span>Добавить пункт</span></button>
      </section>
      ${stats.pct === 100 ? `<div class="done-note reveal">${icon('spark')} Все ${stats.total} ${plural(stats.total, 'пункт', 'пункта', 'пунктов')} собраны. Чемоданы закрываются с первого раза.</div>` : ''}
    ` : emptyState({ iconName: 'users', title: 'Нет путешественников', text: 'В этой поездке пока не указаны люди. Добавь их в основной версии или в новом демо.' })}
  </div>`;
}

/* ───────── Все поездки ───────── */

function tripTileHTML(trip) {
  const status = tripStatus(trip);
  const totals = tripTotals(trip, state.settings.rates);
  const dates = tripDates(trip);
  const b = budgetState(totals);
  const people = (trip.travelers || []).length;
  const theme = trip.id === DEMO_TRIP_ID ? 'forest' : 'clay';
  const label = status === 'future' ? `Через ${Math.max(0, Math.round((parseDate(trip.start) - parseDate(todayIso())) / 86400000))} ${plural(Math.max(0, Math.round((parseDate(trip.start) - parseDate(todayIso())) / 86400000)), 'день', 'дня', 'дней')}` : status === 'live' ? 'Идёт сейчас' : 'Воспоминание';
  return `<a class="trip-tile trip-tile--${theme} reveal" href="${tripUrl(trip)}">
    <div class="trip-tile__art" aria-hidden="true"><i class="trip-tile__sun"></i><i class="trip-tile__hill trip-tile__hill--one"></i><i class="trip-tile__hill trip-tile__hill--two"></i></div>
    <div class="trip-tile__top"><span class="status-pill status-pill--${status}"><i></i>${esc(label)}</span><span class="trip-tile__arrow">${icon('arrow-right')}</span></div>
    <div class="trip-tile__body">
      <p class="trip-tile__eyebrow">${esc(fmtRange(trip.start, trip.end))}</p>
      <h2>${esc(trip.title)}</h2>
      <p>${esc(trip.note || '')}</p>
      <div class="trip-tile__meta"><span>${icon('clock')}${dates.length} ${plural(dates.length, 'день', 'дня', 'дней')}</span><span>${icon('users')}${people} ${plural(people, 'путешественник', 'путешественника', 'путешественников')}</span></div>
    </div>
    <div class="trip-tile__foot">
      <div class="trip-tile__bar"><i style="width:${b.hasBudget ? Math.min(100, b.pct) : 0}%"></i></div>
      <span>${b.hasBudget ? `${Math.round(b.pct)}% бюджета` : money(Math.round(totals.spent), trip.currency)}</span>
    </div>
  </a>`;
}

function viewTrips() {
  const trips = [...state.trips].sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  return `<div id="page" class="trips-page">
    <header class="trips-top">
      ${brandHTML()}
      <span class="demo-chip">demo 2.1</span>
      <div class="trips-actions">
        <a class="btn btn--soft btn--sm" href="#/account">${icon('users')} ${currentUser() ? 'Личный кабинет' : 'Войти'}</a>
        <a class="btn btn--ink btn--sm" href="${tripUrl(findTrip(DEMO_TRIP_ID) || trips[0], 'overview')}">${icon('arrow-left')} К поездке</a>
      </div>
    </header>
    <section class="trips-intro reveal">
      <p class="eyebrow">Мои поездки</p>
      <h1>Куда дальше?</h1>
      <p>Демо-истории и поездки из личного кабинета. Войди тем же аккаунтом, что в основном «Маршруте», — облачные поездки появятся здесь.</p>
    </section>
    <div class="trips-grid">
      ${trips.map((trip) => tripTileHTML(trip)).join('')}
    </div>
    <p class="trips-note">${icon('info')} Это отдельная демо-версия «Маршрута». Рабочее приложение и его данные не затронуты.</p>
  </div>`;
}

function viewTripShell(trip, tab) {
  const totals = tripTotals(trip, state.settings.rates);
  const dates = tripDates(trip);
  const page = tab === 'plan' ? viewPlan(trip) : tab === 'money' ? viewMoney(trip) : tab === 'checklist' ? viewChecklist(trip) : viewOverview(trip);
  return `<div class="shell">
    ${railHTML(trip, tab, totals, dates)}
    <div class="main-wrap">
      <header class="mobile-top">
        ${brandHTML(tripUrl(trip))}
        <span class="demo-chip">demo</span>
        <button type="button" class="icon-btn icon-btn--soft" data-action="open-menu" aria-label="Демо-меню">${icon('more')}</button>
      </header>
      <main class="main" id="main">${page}</main>
      ${tabbarHTML(trip, tab)}
    </div>
  </div>`;
}

/* ───────── Анимации ───────── */

function countOptionsFromEl(el) {
  return {
    format: el.dataset.format || 'number',
    currency: el.dataset.currency || 'RUB',
    round: el.dataset.round === '1',
  };
}

function animateCount(el) {
  const target = Number(el.dataset.count) || 0;
  const options = countOptionsFromEl(el);
  const duration = 1150;
  const startValue = 0;
  const start = performance.now();
  const tick = (now) => {
    const p = clamp((now - start) / duration, 0, 1);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = formatCount(startValue + (target - startValue) * eased, options);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function runAnimations({ animateNumbers = true } = {}) {
  const reduced = reduceMotion.matches;
  const counts = [...document.querySelectorAll('[data-count]')];
  if (animateNumbers && !reduced && counts.length) {
    // Сначала показываем нули в том же кадре, затем считаем вверх.
    counts.forEach((el) => { el.textContent = formatCount(0, countOptionsFromEl(el)); });
    requestAnimationFrame(() => counts.forEach(animateCount));
  }

  const rings = [...document.querySelectorAll('[data-ring]')];
  if (rings.length) {
    const apply = () => rings.forEach((el) => {
      el.style.strokeDashoffset = String(100 - clamp(Number(el.dataset.ring) || 0, 0, 100));
    });
    if (reduced) apply();
    else setTimeout(apply, 95);
  }

  const segments = [...document.querySelectorAll('[data-seg]')];
  if (segments.length) {
    const apply = () => segments.forEach((el, index) => {
      const len = clamp(Number(el.dataset.seg) || 0, 0, 100);
      el.style.transitionDelay = `${index * 55}ms`;
      el.style.strokeDasharray = `${len} ${Math.max(0, 100 - len)}`;
    });
    if (reduced) apply();
    else setTimeout(apply, 130);
  }

  const selector = document.querySelector('[data-fx-result]');
  if (selector) updateFx();
}

function fireConfetti() {
  const root = document.getElementById('confetti-root');
  if (!root || reduceMotion.matches) return;
  const colors = ['#FF6B4A', '#F5C451', '#0E9F94', '#6C63FF', '#DE4B8B', '#FFD27A', '#1B2420'];
  const pieces = [];
  for (let i = 0; i < 64; i += 1) {
    const left = 6 + Math.random() * 88;
    const w = 6 + Math.random() * 7;
    const h = Math.random() > 0.45 ? w * 0.55 : w * 1.7;
    const style = [
      `--x:${left}vw`, `--w:${w.toFixed(1)}px`, `--h:${h.toFixed(1)}px`,
      `--c:${colors[i % colors.length]}`,
      `--dx:${(Math.random() * 220 - 110).toFixed(0)}px`,
      `--rot:${(360 + Math.random() * 900).toFixed(0)}deg`,
      `--delay:${(Math.random() * 0.35).toFixed(2)}s`,
      `--dur:${(1.8 + Math.random() * 1.1).toFixed(2)}s`,
      `--radius:${Math.random() > 0.7 ? '50%' : '2px'}`,
    ].join(';');
    pieces.push(`<i class="confetti-piece" style="${style}"></i>`);
  }
  root.innerHTML = pieces.join('');
  setTimeout(() => { if (root) root.innerHTML = ''; }, 3600);
}

/* ───────── Тосты ───────── */

let toastTimer = null;

function toast(message, { actionLabel = '', onAction = null, duration = 2800, tone = 'default' } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  if (toastTimer) clearTimeout(toastTimer);
  root.innerHTML = `<div class="toast${tone === 'error' ? ' toast--error' : ''}">
    <span class="toast__dot"></span>
    <span class="toast__text">${esc(message)}</span>
    ${actionLabel ? `<button type="button" class="toast__action">${esc(actionLabel)}</button>` : ''}
  </div>`;
  const el = root.firstElementChild;
  requestAnimationFrame(() => el?.classList.add('is-visible'));
  const dismiss = () => {
    const current = root.firstElementChild;
    if (!current) return;
    current.classList.remove('is-visible');
    setTimeout(() => { if (root.firstElementChild === current) root.innerHTML = ''; }, 240);
  };
  root.querySelector('.toast__action')?.addEventListener('click', () => {
    if (toastTimer) clearTimeout(toastTimer);
    dismiss();
    onAction?.();
  }, { once: true });
  toastTimer = setTimeout(dismiss, duration);
}

/* ───────── Шторки ───────── */

let activeSheet = null;

function sheetFocusable(sheet) {
  return [...sheet.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null);
}

function closeSheet(immediate = false) {
  if (!activeSheet) return;
  const overlay = activeSheet;
  activeSheet = null;
  if (immediate) {
    overlay.remove();
    if (!document.querySelector('.sheet-overlay')) document.body.classList.remove('has-sheet');
    return;
  }
  overlay.classList.remove('is-open');
  overlay.classList.add('is-closing');
  setTimeout(() => {
    overlay.remove();
    if (!document.querySelector('.sheet-overlay')) document.body.classList.remove('has-sheet');
  }, 260);
}

function setFormError(root, message) {
  const form = root.querySelector('.sheet__form') || root;
  let node = form.querySelector('.form-error');
  if (!node) {
    node = document.createElement('p');
    node.className = 'form-error';
    form.querySelector('.sheet__actions')?.before(node);
  }
  node.textContent = message;
}

function openSheet(options) {
  const {
    title = '', eyebrow = '', sub = '', body = '', panel = false, footer = '',
    onSubmit = null, submitText = 'Сохранить', cancelText = 'Отмена',
    dangerText = '', onDelete = null, wide = false,
  } = options;

  closeSheet(true);
  const overlay = document.createElement('div');
  overlay.className = 'sheet-overlay';
  const formFooter = `<div class="sheet__actions">
    ${dangerText ? `<button type="button" class="btn btn--danger-soft" data-sheet-delete>${esc(dangerText)}</button>` : ''}
    <button type="button" class="btn btn--ghost" data-sheet-cancel>${esc(cancelText)}</button>
    <button type="submit" class="btn btn--ink btn--submit">${esc(submitText)}</button>
  </div>`;
  const content = panel
    ? `<div class="sheet__panel">${body}</div>${footer ? `<div class="sheet__footer">${footer}</div>` : ''}`
    : `<form class="sheet__form">${body}${formFooter}</form>`;

  overlay.innerHTML = `<div class="sheet${wide ? ' sheet--wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="sheet-title" tabindex="-1">
    <div class="sheet__grip" aria-hidden="true"></div>
    <header class="sheet__head">
      <div class="sheet__heading">
        ${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ''}
        <h2 id="sheet-title">${esc(title)}</h2>
        ${sub ? `<p class="sheet__sub">${esc(sub)}</p>` : ''}
      </div>
      <button type="button" class="icon-btn icon-btn--soft sheet__close" data-sheet-close aria-label="Закрыть">${icon('close')}</button>
    </header>
    ${content}
  </div>`;
  document.body.appendChild(overlay);
  document.body.classList.add('has-sheet');
  activeSheet = overlay;

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeSheet();
  });
  overlay.querySelector('[data-sheet-close]')?.addEventListener('click', () => closeSheet());
  overlay.querySelector('[data-sheet-cancel]')?.addEventListener('click', () => closeSheet());

  const form = overlay.querySelector('form');
  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!form.checkValidity()) {
        form.reportValidity();
        return;
      }
      const submit = form.querySelector('[type="submit"]');
      if (submit) submit.disabled = true;
      try {
        const result = await onSubmit?.(Object.fromEntries(new FormData(form).entries()), form, overlay);
        if (result !== false) closeSheet();
      } catch (err) {
        setFormError(overlay, err?.message || 'Не получилось сохранить. Попробуй ещё раз.');
      } finally {
        if (submit) submit.disabled = false;
      }
    });
  }
  if (dangerText) {
    overlay.querySelector('[data-sheet-delete]')?.addEventListener('click', () => onDelete?.());
  }

  requestAnimationFrame(() => {
    overlay.classList.add('is-open');
    const focusTarget = overlay.querySelector('input:not([type="radio"]):not([type="hidden"]), select, textarea')
      || overlay.querySelector('[data-sheet-close]');
    setTimeout(() => { try { focusTarget?.focus({ preventScroll: true }); } catch { /* noop */ } }, 90);
  });
}

function onSheetKeydown(event) {
  if (!activeSheet) return;
  if (event.key === 'Escape') {
    closeSheet();
    return;
  }
  if (event.key !== 'Tab') return;
  const sheet = activeSheet.querySelector('.sheet');
  if (!sheet) return;
  const list = sheetFocusable(sheet);
  if (!list.length) {
    event.preventDefault();
    sheet.focus();
    return;
  }
  const first = list[0];
  const last = list[list.length - 1];
  const inside = sheet.contains(document.activeElement);
  if (event.shiftKey && (!inside || document.activeElement === first)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
    event.preventDefault();
    first.focus();
  }
}

/* ───────── Формы ───────── */

function currencyOptions(selectedCode) {
  const list = [...DEMO_CURRENCIES];
  if (selectedCode && !list.some((c) => c.code === selectedCode)) {
    list.push({ code: selectedCode, symbol: selectedCode, name: selectedCode });
  }
  return list.map((c) => `<option value="${esc(c.code)}"${c.code === selectedCode ? ' selected' : ''}>${esc(c.symbol)} ${esc(c.name)}</option>`).join('');
}

function categoryChips(selectedCat) {
  return `<div class="cat-chips" role="radiogroup" aria-label="Категория расхода">
    ${CORE_CATS.map((id) => {
      const meta = catMeta(id);
      return `<label class="cat-chip" style="--c:${meta.color};--cs:${meta.soft}">
        <input type="radio" name="category" value="${id}"${id === selectedCat ? ' checked' : ''}>
        <span class="cat-chip__inner">${icon(meta.icon)}<span>${esc(meta.label)}</span></span>
      </label>`;
    }).join('')}
  </div>`;
}

function openExpenseForm(trip, expenseId = null, preset = {}) {
  const existing = expenseId ? (trip.expenses || []).find((e) => e.id === expenseId) : null;
  const dates = tripDates(trip);
  const defaultCategory = existing
    ? (CORE_CATS.includes(existing.category) ? existing.category : 'other')
    : (preset.category && CORE_CATS.includes(preset.category)
        ? preset.category
        : (activeCategory() !== 'all' ? activeCategory() : 'food'));
  let defaultCurrency = existing?.currency || preset.currency;
  if (!defaultCurrency) {
    defaultCurrency = ['flight', 'stay'].includes(defaultCategory) || trip.id !== DEMO_TRIP_ID
      ? trip.currency
      : 'TRY';
  }
  const defaultDate = existing?.date
    || (preset.date && dates.includes(preset.date) ? preset.date : activeDate(trip));

  const body = `<div class="form-grid">
    <label class="field field--full">
      <span class="field__label">На что</span>
      <input class="input" name="title" type="text" required maxlength="90" placeholder="Например, ужин на набережной" value="${esc(existing?.title || '')}" autocomplete="off">
    </label>
    <label class="field">
      <span class="field__label">Сумма</span>
      <span class="input-group">
        <input class="input" name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" required placeholder="0" value="${esc(existing?.amount ?? '')}">
        <select class="input input--select" name="currency" aria-label="Валюта">${currencyOptions(defaultCurrency)}</select>
      </span>
    </label>
    <label class="field">
      <span class="field__label">Дата</span>
      <input class="input" name="date" type="date" required min="${esc(trip.start)}" max="${esc(trip.end)}" value="${esc(defaultDate)}">
    </label>
    <div class="field field--full">
      <span class="field__label">Категория</span>
      ${categoryChips(defaultCategory)}
    </div>
    <label class="field field--full">
      <span class="field__label">Комментарий <small>необязательно</small></span>
      <input class="input" name="comment" type="text" maxlength="110" placeholder="Пара слов для памяти" value="${esc(existing?.comment || '')}">
    </label>
  </div>`;

  openSheet({
    eyebrow: existing ? 'Расход' : 'Новый расход',
    title: existing ? 'Изменить расход' : 'Добавить расход',
    sub: existing ? 'Поправь сумму, дату или категорию.' : 'Бюджет и диаграммы пересчитаются сразу.',
    body,
    submitText: existing ? 'Сохранить' : 'Добавить',
    dangerText: existing ? 'Удалить' : '',
    onSubmit: (data) => {
      const title = String(data.title || '').trim();
      const amount = Number(String(data.amount || '').replace(',', '.'));
      const date = String(data.date || '');
      if (!title) throw new Error('Впиши, на что потратили.');
      if (!(amount > 0)) throw new Error('Сумма должна быть больше нуля.');
      if (!dates.includes(date)) throw new Error('Дата должна попадать в дни поездки.');
      const currency = CUR_BY_CODE[data.currency] ? data.currency : (trip.currency || 'RUB');
      const category = CORE_CATS.includes(data.category) ? data.category : 'other';
      const comment = String(data.comment || '').trim();
      const now = new Date().toISOString();
      const base = round2(toBase(amount, currency, trip.currency || 'RUB', state.settings.rates));

      if (existing) {
        Object.assign(existing, { title, amount, currency, category, comment, date, base, updatedAt: now });
        selected.date = date;
        if (selected.category !== 'all' && selected.category !== category) selected.category = 'all';
      } else {
        trip.expenses.push({
          id: uid('exp'), title, amount, currency, category, comment, date, base,
          createdAt: now, updatedAt: now,
        });
        selected.date = date;
      }
      touchTrip(trip);
      refresh();
      toast(existing ? 'Расход обновлён' : 'Расход добавлен');
      return true;
    },
    onDelete: existing ? () => removeExpense(trip, existing.id) : null,
  });
}

function removeExpense(trip, expenseId) {
  const index = (trip.expenses || []).findIndex((e) => e.id === expenseId);
  if (index < 0) { closeSheet(); return; }
  const [removed] = trip.expenses.splice(index, 1);
  if (selected.category !== 'all' && !trip.expenses.some((e) => e.category === selected.category)) {
    selected.category = 'all';
  }
  trip.tombstones = trip.tombstones || { activities: {}, expenses: {}, checklist: {}, places: {} };
  trip.tombstones.expenses[expenseId] = new Date().toISOString();
  touchTrip(trip);
  closeSheet();
  refresh();
  toast('Расход удалён', {
    actionLabel: 'Вернуть',
    duration: 5200,
    onAction: () => {
      if (!trip.expenses.some((e) => e.id === removed.id)) {
        removed.updatedAt = new Date().toISOString();
        delete trip.tombstones.expenses[removed.id];
        trip.expenses.splice(Math.min(index, trip.expenses.length), 0, removed);
        touchTrip(trip);
        refresh();
        toast('Расход возвращён');
      }
    },
  });
}

function openActivityForm(trip, activityId = null, date = null) {
  const existing = activityId ? (trip.activities || []).find((a) => a.id === activityId) : null;
  const dates = tripDates(trip);
  const chosenDate = existing?.date || (date && dates.includes(date) ? date : activeDate(trip));
  const category = existing && CAT_META[existing.category] ? existing.category : 'excursion';
  const defaultCurrency = existing?.currency || trip.currency || 'RUB';
  const defaultCost = Number(existing?.cost) > 0 ? existing.cost : '';

  const body = `<div class="form-grid">
    <label class="field field--full">
      <span class="field__label">Что делаем</span>
      <input class="input" name="title" type="text" required maxlength="90" placeholder="Музей, ужин, прогулка, переезд" value="${esc(existing?.title || '')}" autocomplete="off">
    </label>
    <label class="field">
      <span class="field__label">Дата</span>
      <input class="input" name="date" type="date" required min="${esc(trip.start)}" max="${esc(trip.end)}" value="${esc(chosenDate)}">
    </label>
    <label class="field">
      <span class="field__label">Время <small>необязательно</small></span>
      <input class="input" name="time" type="time" value="${esc(existing?.time || '')}">
    </label>
    <label class="field field--full">
      <span class="field__label">Место <small>необязательно</small></span>
      <input class="input" name="place" type="text" maxlength="110" placeholder="Адрес, район или название места" value="${esc(existing?.place || '')}">
    </label>
    <div class="field field--full">
      <span class="field__label">Категория</span>
      ${categoryChips(category)}
    </div>
    <label class="field">
      <span class="field__label">По плану <small>необязательно</small></span>
      <input class="input" name="cost" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0" value="${esc(defaultCost)}">
    </label>
    <label class="field">
      <span class="field__label">Валюта</span>
      <select class="input input--select" name="currency">${currencyOptions(defaultCurrency)}</select>
    </label>
    <label class="field field--full">
      <span class="field__label">Заметка <small>необязательно</small></span>
      <textarea class="input textarea" name="note" rows="2" maxlength="220" placeholder="Билеты, что взять с собой, во сколько выходить">${esc(existing?.note || '')}</textarea>
    </label>
  </div>`;

  openSheet({
    eyebrow: existing ? 'Событие' : 'Новый пункт плана',
    title: existing ? 'Изменить событие' : 'Добавить событие',
    sub: 'Событие появится в таймлайне выбранного дня.',
    body,
    submitText: existing ? 'Сохранить' : 'Добавить',
    dangerText: existing ? 'Удалить' : '',
    onSubmit: (data) => {
      const title = String(data.title || '').trim();
      const date = String(data.date || '');
      if (!title) throw new Error('Впиши, что за событие.');
      if (!dates.includes(date)) throw new Error('Дата должна попадать в дни поездки.');
      const category = CAT_META[data.category] ? data.category : 'other';
      const cost = Math.max(0, Number(String(data.cost || '0').replace(',', '.')) || 0);
      const currency = CUR_BY_CODE[data.currency] ? data.currency : (trip.currency || 'RUB');
      const now = new Date().toISOString();
      const patch = {
        title,
        date,
        time: String(data.time || ''),
        place: String(data.place || '').trim(),
        category,
        cost,
        currency: cost > 0 ? currency : (trip.currency || 'RUB'),
        note: String(data.note || '').trim(),
        updatedAt: now,
      };

      if (existing) {
        Object.assign(existing, patch);
      } else {
        trip.activities.push({
          id: uid('act'), ...patch, done: false, attachments: [], createdAt: now,
        });
      }
      selected.date = date;
      touchTrip(trip);
      refresh();
      toast(existing ? 'Событие обновлено' : 'Событие добавлено');
      return true;
    },
    onDelete: existing ? () => removeActivity(trip, existing.id) : null,
  });
}

function removeActivity(trip, activityId) {
  const index = (trip.activities || []).findIndex((a) => a.id === activityId);
  if (index < 0) { closeSheet(); return; }
  const [removed] = trip.activities.splice(index, 1);
  trip.tombstones = trip.tombstones || { activities: {}, expenses: {}, checklist: {}, places: {} };
  trip.tombstones.activities[activityId] = new Date().toISOString();
  touchTrip(trip);
  closeSheet();
  refresh();
  toast('Событие удалено', {
    actionLabel: 'Вернуть',
    duration: 5200,
    onAction: () => {
      if (!trip.activities.some((a) => a.id === removed.id)) {
        removed.updatedAt = new Date().toISOString();
        delete trip.tombstones.activities[removed.id];
        trip.activities.splice(Math.min(index, trip.activities.length), 0, removed);
        selected.date = removed.date;
        touchTrip(trip);
        refresh();
        toast('Событие возвращено');
      }
    },
  });
}

function openCheckForm(trip) {
  const travelers = trip.travelers || [];
  if (!travelers.length) {
    toast('В поездке нет путешественников — добавь их в основной версии.', { tone: 'error' });
    return;
  }
  const travelerId = activeTraveler(trip) || travelers[0].id;
  const body = `<div class="form-grid">
    <label class="field field--full">
      <span class="field__label">Что положить</span>
      <input class="input" name="text" type="text" required maxlength="90" placeholder="Например, переходник для розетки" autocomplete="off">
    </label>
    <label class="field field--full">
      <span class="field__label">Кому</span>
      <select class="input input--select" name="travelerId">
        ${travelers.map((p) => `<option value="${esc(p.id)}"${p.id === travelerId ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select>
    </label>
  </div>`;
  openSheet({
    eyebrow: 'Сборы', title: 'Добавить пункт', sub: 'Он появится в списке выбранного путешественника.',
    body, submitText: 'Добавить',
    onSubmit: (data) => {
      const text = String(data.text || '').trim();
      if (!text) throw new Error('Напиши, что нужно не забыть.');
      const owner = travelers.some((p) => p.id === data.travelerId) ? data.travelerId : travelerId;
      trip.checklist.push({ id: uid('chk'), travelerId: owner, text, done: false, updatedAt: new Date().toISOString() });
      selected.travelerId = owner;
      touchTrip(trip);
      refresh();
      toast('Пункт добавлен');
      return true;
    },
  });
}

function removeCheck(trip, checkId) {
  const index = (trip.checklist || []).findIndex((i) => i.id === checkId);
  if (index < 0) return;
  const [removed] = trip.checklist.splice(index, 1);
  trip.tombstones = trip.tombstones || { activities: {}, expenses: {}, checklist: {}, places: {} };
  trip.tombstones.checklist[checkId] = new Date().toISOString();
  touchTrip(trip);
  refresh();
  toast('Пункт удалён', {
    actionLabel: 'Вернуть',
    duration: 5200,
    onAction: () => {
      if (!trip.checklist.some((i) => i.id === removed.id)) {
        removed.updatedAt = new Date().toISOString();
        delete trip.tombstones.checklist[removed.id];
        trip.checklist.splice(Math.min(index, trip.checklist.length), 0, removed);
        selected.travelerId = removed.travelerId || selected.travelerId;
        touchTrip(trip);
        refresh();
        toast('Пункт возвращён');
      }
    },
  });
}

/* ───────── Меню и служебные действия ───────── */

let deferredInstallPrompt = null;

function openMenu() {
  const user = currentUser();
  const body = `<div class="menu-list">
    <a class="menu-item" href="#/account" data-action="close-sheet">
      <span class="menu-item__icon">${icon('users')}</span>
      <span class="menu-item__copy"><b>${user ? 'Личный кабинет' : 'Войти в личный кабинет'}</b><small>${user ? esc(user.email || 'Аккаунт') : 'Поездки из облака и синхронизация'}</small></span>
      ${icon('arrow-right')}
    </a>
    <a class="menu-item" href="#/trips" data-action="close-sheet">
      <span class="menu-item__icon">${icon('route')}</span>
      <span class="menu-item__copy"><b>Все поездки</b><small>Стамбул и Тбилиси в демо-версии</small></span>
      ${icon('arrow-right')}
    </a>
    <button type="button" class="menu-item" data-action="install-app">
      <span class="menu-item__icon">${icon('install')}</span>
      <span class="menu-item__copy"><b>Установить приложение</b><small>На iPhone и Mac — как обычное приложение</small></span>
      ${icon('arrow-right')}
    </button>
    <button type="button" class="menu-item" data-action="export-demo">
      <span class="menu-item__icon">${icon('docs')}</span>
      <span class="menu-item__copy"><b>Экспорт демо-данных</b><small>JSON-файл со всеми поездками</small></span>
      ${icon('arrow-right')}
    </button>
    <button type="button" class="menu-item menu-item--danger" data-action="ask-reset">
      <span class="menu-item__icon">${icon('refresh')}</span>
      <span class="menu-item__copy"><b>Начать демо заново</b><small>Вернуть исходные поездки, траты и списки</small></span>
      ${icon('arrow-right')}
    </button>
  </div>
  <p class="menu-note">${icon('info')} Демо-истории не уходят в облако. Основная версия «Маршрута» и её данные не затронуты.</p>`;
  openSheet({
    panel: true, eyebrow: 'Маршрут 2.1', title: 'Демо-версия',
    sub: 'Новая витрина, твои поездки и облако.',
    body,
    footer: `<button type="button" class="btn btn--ink btn--block" data-action="close-sheet">Продолжить</button>`,
  });
}

function openInstallHelp() {
  const body = `<div class="help-list">
    <div class="help-item"><b>iPhone</b><p>Открой адрес в Safari → «Поделиться» → «На экран Домой». После публикации на HTTPS приложение запустится с иконки без адресной строки.</p></div>
    <div class="help-item"><b>Mac</b><p>В Chrome — иконка установки в адресной строке или меню «Установить приложение». В Safari — «Файл» → «Добавить в Dock».</p></div>
    <div class="help-item"><b>Android</b><p>Chrome → меню ⋮ → «Установить приложение».</p></div>
  </div>`;
  openSheet({
    panel: true, eyebrow: 'PWA', title: 'Установить приложение', sub: 'Приложение уже умеет работать офлайн.',
    body,
    footer: `<button type="button" class="btn btn--ink btn--block" data-action="close-sheet">Понятно</button>`,
  });
}

async function installApp() {
  if (deferredInstallPrompt) {
    const prompt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    closeSheet();
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      toast(choice?.outcome === 'accepted' ? 'Устанавливаем приложение' : 'Установку можно запустить позже');
    } catch {
      toast('Браузер не дал запустить установку', { tone: 'error' });
    }
  } else {
    openInstallHelp();
  }
}

function exportDemo() {
  const payload = {
    app: 'marshrut-demo',
    version: '2.0',
    exportedAt: new Date().toISOString(),
    state,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'marshrut-demo-data.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function openResetSheet() {
  openSheet({
    eyebrow: 'Демо-режим', title: 'Начать заново?',
    sub: 'Сбросим поездки, расходы, события и списки к исходному примеру.',
    body: `<div class="reset-note">${icon('refresh')}<p>Все изменения, которые ты успел внести в демо, исчезнут. Поездки из личного кабинета останутся на месте.</p></div>`,
    submitText: 'Сбросить и начать',
    onSubmit: () => {
      const keptTrips = state.trips.filter((trip) => !isDemoTripId(trip.id));
      const keptDirty = [...state.dirty];
      const keptDeleted = [...state.deletedIds];
      const keptLastSync = state.lastSync;
      const fresh = resetDemoState();
      if (keptTrips.length || currentUser()) {
        fresh.trips = [...fresh.trips, ...keptTrips];
        fresh.dirty = keptDirty;
        fresh.deletedIds = keptDeleted;
        fresh.lastSync = keptLastSync;
      }
      state = fresh;
      saveState(state);
      selected.date = null;
      selected.category = 'all';
      selected.travelerId = null;
      selected.fx = { amount: 1000, from: 'TRY', to: 'RUB' };
      const target = `#/trip/${DEMO_TRIP_ID}/overview`;
      go(target);
      toast('Демо-данные пересозданы');
      if (syncReady()) syncRatesOnline();
      return true;
    },
  });
}

function updateFx() {
  const resultEl = document.querySelector('[data-fx-result]');
  if (!resultEl) return;
  const input = document.querySelector('[data-fx-amount]');
  const fromEl = document.querySelector('[data-fx-select="from"]');
  const toEl = document.querySelector('[data-fx-select="to"]');
  if (!input || !fromEl || !toEl) return;
  const from = fromEl.value;
  const to = toEl.value;
  const amount = Math.max(0, Number(String(input.value || '0').replace(',', '.')) || 0);
  selected.fx = { amount: input.value, from, to };
  const rates = state.settings.rates || {};
  const rate = (rates[from] || 1) / (rates[to] || 1);
  resultEl.textContent = formatFx(amount * rate, to);
  const rateEl = document.querySelector('[data-fx-rate]');
  if (rateEl) {
    const rateText = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 }).format(rate);
    const rateNote = state.settings.rateMode === 'demo' ? ' · демо-курс' : ' · курс из сети';
    rateEl.textContent = `1 ${from} = ${rateText} ${symbolOf(to)}${rateNote}`;
  }
  document.querySelectorAll('[data-fx-symbol="from"]').forEach((el) => { el.textContent = symbolOf(from); });
  document.querySelectorAll('[data-fx-symbol="to"]').forEach((el) => { el.textContent = symbolOf(to); });
  document.querySelectorAll('.quick-chip').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.amount) === amount);
  });
}

function toggleCheck(trip, checkId) {
  const item = (trip.checklist || []).find((i) => i.id === checkId);
  if (!item) return;
  const all = trip.checklist || [];
  const wasAll = all.length > 0 && all.every((i) => i.done);
  item.done = !item.done;
  item.updatedAt = new Date().toISOString();
  selected.travelerId = item.travelerId || selected.travelerId;
  touchTrip(trip);
  refresh();
  const nowAll = all.length > 0 && all.every((i) => i.done);
  if (!wasAll && nowAll) {
    fireConfetti();
    toast('Всё собрано — можно выдыхать');
  }
}

function toggleActivity(trip, activityId) {
  const item = (trip.activities || []).find((a) => a.id === activityId);
  if (!item) return;
  item.done = !item.done;
  item.updatedAt = new Date().toISOString();
  selected.date = item.date;
  touchTrip(trip);
  refresh();
  toast(item.done ? 'Отмечено готовым' : 'Снова в плане');
}

/* ───────── Действия по клику ───────── */

document.addEventListener('click', (event) => {
  const el = event.target.closest?.('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  const trip = currentTrip();

  switch (action) {
    case 'open-menu':
      openMenu();
      break;
    case 'close-sheet':
      closeSheet();
      break;
    case 'pick-day':
      selected.date = el.dataset.date;
      refresh();
      break;
    case 'open-day': {
      event.preventDefault();
      if (!trip) break;
      selected.date = el.dataset.date;
      go(tripUrl(trip, 'plan'));
      break;
    }
    case 'open-category': {
      event.preventDefault();
      if (!trip) break;
      selected.category = el.dataset.cat || 'all';
      go(tripUrl(trip, 'money'));
      break;
    }
    case 'filter-cat': {
      const cat = el.dataset.cat || 'all';
      selected.category = selected.category === cat ? 'all' : cat;
      refresh();
      break;
    }
    case 'clear-filter':
      selected.category = 'all';
      refresh();
      break;
    case 'add-expense':
      if (trip) openExpenseForm(trip);
      break;
    case 'edit-expense': {
      if (!trip) break;
      const id = el.dataset.id;
      if ((trip.expenses || []).some((e) => e.id === id)) openExpenseForm(trip, id);
      break;
    }
    case 'add-activity':
      if (trip) openActivityForm(trip, null, activeDate(trip));
      break;
    case 'edit-activity': {
      if (!trip) break;
      const id = el.dataset.id;
      if ((trip.activities || []).some((a) => a.id === id)) openActivityForm(trip, id);
      break;
    }
    case 'toggle-activity':
      if (trip) toggleActivity(trip, el.dataset.id);
      break;
    case 'add-check':
      if (trip) openCheckForm(trip);
      break;
    case 'toggle-check':
      if (trip) toggleCheck(trip, el.dataset.id);
      break;
    case 'delete-check':
      if (trip) removeCheck(trip, el.dataset.id);
      break;
    case 'pick-person':
      selected.travelerId = el.dataset.id;
      refresh();
      break;
    case 'swap-fx': {
      const fromEl = document.querySelector('[data-fx-select="from"]');
      const toEl = document.querySelector('[data-fx-select="to"]');
      if (!fromEl || !toEl) break;
      const from = fromEl.value;
      fromEl.value = toEl.value;
      toEl.value = from;
      updateFx();
      break;
    }
    case 'fx-quick': {
      const input = document.querySelector('[data-fx-amount]');
      if (!input) break;
      input.value = el.dataset.amount || '0';
      updateFx();
      break;
    }
    case 'ask-reset':
      openResetSheet();
      break;
    case 'export-demo':
      closeSheet();
      exportDemo();
      toast('Экспорт демо-данных готов');
      break;
    case 'install-app':
      installApp();
      break;
    case 'account-sync':
      syncNow({ silent: false });
      break;
    case 'account-signout':
      signOutFromAccount();
      break;
    case 'account-signup': {
      const form = el.closest('form');
      if (form) signUpFromAccount(form, el);
      break;
    }
    default:
      break;
  }
});

document.addEventListener('input', (event) => {
  if (event.target.matches?.('[data-fx-amount]')) updateFx();
});

document.addEventListener('change', (event) => {
  if (event.target.matches?.('[data-fx-select]')) updateFx();
});

document.addEventListener('submit', (event) => {
  const form = event.target.closest?.('[data-account-form]');
  if (!form) return;
  event.preventDefault();
  submitAccountForm(form);
});

document.addEventListener('keydown', onSheetKeydown);

// Мягкое свечение, которое следует за курсором на карточках.
document.addEventListener('pointermove', (event) => {
  const card = event.target.closest?.('.card--spot');
  if (!card) return;
  const rect = card.getBoundingClientRect();
  card.style.setProperty('--mx', `${event.clientX - rect.left}px`);
  card.style.setProperty('--my', `${event.clientY - rect.top}px`);
}, { passive: true });

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
});

window.addEventListener('appinstalled', () => {
  toast('Приложение установлено');
});

/* Подпапка /demo/ лежит внутри области основного service worker (/marshrut/).
   Первый заход в демо он обрабатывает сам и может записать наш index.html
   в свой офлайн-кэш как главную страницу. Возвращаем туда настоящий index
   основного приложения, чтобы его офлайн-режим не пострадал. */
async function repairHostIndexCache() {
  try {
    const controller = navigator.serviceWorker?.controller;
    if (!controller) return;
    const demoRoot = new URL('../', import.meta.url).pathname;
    const controllerUrl = new URL(controller.scriptURL);
    if (controllerUrl.pathname.startsWith(demoRoot)) return;

    const hostIndexUrl = new URL('index.html', controllerUrl).href;
    const damaged = [];
    for (const key of await caches.keys()) {
      const cache = await caches.open(key);
      const hit = await cache.match(hostIndexUrl);
      if (!hit) continue;
      const body = await hit.text();
      if (body.includes('assets/app.js') || body.includes('Маршрут · демо')) damaged.push(cache);
    }
    if (!damaged.length) return;

    // ?repair — чтобы основной SW не отдал из кэша тот же испорченный index.
    const res = await fetch(`${hostIndexUrl}?repair=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const html = await res.text();
    if (!html.includes('assets/main.js')) return;
    for (const cache of damaged) {
      await cache.put(
        new Request(hostIndexUrl),
        new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      );
    }
  } catch { /* для демо не критично */ }
}

repairHostIndexCache();

/* ───────── Личный кабинет и синхронизация ───────── */

function syncOwner() {
  try { return localStorage.getItem(SYNC_OWNER_KEY) || ''; } catch { return ''; }
}

// Если в браузере вошёл другой аккаунт, чужие облачные поездки и метаданные синка убираем.
function adoptAccount(user) {
  const owner = syncOwner();
  try { localStorage.setItem(SYNC_OWNER_KEY, user.id); } catch { /* noop */ }
  if (!owner || owner === user.id) return false;
  state.trips = state.trips.filter((trip) => isDemoTripId(trip.id));
  state.dirty = [];
  state.deletedIds = [];
  state.lastSync = null;
  saveState(state);
  return true;
}

function syncReady() {
  return isConfigured() && Boolean(currentUser());
}

function scheduleSync() {
  if (!syncReady() || !navigator.onLine) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow({ silent: true }), 1200);
}

function syncStatusText() {
  if (!isConfigured()) return 'Вход не настроен';
  if (!currentUser()) return 'Вход не выполнен';
  if (lastSyncError) return lastSyncError;
  if (syncing) return 'Синхронизирую…';
  if (!state.lastSync) return 'Ещё не синхронизировано';
  const d = new Date(state.lastSync);
  const p = (n) => String(n).padStart(2, '0');
  return `Обновлено ${p(d.getDate())}.${p(d.getMonth() + 1)}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function syncNow({ silent = true } = {}) {
  if (!isConfigured()) {
    if (!silent) toast('Вход в облако не настроен', { tone: 'error' });
    return false;
  }
  const user = currentUser();
  if (!user) {
    if (!silent) toast('Сначала войди в личный кабинет', { tone: 'error' });
    return false;
  }
  if (!navigator.onLine) {
    if (!silent) toast('Нет сети', { tone: 'error' });
    return false;
  }
  if (syncing) return false;

  syncing = true;
  let switched = false;
  let touched = [];
  let rowsCount = 0;
  let ok = false;

  try {
    switched = adoptAccount(user);

    // Первый обмен — отправляем всё локальное, кроме демо-поездок.
    if (!state.lastSync) {
      for (const trip of state.trips) {
        if (isDemoTripId(trip.id)) continue;
        if (!state.dirty.includes(trip.id)) state.dirty.push(trip.id);
      }
    }

    const sentIds = state.dirty.filter((id) => !isDemoTripId(id));
    state.dirty = state.dirty.filter((id) => !isDemoTripId(id));
    const sentDeleted = state.deletedIds.filter((id) => !isDemoTripId(id));
    state.deletedIds = state.deletedIds.filter((id) => isDemoTripId(id));
    const rows = [];
    const snapshots = new Map();

    for (const id of sentIds) {
      const trip = state.trips.find((t) => t.id === id);
      if (!trip) continue;
      rows.push({ id, payload: trip });
      snapshots.set(id, JSON.stringify(trip));
    }
    for (const id of sentDeleted) {
      rows.push({ id, payload: { id, deleted: true, updatedAt: new Date().toISOString() } });
    }
    rowsCount = rows.length;

    await pushRows(user.id, rows);

    // Снимаем с очереди только поездки, которые не изменились за время запроса.
    state.dirty = state.dirty.filter((id) => {
      if (!snapshots.has(id)) return true;
      const trip = state.trips.find((t) => t.id === id);
      if (!trip) return true;
      return JSON.stringify(trip) !== snapshots.get(id);
    });
    state.deletedIds = state.deletedIds.filter((id) => !sentDeleted.includes(id));

    if (state.dirty.length) setTimeout(() => syncNow({ silent: true }), 1500);

    const remote = (await pullRows(state.lastSync)).filter((row) => !isDemoTripId(row.id));
    touched = mergeRows(state, remote);

    lastSyncError = '';
    saveState(state);
    ok = true;
  } catch (err) {
    lastSyncError = err?.message || 'Ошибка синхронизации';
  } finally {
    syncing = false;
  }

  const onAccount = getRoute().view === 'account';
  if (ok) {
    if (switched || touched.length || onAccount) render({ keepScroll: true, animateNumbers: false });
    if (!silent) toast(rowsCount || touched.length ? 'Синхронизировано' : 'Всё актуально');
  } else {
    if (!silent) toast(lastSyncError, { tone: 'error' });
    if (onAccount) render({ keepScroll: true, animateNumbers: false });
  }
  return ok;
}

// Курсы нужны для плана и конвертера. Пока входа нет — остаются учебные,
// после входа в кабинет подтягиваются настоящие, как в основном «Маршруте».
async function syncRatesOnline() {
  if (!syncReady() || !navigator.onLine) return;
  if (state.settings.rateMode !== 'demo' && !ratesAreStale(state.settings.ratesUpdated)) return;
  try {
    await refreshRates(state);
    state.settings.rateMode = 'auto';
    saveState(state);
    render({ keepScroll: true, animateNumbers: false });
  } catch {
    /* тихо: остаёмся на прежних курсах */
  }
}

function viewAccount() {
  const user = currentUser();
  const cloudTrips = state.trips.filter((trip) => !isDemoTripId(trip.id));
  let body;

  if (!isConfigured()) {
    body = `<div class="account-card">
      <div class="account-head">
        <span class="account-head__icon">${icon('users')}</span>
        <div><p class="eyebrow">Аккаунт</p><b>Вход пока не настроен</b></div>
      </div>
      <p class="account-note">В сборке нет адреса Supabase или ключа. Демо продолжает работать локально.</p>
    </div>`;
  } else if (!user) {
    body = `<div class="account-card">
      <div class="account-head">
        <span class="account-head__icon">${icon('users')}</span>
        <div><p class="eyebrow">Вход</p><b>Войти в личный кабинет</b></div>
      </div>
      <p class="account-note">Один аккаунт с основным «Маршрутом». После входа поездки из облака появятся в новом интерфейсе, а правки начнут синхронизироваться. Демо-поездки останутся только на этом устройстве.</p>
      <form class="account-form" data-account-form novalidate>
        <label class="field field--full">
          <span class="field__label">Почта</span>
          <input class="input" type="email" name="email" autocomplete="username" placeholder="you@example.com" required>
        </label>
        <label class="field field--full">
          <span class="field__label">Пароль</span>
          <input class="input" type="password" name="password" autocomplete="current-password" minlength="6" placeholder="Минимум 6 символов" required>
        </label>
        <p class="form-error" data-account-error hidden></p>
        <div class="account-actions">
          <button class="btn btn--ink" type="submit">Войти</button>
          <button class="btn btn--soft" type="button" data-action="account-signup">Создать аккаунт</button>
        </div>
      </form>
    </div>`;
  } else {
    body = `<div class="account-card">
      <div class="account-head">
        <span class="account-head__icon">${icon('users')}</span>
        <div><p class="eyebrow">Личный кабинет</p><b>${esc(user.email || 'Аккаунт')}</b></div>
      </div>
      <div class="account-row"><span>Статус</span><b data-account-status>${esc(syncStatusText())}</b></div>
      <div class="account-row"><span>Поездок из облака</span><b>${cloudTrips.length}</b></div>
      <p class="account-note">Правки сохраняются на устройстве сразу и уходят в облако через пару секунд после изменения. Демо-поездки в облако не отправляются.</p>
      <div class="account-actions">
        <button class="btn btn--ink" type="button" data-action="account-sync"${syncing ? ' disabled' : ''}>Синхронизировать сейчас</button>
        <button class="btn btn--danger-soft" type="button" data-action="account-signout">Выйти</button>
      </div>
    </div>`;
  }

  return `<div id="page" class="trips-page account-page">
    <header class="trips-top">
      ${brandHTML()}
      <span class="demo-chip">demo 2.1</span>
      <div class="trips-actions">
        <a class="btn btn--soft btn--sm" href="#/trips">${icon('arrow-left')} Все поездки</a>
      </div>
    </header>
    <section class="trips-intro reveal">
      <p class="eyebrow">Аккаунт</p>
      <h1>Личный кабинет</h1>
      <p>Тот же аккаунт, что в основном «Маршруте». Поездки из облака открываются в новом дизайне, демо-истории остаются рядом.</p>
    </section>
    ${body}
    <p class="trips-note">${icon('info')} Это демо-версия «Маршрута». Демо-истории не уходят в облако, а поездки кабинета остаются доступны и в основной версии приложения.</p>
  </div>`;
}

function showAccountError(form, message) {
  let node = form.querySelector('[data-account-error]');
  if (!node) {
    node = document.createElement('p');
    node.className = 'form-error';
    node.dataset.accountError = '';
    form.querySelector('.account-actions')?.before(node);
  }
  node.hidden = false;
  node.textContent = message;
}

function accountFormValues(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  return { email: String(data.email || '').trim(), password: String(data.password || '') };
}

async function submitAccountForm(form) {
  const { email, password } = accountFormValues(form);
  if (!email || !password) { showAccountError(form, 'Нужны почта и пароль'); return; }
  const errNode = form.querySelector('[data-account-error]');
  if (errNode) { errNode.hidden = true; errNode.textContent = ''; }
  const submit = form.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    await signIn(email, password);
  } catch (err) {
    if (submit) submit.disabled = false;
    showAccountError(form, err?.message || 'Не удалось войти. Попробуй ещё раз.');
    return;
  }
  toast('Вход выполнен');
  render({ keepScroll: false, animateNumbers: false });
  await syncNow({ silent: false });
  await syncRatesOnline();
}

async function signUpFromAccount(form, button) {
  const { email, password } = accountFormValues(form);
  if (!email || !password) { showAccountError(form, 'Нужны почта и пароль'); return; }
  if (password.length < 6) { showAccountError(form, 'Пароль короче 6 символов'); return; }
  if (button) button.disabled = true;
  try {
    const res = await signUp(email, password);
    if (res.needsConfirm) {
      toast('Аккаунт создан. Подтверди почту письмом и войди');
      if (button) button.disabled = false;
      return;
    }
    toast('Аккаунт создан, вход выполнен');
    render({ keepScroll: false, animateNumbers: false });
    await syncNow({ silent: false });
    await syncRatesOnline();
  } catch (err) {
    if (button) button.disabled = false;
    showAccountError(form, err?.message || 'Не удалось создать аккаунт');
  }
}

async function signOutFromAccount() {
  if (!confirm('Выйти из личного кабинета? Поездки останутся на этом устройстве.')) return;
  try { await signOut(); } catch { /* noop */ }
  lastSyncError = '';
  toast('Вышел из личного кабинета');
  render({ keepScroll: true, animateNumbers: false });
}

/* ───────── Рендер и запуск ───────── */

function render({ keepScroll = false, animateNumbers = true } = {}) {
  const y = window.scrollY;
  const route = getRoute();
  if (route.tripId && !findTrip(route.tripId)) {
    history.replaceState(null, '', `#/trip/${DEMO_TRIP_ID}/overview`);
    render({ keepScroll: false, animateNumbers: false });
    return;
  }
  app.innerHTML = route.view === 'account'
    ? viewAccount()
    : route.tripId ? viewTripShell(findTrip(route.tripId), route.tab) : viewTrips();
  if (keepScroll) window.scrollTo(0, y);
  else window.scrollTo(0, 0);
  runAnimations({ animateNumbers });
}

window.addEventListener('hashchange', () => {
  render({ keepScroll: false, animateNumbers: true });
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Стартовый экран: всегда демо-обзор, если в адресе нет осмысленного маршрута.
{
  const route = getRoute();
  if (!route.tripId && route.view !== 'account' && location.hash !== '#/trips') {
    history.replaceState(null, '', `#/trip/${DEMO_TRIP_ID}/overview`);
  } else if (route.tripId && !findTrip(route.tripId)) {
    history.replaceState(null, '', `#/trip/${DEMO_TRIP_ID}/overview`);
  }
}

render({ keepScroll: false, animateNumbers: true });

syncRatesOnline();
if (syncReady()) syncNow({ silent: true });

window.addEventListener('online', () => {
  syncRatesOnline();
  if (syncReady()) syncNow({ silent: true });
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && syncReady()) syncNow({ silent: true });
});

setInterval(() => {
  if (!document.hidden && syncReady()) syncNow({ silent: true });
}, 120_000);
