// Маршрут — интерфейс и действия.

import {
  CATEGORIES, CURRENCIES, CONVERTER_CODES,
  loadState, saveState, uid,
  todayIso, tripDates, tripStatus, daysLeft, addDays,
  fmtRange, fmtDayShort, fmtDayLong, money, num,
  toBase, tripTotals, newTrip, normalizeState,
} from './store.js';
import { refreshRates, ratesAreStale, ratesLine, rateOnDate } from './rates.js';
import {
  isConfigured, currentUser, signIn, signUp, signOut,
  pushRows, pullRows, mergeRows,
} from './sync.js';
import { esc, toast, openSheet, closeSheet, formValues } from './ui.js';
import { searchPlaces, mapUrl, mapSearchUrl, routeUrl, routePoints, MAP_PROVIDERS } from './places.js';
import {
  canAttach, uploadAttachment, openAttachment, deleteAttachment,
  formatSize, fileIcon, ACCEPT_FILES,
} from './files.js';
import { buildEventIcs, buildTripIcs, deliverIcs, safeFileName } from './calendar.js';
import { TAX_FREE_COUNTRIES, theoreticalRefund, practicalRefund, meetMinimum, countryByCurrency } from './taxfree.js';

let state = loadState();
let lastHash = location.hash;
let activeTravelerId = null;
function rateMode() {
  return state.settings.rateMode === 'custom' ? 'custom' : 'auto';
}

function setRateMode(mode) {
  state.settings.rateMode = mode === 'custom' ? 'custom' : 'auto';
  saveState(state);
}

let converter = {
  amount: '1', currency: 'USD', direction: 'toBase',
  taxCountry: 'TH', taxAmount: '', taxName: '', historyCurrency: 'THB',
  purchaseName: '',
};

// Подписи поездок без служебного updatedAt — чтобы понимать, что реально изменилось.
let signatures = new Map();
let syncTimer = null;
let syncing = false;
let lastSyncError = '';

const META_FIELDS = ['title', 'start', 'end', 'currency', 'budget', 'note', 'timezone'];
const KINDS = ['activities', 'expenses', 'checklist', 'places'];

const metaSignature = (trip) => JSON.stringify(META_FIELDS.map((k) => trip[k] ?? null));
const itemSignature = (item) => {
  const { updatedAt, ...rest } = item;
  return JSON.stringify(rest);
};
const metaKey = (tripId) => `${tripId}:meta`;
const itemKey = (tripId, kind, id) => `${tripId}:${kind}:${id}`;

function initSignatures() {
  signatures = new Map();
  for (const trip of state.trips) {
    signatures.set(metaKey(trip.id), metaSignature(trip));
    for (const kind of KINDS) {
      for (const item of trip[kind] || []) {
        signatures.set(itemKey(trip.id, kind, item.id), itemSignature(item));
      }
    }
  }
}

function touch(trip, now) {
  trip.updatedAt = now;
  if (!state.dirty.includes(trip.id)) state.dirty.push(trip.id);
}

// Сравниваем поездку по частям: шапка отдельно, каждый пункт и расход отдельно.
// Изменённое помечаем updatedAt, удалённое — надгробием. Так правки с двух устройств не затирают друг друга.
function markChanges() {
  const now = new Date().toISOString();
  const next = new Map();

  for (const trip of state.trips) {
    trip.tombstones = trip.tombstones || { activities: {}, expenses: {}, checklist: {}, places: {} };
    if (!trip.tombstones.places) trip.tombstones.places = {};

    const mKey = metaKey(trip.id);
    const meta = metaSignature(trip);
    next.set(mKey, meta);

    const isNewTrip = !signatures.has(mKey);

    if (isNewTrip) {
      trip.metaUpdatedAt = trip.metaUpdatedAt || now;
      trip.updatedAt = now;
      if (!state.dirty.includes(trip.id)) state.dirty.push(trip.id);
    } else if (signatures.get(mKey) !== meta) {
      trip.metaUpdatedAt = now;
      touch(trip, now);
    }

    for (const kind of KINDS) {
      for (const item of trip[kind] || []) {
        const key = itemKey(trip.id, kind, item.id);
        const sig = itemSignature(item);
        next.set(key, sig);

        if (trip.tombstones[kind]?.[item.id]) delete trip.tombstones[kind][item.id];

        if (!signatures.has(key)) {
          item.updatedAt = item.updatedAt || now;
          if (!isNewTrip) touch(trip, now);
        } else if (signatures.get(key) !== sig) {
          item.updatedAt = now;
          touch(trip, now);
        }
      }
    }
  }

  // Пропавшие пункты — в надгробия.
  for (const key of signatures.keys()) {
    if (next.has(key)) continue;
    const parts = key.split(':');
    if (parts.length < 3) continue;
    const [tripId, kind] = parts;
    const id = parts.slice(2).join(':');
    const trip = state.trips.find((t) => t.id === tripId);
    if (!trip) continue;
    if (!trip.tombstones[kind]) trip.tombstones[kind] = {};
    trip.tombstones[kind][id] = now;
    touch(trip, now);
  }

  // Пропавшие поездки — на удаление в облаке.
  for (const key of signatures.keys()) {
    if (!key.endsWith(':meta') || next.has(key)) continue;
    const tripId = key.slice(0, -':meta'.length);
    if (!state.deletedIds.includes(tripId)) state.deletedIds.push(tripId);
  }

  signatures = next;
}


/* ---------- Telegram Mini App ---------- */

function applyTelegram(tg) {
  if (!tg) return;
  try {
    tg.ready();
    tg.expand();
    tg.disableVerticalSwipes?.();
    tg.setHeaderColor?.('#0f1115');
    tg.setBackgroundColor?.('#0f1115');
    tg.enableClosingConfirmation?.();

    const top = tg.contentSafeAreaInset?.top ?? 0;
    const bottom = tg.contentSafeAreaInset?.bottom ?? 0;
    if (top) document.documentElement.style.setProperty('--safe-t', `${top}px`);
    if (bottom) document.documentElement.style.setProperty('--safe-b', `${bottom}px`);

    const syncBack = () => {
      const hash = location.hash || '#/';
      const root = hash === '#/' || hash === '#' || hash === '';
      if (root) tg.BackButton?.hide();
      else tg.BackButton?.show();
    };
    tg.BackButton?.onClick(() => { history.back(); });
    window.addEventListener('hashchange', syncBack);
    syncBack();
  } catch {}
}

// SDK грузим отдельно и не ждём: если telegram.org недоступен, приложение всё равно работает.
(async () => {
  if (window.Telegram?.WebApp) {
    applyTelegram(window.Telegram.WebApp);
    return;
  }

  await new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-web-app.js';
    script.onload = resolve;
    script.onerror = resolve;
    document.head.appendChild(script);
    setTimeout(resolve, 2000);
  });

  applyTelegram(window.Telegram?.WebApp);
})();

const app = document.getElementById('app');

// Плановые суммы округляем до целого: копейки в ориентире только мешают.
const mRound = (value, currency) => money(Math.round(Number(value) || 0), currency);

/* ---------- Роутинг ---------- */

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  if (parts[0] === 'trip' && parts[1]) {
    return { tripId: parts[1], tab: parts[2] || 'plan' };
  }
  return { tripId: null, tab: 'plan' };
}

function go(hash) {
  if (location.hash === hash) { render(); return; }
  location.hash = hash;
}

function findTrip(id) {
  return state.trips.find((t) => t.id === id) || null;
}

/* ---------- Рендер ---------- */

function render(keepScroll = false) {
  const y = window.scrollY;
  const { tripId, tab } = parseHash();

  if (!tripId) {
    app.innerHTML = viewTrips();
  } else {
    const trip = findTrip(tripId);
    if (!trip) { go('#/'); return; }
    app.innerHTML = viewTrip(trip, tab);
  }

  const current = parseHash();
  if (current.tripId && current.tab === 'fx') bindConverter();
  if (current.tripId && current.tab === 'places') bindPlaces();

  if (keepScroll) window.scrollTo(0, y);
}

window.addEventListener('hashchange', () => {
  const changed = location.hash !== lastHash;
  lastHash = location.hash;
  render(!changed);
});

/* ---------- Экраны ---------- */

function viewTrips() {
  const trips = [...state.trips].sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const today = todayIso();

  const cards = trips.map((t) => {
    const totals = tripTotals(t, state.settings.rates);
    const status = tripStatus(t, today);
    const dates = tripDates(t);
    const pill = status === 'live'
      ? '<span class="pill live">Идёт</span>'
      : status === 'future'
        ? '<span class="pill future">Скоро</span>'
        : '<span class="pill past">Прошла</span>';
    const pct = totals.budget > 0 ? Math.min(100, Math.round(totals.progress * 100)) : 0;
    const barClass = totals.budget > 0 && totals.spent > totals.budget ? 'over' : '';
    const moneyLine = totals.budget > 0
      ? `${money(totals.spent, t.currency)} из ${money(totals.budget, t.currency)}`
      : `Потрачено ${money(totals.spent, t.currency)}`;

    return `
      <button class="trip-card" data-action="open-trip" data-id="${esc(t.id)}">
        <div class="row">
          <div style="flex:1;min-width:0">
            <div class="row-between">
              <h3>${esc(t.title)}</h3>
              ${pill}
            </div>
            <div class="dates">${esc(fmtRange(t.start, t.end))} · ${dates.length} ${plural(dates.length, 'день', 'дня', 'дней')}</div>
          </div>
        </div>
        <div class="stats">
          <span class="tiny muted">${moneyLine}</span>
        </div>
        ${totals.budget > 0 ? `<div class="bar ${barClass}"><i style="width:${pct}%"></i></div>` : ''}
      </button>`;
  }).join('');

  return `
    <header class="topbar">
      <div style="flex:1;min-width:0">
        <h1>Маршрут</h1>
        <p class="sub">Поездки, планы и деньги в одном месте</p>
      </div>
      <button class="icon-btn ghost" data-action="settings" aria-label="Настройки">⚙️</button>
      <button class="icon-btn" data-action="new-trip" aria-label="Новая поездка">＋</button>
    </header>
    ${trips.length ? `<div class="trips">${cards}</div>` : `
      <div class="empty">
        <div class="big">🧭</div>
        <h3>Пока пусто</h3>
        <p>Создай первую поездку — добавим дни, план и бюджет.</p>
        <div class="gap" style="max-width:280px;margin:0 auto">
          <button class="btn primary" data-action="new-trip">Создать поездку</button>
          <button class="btn" data-action="seed-demo">Посмотреть пример</button>
        </div>
      </div>`}
  `;
}

function viewTrip(trip, tab) {
  const totals = tripTotals(trip, state.settings.rates);
  const today = todayIso();
  const status = tripStatus(trip, today);
  const statusText = status === 'live' ? 'Идёт сейчас' : status === 'future' ? 'Впереди' : 'Завершена';
  const dates = tripDates(trip);

  const tabBody = tab === 'money'
    ? viewMoney(trip, totals)
    : tab === 'checklist'
      ? viewChecklist(trip)
      : tab === 'fx'
        ? viewConverter(trip)
        : tab === 'places'
          ? viewPlaces(trip)
          : viewPlan(trip, totals, dates, today);

  return `
    <div class="trip-head">
      <div class="line1">
        <button class="icon-btn ghost" data-action="back" aria-label="Назад">‹</button>
        <h1>${esc(trip.title)}</h1>
        <button class="icon-btn ghost" data-action="search-trip" data-id="${esc(trip.id)}" aria-label="Поиск">🔍</button>
        <button class="icon-btn ghost" data-action="trip-menu" data-id="${esc(trip.id)}" aria-label="Меню поездки">⋯</button>
      </div>
      <div class="meta">${esc(fmtRange(trip.start, trip.end))} · ${statusText} · ${esc(money(totals.spent, trip.currency))} потрачено</div>
      <nav class="tabs">
        <a href="#/trip/${esc(trip.id)}/plan" class="${tab === 'plan' ? 'active' : ''}">План</a>
        <a href="#/trip/${esc(trip.id)}/money" class="${tab === 'money' ? 'active' : ''}">Деньги</a>
        <a href="#/trip/${esc(trip.id)}/checklist" class="${tab === 'checklist' ? 'active' : ''}">Сборы</a>
        <a href="#/trip/${esc(trip.id)}/fx" class="${tab === 'fx' ? 'active' : ''}">Курс</a>
        <a href="#/trip/${esc(trip.id)}/places" class="${tab === 'places' ? 'active' : ''}">Места</a>
      </nav>
    </div>
    ${tabBody}
  `;
}

// Проживания берём и из расходов, и из самих пунктов: отель без суммы тоже должен растягиваться.
function collectStays(trip) {
  const list = [];
  const byActivity = new Map(
    (trip.expenses || []).filter((e) => e.activityId).map((e) => [e.activityId, e])
  );

  for (const expense of trip.expenses || []) {
    const d = expense.details || {};
    if (expense.category !== 'stay' || !d.checkIn || !d.checkOut || d.checkIn >= d.checkOut) continue;
    list.push({
      expenseId: expense.id,
      activityId: expense.activityId || null,
      title: expense.title,
      checkIn: d.checkIn,
      checkOut: d.checkOut,
    });
  }

  for (const activity of trip.activities || []) {
    if (activity.category !== 'stay') continue;
    const d = activity.details || {};
    if (!d.checkIn || !d.checkOut || d.checkIn >= d.checkOut) continue;
    if (byActivity.get(activity.id)?.details?.checkIn) continue;
    list.push({
      expenseId: null,
      activityId: activity.id,
      title: activity.title,
      checkIn: d.checkIn,
      checkOut: d.checkOut,
    });
  }

  return list;
}

function viewPlan(trip, totals, dates, today) {
  if (!dates.length) return emptyBlock('Нет дат', 'Укажи даты поездки в меню ⋯.');

  const stays = collectStays(trip);

  // Активности-отели с датами проживания не показываем пунктами: их место — строка проживания.
  const stayActivityIds = new Set(stays.map((s) => s.activityId).filter(Boolean));

  const days = dates.map((date, index) => {
    const items = (trip.activities || [])
      .filter((a) => a.date === date && !stayActivityIds.has(a.id))
      .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));

    const expensesByActivity = new Map(
      (trip.expenses || []).filter((e) => e.activityId).map((e) => [e.activityId, e])
    );

    const points = items.filter((a) => a.lat && a.lon);
    const dayRoute = points.length >= 2
      ? routePoints(points, state.settings.mapProvider || 'apple')
      : '';

    const daySpent = (trip.expenses || [])
      .filter((e) => e.date === date)
      .reduce((sum, e) => sum + (Number(e.base) || 0), 0);

    const rows = items.map((a) => {
      const expense = expensesByActivity.get(a.id);
      const extra = summaryFor(a.category || expense?.category, a.details || expense?.details);
      const time = expense?.details?.depTime || a.time;

      const amount = expense ? Number(expense.base) || 0 : 0;

      return `
      <button class="act" data-action="edit-activity" data-id="${esc(a.id)}" data-date="${esc(date)}">
        <span class="time">${time ? esc(time) : '—'}</span>
        <span class="body">
          <span class="title">${esc(a.title)}</span>
          ${a.place ? `<span class="place">${a.lat ? '📍 ' : ''}${esc(a.place)}</span>` : ''}
          ${extra ? `<span class="extra">${esc(extra)}</span>` : ''}
        </span>
        <span class="side">
          ${amount > 0 ? `<span class="cost">${esc(money(amount, trip.currency))}</span>` : ''}
          ${a.attachments?.length ? `<span class="clip">📎 ${a.attachments.length}</span>` : ''}
        </span>
      </button>`;
    }).join('');

    const isToday = date === today;

    return `
      <section class="day">
        <div class="day-head">
          <span class="num">День ${index + 1}</span>
          <span class="date ${isToday ? 'today' : ''}">${esc(fmtDayShort(date))}${isToday ? ' · сегодня' : ''}</span>
          ${dayRoute ? `<a class="day-route" href="${dayRoute}" target="_blank" rel="noopener" aria-label="Маршрут дня">🗺</a>` : ''}
          ${daySpent > 0 ? `<span class="sum">${esc(mRound(daySpent, trip.currency))}</span>` : ''}
        </div>
        ${stays.filter((s) => s.checkIn <= date && date < s.checkOut).map((stay) => `
          <button class="stay-row" ${stay.activityId
            ? `data-action="edit-activity" data-id="${esc(stay.activityId)}" data-date="${esc(stay.checkIn)}"`
            : `data-action="edit-expense" data-id="${esc(stay.expenseId)}"`}>
            <span class="ic">🏨</span>
            <span class="nm">${esc(stay.title)}</span>
            <span class="to">до ${esc(fmtDayShort(stay.checkOut))}</span>
          </button>`).join('')}
        ${rows || '<div style="padding:14px 16px" class="tiny muted">Свободный день</div>'}
        <button class="day-add" data-action="add-activity" data-date="${esc(date)}">＋ Добавить в этот день</button>
      </section>`;
  }).join('');

  return `
    <div class="row-between" style="margin:2px 2px 12px">
      <span class="tiny muted">${dates.length} ${plural(dates.length, 'день', 'дня', 'дней')} в поездке</span>
      <span class="tiny muted">Потрачено: <b class="mono" style="color:var(--text)">${esc(mRound(totals.spent, trip.currency))}</b></span>
    </div>
    ${trip.note ? `<div class="card note-card"><div class="tiny muted" style="margin-bottom:6px">Заметка</div><div class="note-text">${esc(trip.note)}</div></div>` : ''}
    ${days}
  `;
}

function viewMoney(trip, totals) {
  const cur = trip.currency;
  const pct = totals.budget > 0 ? Math.min(100, Math.round(totals.progress * 100)) : 0;
  const over = totals.budget > 0 && totals.spent > totals.budget;
  const rest = totals.remaining;

  const budgetBlock = totals.budget > 0
    ? `
      <div class="budget-card">
        <div class="budget-top">
          <span class="label">Осталось</span>
          <span class="rest ${over ? 'over' : rest > 0 ? 'ok' : ''}">${esc(money(rest, cur))}</span>
        </div>
        <div class="bar ${over ? 'over' : ''}" style="margin-top:14px"><i style="width:${pct}%"></i></div>
        <div class="budget-sub">
          <span>Потрачено <b>${esc(money(totals.spent, cur))}</b></span>
          <span>Бюджет <b>${esc(money(totals.budget, cur))}</b></span>
        </div>
        ${!over && totals.daysLeft > 0 && rest > 0
          ? `<div class="budget-hint">≈ <b style="color:var(--accent)">${esc(mRound(totals.perDay, cur))}</b> в день на ${totals.spendDays} ${plural(totals.spendDays, 'день', 'дня', 'дней')}</div>`
          : over ? `<div class="budget-hint" style="color:var(--bad)">Перебор на ${esc(money(-rest, cur))}</div>` : ''}
      </div>`
    : `
      <div class="budget-card">
        <div class="budget-top">
          <span class="label">Потрачено</span>
          <span class="rest">${esc(money(totals.spent, cur))}</span>
        </div>
        <div class="budget-hint">Лимит не задан — поставь бюджет, и я покажу остаток по дням.</div>
        <button class="btn small" style="margin-top:12px" data-action="edit-trip" data-id="${esc(trip.id)}">Задать бюджет</button>
      </div>`;

  const cats = CATEGORIES
    .map((c) => ({ ...c, sum: totals.byCategory[c.id] || 0 }))
    .filter((c) => c.sum > 0)
    .sort((a, b) => b.sum - a.sum);

  const maxCat = cats.length ? cats[0].sum : 0;

  const catBlock = cats.length ? `
    <div class="section-title"><h2>По категориям</h2></div>
    <div class="cat-list card">
      ${cats.map((c) => `
        <div class="cat">
          <span class="emoji">${c.emoji}</span>
          <span>
            ${esc(c.label)}
            <span class="track"><i style="width:${maxCat ? Math.round((c.sum / maxCat) * 100) : 0}%"></i></span>
          </span>
          <span class="amt">${esc(money(c.sum, cur))}</span>
        </div>`).join('')}
    </div>` : '';

  const expByDate = {};
  for (const e of trip.expenses || []) {
    (expByDate[e.date] = expByDate[e.date] || []).push(e);
  }
  const expDates = Object.keys(expByDate).sort((a, b) => b.localeCompare(a));

  const expBlock = expDates.length ? expDates.map((date) => {
    const list = expByDate[date].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return `
      <div class="section-title" style="margin-top:18px"><h2>${esc(fmtDayShort(date))}</h2></div>
      <div class="card" style="padding:4px 14px">
        ${list.map((e) => {
          const cat = CATEGORIES.find((c) => c.id === e.category) || CATEGORIES[6];
          const same = e.currency === cur;
          return `
            <button class="expense" data-action="edit-expense" data-id="${esc(e.id)}">
              <span class="emoji">${cat.emoji}</span>
              <span class="body">
                <span class="title">${esc(e.title || cat.label)}</span>
                <span class="meta">${esc(cat.label)}${detailsSummary(e) ? ' · ' + esc(detailsSummary(e)) : ''}${e.comment ? ' · ' + esc(e.comment) : ''}${same ? '' : ' · ' + esc(money(e.amount, e.currency))}${same ? '' : ' · ' + esc(rateNote(e))}${e.attachments?.length ? ' · 📎 ' + e.attachments.length : ''}</span>
              </span>
              <span class="amount">
                <span class="base">${esc(money(e.base, cur))}</span>
              </span>
            </button>`;
        }).join('')}
      </div>`;
  }).join('') : `
    <div class="empty" style="padding:34px 18px;margin-top:18px">
      <div class="big">🧾</div>
      <h3>Расходов пока нет</h3>
      <p>Добавляй траты по ходу поездки — бюджет будет считать остаток сам.</p>
      <button class="btn primary" data-action="add-expense">Добавить расход</button>
    </div>`;

  return `
    ${budgetBlock}
    <button class="btn block" data-action="add-expense">＋ Добавить расход</button>
    ${catBlock}
    ${expDates.length ? `
      <div class="section-title"><h2>История</h2><span class="tiny muted">${(trip.expenses || []).length} ${plural(trip.expenses.length, 'запись', 'записи', 'записей')}</span></div>
      ${expBlock}` : expBlock}
  `;
}

function viewChecklist(trip) {
  const travelers = trip.travelers || [];
  if (!travelers.length) return emptyBlock('Нет попутчиков', 'Открой поездку в меню и сохрани — список появится.');

  const active = travelers.find((p) => p.id === activeTravelerId) || travelers[0];
  activeTravelerId = active.id;

  const items = (trip.checklist || []).filter((i) => i.travelerId === active.id);
  const done = items.filter((i) => i.done).length;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;

  const rows = items.length
    ? items.map((i) => `
        <div class="check-item ${i.done ? 'done' : ''}">
          <button class="box" style="border:0" data-action="toggle-check" data-id="${esc(i.id)}" aria-label="Отметить">✓</button>
          <span class="txt">${esc(i.text)}</span>
          <button class="del" data-action="del-check" data-id="${esc(i.id)}" aria-label="Удалить">✕</button>
        </div>`).join('')
    : '<div class="tiny muted" style="padding:18px">Пусто. Добавь, что нельзя забыть.</div>';

  return `
    <div class="person-tabs">
      ${travelers.map((person) => `
        <button class="person-tab ${person.id === active.id ? 'active' : ''}"
                data-action="pick-person" data-id="${esc(person.id)}">${esc(person.name)}</button>`).join('')}
    </div>

    <div class="card" style="margin-bottom:14px">
      <div class="row-between">
        <span class="tiny muted">${esc(active.name)} — собрано</span>
        <b>${done} из ${items.length}</b>
      </div>
      <div class="bar good" style="margin-top:10px"><i style="width:${pct}%"></i></div>
      <button class="btn small" style="margin-top:12px" data-action="rename-person" data-id="${esc(active.id)}">Переименовать</button>
    </div>

    <div class="card" style="padding:0">${rows}</div>

    <button class="btn block" style="margin-top:14px" data-action="add-check" data-person="${esc(active.id)}">＋ Добавить пункт</button>
  `;
}

function viewConverter(trip) {
  const home = state.settings.baseCurrency || 'RUB';
  const rates = state.settings.rates || {};

  const options = CONVERTER_CODES.map((code) => {
    const info = CURRENCIES.find((c) => c.code === code);
    return `<option value="${code}" ${code === converter.currency ? 'selected' : ''}>${esc(info?.label || code)}</option>`;
  }).join('');

  const rows = CONVERTER_CODES
    .filter((code) => code !== home && rates[code])
    .map((code) => {
      const info = CURRENCIES.find((c) => c.code === code);
      const value = rates[code] / (rates[home] || 1);
      const digits = value < 1 ? 4 : 2;
      const text = new Intl.NumberFormat('ru-RU', {
        style: 'currency', currency: home,
        minimumFractionDigits: digits, maximumFractionDigits: digits,
      }).format(value);
      return `<div class="rate-row">
        <span>${esc(info?.label || code)}</span>
        <b>${esc(text)}</b>
      </div>`;
    }).join('');

  const customRates = state.settings.customRates || {};
  const isCustom = rateMode() === 'custom';
  const customValue = customRates[converter.currency] ?? '';

  return `
    <div class="card fx-card">
      <div class="field" style="margin-bottom:0">
        <label>${converter.direction === 'toBase' ? 'Сумма в валюте' : `Сумма в ${esc(home)}`}</label>
        <div class="row2">
          <input type="number" inputmode="decimal" min="0" step="0.01" value="${esc(converter.amount)}" data-fx-amount>
          <select data-fx-currency>${options}</select>
        </div>
      </div>

      <div class="rate-mode">
        <button type="button" data-fx-mode="auto" class="${isCustom ? '' : 'active'}">Курс ЦБ</button>
        <button type="button" data-fx-mode="custom" class="${isCustom ? 'active' : ''}">Свой курс</button>
      </div>

      ${isCustom ? `
        <div class="field" style="margin:10px 0 0">
          <label>${esc(home)} за 1 ${esc(converter.currency)}</label>
          <input type="number" inputmode="decimal" step="0.0001" min="0" value="${esc(customValue)}" data-fx-custom placeholder="Например, 92,5">
          <p class="small-note" style="margin-top:8px">Только для этого конвертера. В расчётах поездки используется курс ЦБ.</p>
        </div>` : ''}

      <div class="fx-result" data-fx-result></div>

      <div class="row2" style="margin-top:12px">
        <button class="btn small" type="button" data-fx-swap>
          ${converter.direction === 'toBase' ? 'Пересчитать из рублей' : 'Пересчитать в рубли'}
        </button>
        <button class="btn small" type="button" data-fx-refresh>Обновить курсы</button>
      </div>

      <div class="field" style="margin:14px 0 0">
        <label>Название покупки</label>
        <input name="fxName" data-fx-name value="${esc(converter.purchaseName || '')}" placeholder="Кроссовки (необязательно)" maxlength="80">
      </div>

      <button class="btn block" type="button" style="margin-top:10px" data-fx-add>Записать в покупки</button>
    </div>

    <div class="section-title"><h2>Tax Free</h2><span class="tiny muted">ориентировочно</span></div>
    <div class="card">
      <div class="field">
        <label>Страна</label>
        <select data-tax-country>
          ${TAX_FREE_COUNTRIES.map((c) => `<option value="${c.code}" ${c.code === converter.taxCountry ? 'selected' : ''}>${esc(c.country)} · ${c.currency}</option>`).join('')}
        </select>
      </div>
      <div class="field" style="margin-bottom:0">
        <label>Сумма покупки</label>
        <input type="number" inputmode="decimal" min="0" step="1" data-tax-amount value="${esc(converter.taxAmount)}" placeholder="0">
      </div>

      <div class="rate-mode" style="margin-top:12px">
        <button type="button" data-tax-rate="auto" class="${rateMode() === 'custom' ? '' : 'active'}">Курс ЦБ</button>
        <button type="button" data-tax-rate="custom" class="${rateMode() === 'custom' ? 'active' : ''}">Свой курс</button>
      </div>
      <p class="small-note" style="margin:8px 0 0" data-tax-rate-note></p>

      <div class="tax-box" style="margin-top:14px">
        <b><span data-tax-theory>—</span> <span class="tax-approx">≈</span> <span data-tax-theory-rub>—</span></b>
        <span data-tax-theory-label>Теоретически</span>
      </div>

      <div class="tax-box">
        <b><span data-tax-practical>—</span> <span class="tax-approx">≈</span> <span data-tax-practical-rub>—</span></b>
        <span data-tax-practical-label>Возврат на практике</span>
      </div>

      <div class="tax-box total">
        <b><span data-tax-final>—</span> <span class="tax-approx">≈</span> <span data-tax-final-rub>—</span></b>
        <span>Цена после возврата</span>
      </div>
      <p class="small-note" style="margin:10px 0 0" data-tax-note></p>
      <p class="small-note" style="margin:6px 0 0;color:var(--bad)" data-tax-min></p>

      <div class="field" style="margin:16px 0 0">
        <label>Название покупки</label>
        <input name="taxName" data-tax-name value="${esc(converter.taxName)}" placeholder="Кроссовки, техника (необязательно)" maxlength="80">
      </div>

      <button type="button" class="btn block" style="margin-top:12px" data-tax-add>Записать в покупки</button>
    </div>

    <div class="section-title">
      <h2>Курсы ЦБ к ${esc(home)}</h2>
      <span class="tiny muted">${esc(ratesLine(state))}</span>
    </div>
    <div class="card">${rows || '<p class="tiny muted">Курсы ещё не загружены — обнови ниже</p>'}</div>

    <p class="small-note" style="margin-top:10px">Курсы обновляются автоматически раз в 12 часов и вручную в настройках.</p>

    <div class="section-title"><h2>История курсов</h2><span class="tiny muted">10 дней</span></div>
    <div class="card">
      <div class="field">
        <label>Валюта</label>
        <select data-history-currency>
          ${CONVERTER_CODES.filter((c) => c !== home).map((code) => {
            const info = CURRENCIES.find((c) => c.code === code);
            return `<option value="${code}" ${code === converter.historyCurrency ? 'selected' : ''}>${esc(info?.label || code)}</option>`;
          }).join('')}
        </select>
      </div>
      <div data-history-list></div>
    </div>
  `;
}

function bindConverter() {
  const home = state.settings.baseCurrency || 'RUB';
  const rates = state.settings.rates || {};
  const amountInput = document.querySelector('[data-fx-amount]');
  const currencySelect = document.querySelector('[data-fx-currency]');
  const result = document.querySelector('[data-fx-result]');
  if (!amountInput || !currencySelect || !result) return;

  const customInput = document.querySelector('[data-fx-custom]');

  const update = () => {
    const amount = Number(amountInput.value) || 0;
    const code = currencySelect.value;
    const custom = Number(state.settings.customRates?.[code]);
    const rate = (rateMode() === 'custom' && custom > 0)
      ? custom
      : (rates[code] || 0) / (rates[home] || 1);
    converter.amount = amountInput.value;
    converter.currency = code;

    if (!rate) {
      result.innerHTML = '<b>—</b><span>курс не загружен</span>';
      return;
    }

    if (converter.direction === 'toBase') {
      result.innerHTML = `<b>${money(amount * rate, home)}</b><span>${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(amount)} ${esc(code)}</span>`;
    } else {
      result.innerHTML = `<b>${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(amount / rate)} ${esc(code)}</b><span>${money(amount, home)}</span>`;
    }
  };

  amountInput.addEventListener('input', update);
  currencySelect.addEventListener('change', () => {
    converter.currency = currencySelect.value;
    render(true);
  });
  update();

  customInput?.addEventListener('input', () => {
    const code = currencySelect.value;
    state.settings.customRates = { ...(state.settings.customRates || {}) };
    if (customInput.value) state.settings.customRates[code] = Number(customInput.value);
    else delete state.settings.customRates[code];
    saveState(state);
    update();
  });

  document.querySelectorAll('[data-fx-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setRateMode(btn.dataset.fxMode);
      render(true);
    });
  });

  document.querySelector('[data-fx-swap]')?.addEventListener('click', () => {
    converter.direction = converter.direction === 'toBase' ? 'fromBase' : 'toBase';
    render(true);
  });

  /* ----- такс-фри ----- */
  const taxCountry = document.querySelector('[data-tax-country]');
  const taxAmount = document.querySelector('[data-tax-amount]');
  const taxPractical = document.querySelector('[data-tax-practical]');
  const taxTheory = document.querySelector('[data-tax-theory]');
  const taxTheoryLabel = document.querySelector('[data-tax-theory-label]');
  const taxNote = document.querySelector('[data-tax-note]');
  const taxMin = document.querySelector('[data-tax-min]');

  const updateTax = () => {
    const country = TAX_FREE_COUNTRIES.find((c) => c.code === taxCountry.value) || TAX_FREE_COUNTRIES[0];
    const amount = Number(taxAmount.value) || 0;
    converter.taxCountry = country.code;
    converter.taxAmount = taxAmount.value;

    const home = state.settings.baseCurrency || 'RUB';
    const rates = state.settings.rates || {};
    const custom = Number(state.settings.customRates?.[country.currency]);
    const useCustom = rateMode() === 'custom' && custom > 0;
    const unitRate = useCustom
      ? custom
      : (rates[country.currency] || 1) / (rates[home] || 1);
    const toHome = (value) => value * unitRate;

    const rateNote = document.querySelector('[data-tax-rate-note]');
    if (rateNote) {
      const shown = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 }).format(unitRate);
      const symbol = home === 'RUB' ? '₽' : home;
      const sumNote = amount > 0
        ? ` · ${money(amount, country.currency)} = ${money(toHome(amount), home)} до возврата`
        : '';

      rateNote.textContent = (useCustom
        ? `Считаю по своему курсу: 1 ${country.currency} = ${shown} ${symbol}`
        : (rateMode() === 'custom'
          ? `Свой курс для ${country.currency} не задан — считаю по ЦБ: 1 ${country.currency} = ${shown} ${symbol}`
          : `Курс ЦБ: 1 ${country.currency} = ${shown} ${symbol}`)) + sumNote;
    }

    taxTheoryLabel.textContent = `Теоретически (НДС ${country.vat}%)`;
    const practicalLabel = document.querySelector('[data-tax-practical-label]');
    if (practicalLabel) practicalLabel.textContent = `Возврат на практике (НДС ${country.vat}%)`;
    taxNote.textContent = country.note || '';

    const practicalRub = document.querySelector('[data-tax-practical-rub]');
    const theoryRub = document.querySelector('[data-tax-theory-rub]');
    const finalRub = document.querySelector('[data-tax-final-rub]');

    if (amount <= 0) {
      taxPractical.textContent = '—';
      taxTheory.textContent = '—';
      if (practicalRub) practicalRub.textContent = '—';
      if (theoryRub) theoryRub.textContent = '—';
      if (finalRub) finalRub.textContent = '—';
      taxMin.textContent = '';
      if (rateNote) rateNote.textContent = '';
      return;
    }

    const practical = practicalRefund(country, amount);
    const theory = theoreticalRefund(country, amount);

    taxPractical.textContent = money(practical, country.currency);
    taxTheory.textContent = money(theory, country.currency);

    if (practicalRub) practicalRub.textContent = money(toHome(practical), home);
    if (theoryRub) theoryRub.textContent = money(toHome(theory), home);

    const final = amount - practical;
    const finalEl = document.querySelector('[data-tax-final]');
    if (finalEl) finalEl.textContent = money(final, country.currency);
    if (finalRub) finalRub.textContent = money(toHome(final), home);

    const min = meetMinimum(country, amount);
    taxMin.textContent = min.ok ? '' : min.text;
  };

  taxCountry?.addEventListener('change', updateTax);
  taxAmount?.addEventListener('input', updateTax);

  const taxName = document.querySelector('[data-tax-name]');
  taxName?.addEventListener('input', () => { converter.taxName = taxName.value; });

  document.querySelector('[data-tax-add]')?.addEventListener('click', () => {
    const currentTrip = findTrip(parseHash().tripId);
    if (!currentTrip) { toast('Открой поездку', true); return; }

    const country = TAX_FREE_COUNTRIES.find((c) => c.code === taxCountry.value);
    const amount = Number(taxAmount.value) || 0;
    if (!country || amount <= 0) { toast('Введи сумму покупки', true); return; }

    const today = todayIso();
    const date = today < currentTrip.start ? currentTrip.start : (today > currentTrip.end ? currentTrip.end : today);

    openExpenseForm(currentTrip, null, {
      title: (converter.taxName || '').trim() || 'Покупка',
      amount,
      currency: country.currency,
      category: 'shopping',
      date,
    });
  });

  document.querySelectorAll('[data-tax-rate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setRateMode(btn.dataset.taxRate);
      render(true);
    });
  });
  updateTax();

  /* ----- история курсов ----- */
  const historySelect = document.querySelector('[data-history-currency]');
  const historyList = document.querySelector('[data-history-list]');

  const updateHistory = () => {
    if (!historySelect || !historyList) return;
    const code = historySelect.value;
    converter.historyCurrency = code;

    const history = state.settings.rateHistory || [];
    const home = state.settings.baseCurrency || 'RUB';
    const usable = history.filter((h) => h.rates && h.rates[code]);

    if (!usable.length) {
      historyList.innerHTML = '<p class="tiny muted" style="margin:0">История появится после первого обновления курсов</p>';
      return;
    }

    const rows = [...usable].reverse().map((h) => {
      const value = h.rates[code] / (h.rates[home] || 1);
      const [y, m, d] = h.date.split('-');
      return `<div class="rate-row"><span>${d}.${m}</span><b>${esc(money(value, home))}</b></div>`;
    }).join('');

    let delta = '';
    if (usable.length > 1) {
      const first = usable[0].rates[code] / (usable[0].rates[home] || 1);
      const last = usable[usable.length - 1].rates[code] / (usable[usable.length - 1].rates[home] || 1);
      const pct = ((last - first) / first) * 100;
      delta = `<div class="rate-row"><span>Изменение за период</span><b style="color:${pct >= 0 ? 'var(--good)' : 'var(--bad)'}">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</b></div>`;
    }

    historyList.innerHTML = rows + delta;
  };

  historySelect?.addEventListener('change', updateHistory);
  updateHistory();

  const fxName = document.querySelector('[data-fx-name]');
  fxName?.addEventListener('input', () => { converter.purchaseName = fxName.value; });

  document.querySelector('[data-fx-add]')?.addEventListener('click', () => {
    const currentTrip = findTrip(parseHash().tripId);
    if (!currentTrip) { toast('Открой поездку', true); return; }

    const home = state.settings.baseCurrency || 'RUB';
    const currency = converter.currency;
    const raw = Number(converter.amount) || 0;
    if (raw <= 0) { toast('Введи сумму', true); return; }

    const custom = Number(state.settings.customRates?.[currency]);
    const useCustom = rateMode() === 'custom' && custom > 0;
    const unit = useCustom ? custom : (toBase(1, currency, home, state.settings.rates) || 1);
    const amount = converter.direction === 'toBase' ? raw : raw / unit;

    const today = todayIso();
    const date = today < currentTrip.start ? currentTrip.start : (today > currentTrip.end ? currentTrip.end : today);

    openExpenseForm(currentTrip, null, {
      title: (converter.purchaseName || '').trim() || 'Покупка',
      amount: Math.round(amount * 100) / 100,
      currency,
      category: 'shopping',
      date,
    });
  });

  document.querySelector('[data-fx-refresh]')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Обновляю…';
    try {
      await refreshRates(state);
      saveState(state);
      render(true);
      toast('Курсы обновлены');
    } catch {
      toast('Не удалось обновить курсы', true);
      btn.disabled = false;
      btn.textContent = 'Обновить курсы';
    }
  });
}

let placesQuery = '';
let placesFilter = 'all';
let placesGroup = '';

function placeGroup(place) {
  return place.group || 'Общее';
}

function parseCsv(text) {
  const clean = String(text).replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] || '';
  const semicolons = (firstLine.match(/;/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  const delim = semicolons > commas ? ';' : ',';

  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delim) {
      row.push(field); field = '';
    } else if (ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim())) rows.push(row);
  return rows;
}

function parsePlacesCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const find = (re) => header.findIndex((h) => re.test(h));

  const idxName = find(/^(name|название|место|place)$/);
  const idxComment = find(/^(description|комментарий|заметка|comment|описание)$/);
  const idxLat = find(/^(latitude|lat|широта)$/);
  const idxLon = find(/^(longitude|lon|lng|долгота)$/);
  const idxUrl = find(/^(url|link|ссылка|карта|map)$/);

  const hasHeader = idxName >= 0;
  const body = hasHeader ? rows.slice(1) : rows;

  return body.map((row) => {
    const name = hasHeader ? (row[idxName] || '').trim() : (row[0] || '').trim();
    if (!name) return null;

    const comment = hasHeader
      ? (row[idxComment] || '').trim()
      : (row[1] || '').trim();

    let lat = null;
    let lon = null;
    let url = '';

    if (hasHeader && idxLat >= 0 && idxLon >= 0) {
      lat = Number(row[idxLat]) || null;
      lon = Number(row[idxLon]) || null;
    } else if (!hasHeader) {
      const third = Number(row[2]);
      const fourth = Number(row[3]);
      if (Number.isFinite(third) && Number.isFinite(fourth) && row[3] !== undefined) {
        lat = third; lon = fourth;
      } else {
        url = (row[2] || '').trim();
      }
    }

    if (hasHeader && idxUrl >= 0) url = (row[idxUrl] || '').trim();

    return {
      id: uid('plc'),
      title: name,
      comment,
      lat,
      lon,
      url,
      visited: false,
      updatedAt: new Date().toISOString(),
    };
  }).filter(Boolean);
}

function viewPlaces(trip) {
  const places = trip.places || [];
  const groups = [...new Set(places.map(placeGroup))];

  if (!placesGroup || !groups.includes(placesGroup)) {
    placesGroup = groups[0] || '';
  }

  const active = places.filter((p) => placeGroup(p) === placesGroup);
  const visited = active.filter((p) => p.visited).length;
  const query = placesQuery.trim().toLowerCase();

  // Отель, в котором сегодня: по датам заезда/выезда. Иначе первый с координатами.
  const today = todayIso();
  const staysWithCoords = (trip.activities || []).filter((a) => a.category === 'stay' && a.lat && a.lon);
  const activeStay = staysWithCoords.find((a) => {
    const from = a.details?.checkIn;
    const to = a.details?.checkOut;
    if (from && to) return from <= today && today < to;
    return a.date === today;
  }) || staysWithCoords[0] || null;

  const planned = new Map();
  for (const a of trip.activities || []) {
    if (a.date) planned.set(a.title.toLowerCase(), a.date);
  }

  let visible = active.filter((p) => (
    !query || `${p.title} ${p.comment || ''}`.toLowerCase().includes(query)
  ));
  if (placesFilter === 'unvisited') visible = visible.filter((p) => !p.visited);

  if (activeStay) {
    const withDistance = visible.map((p) => ({ p, km: distanceKm(activeStay, p) }));
    withDistance.sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity));
    visible = withDistance.map((x) => x.p);
  }

  const rows = visible.length
    ? visible.map((p) => {
        const km = activeStay ? distanceKm(activeStay, p) : null;
        const day = planned.get(p.title.toLowerCase());
        return `
        <div class="place-item ${p.visited ? 'done' : ''}" data-title="${esc(p.title.toLowerCase())}" data-comment="${esc((p.comment || '').toLowerCase())}">
          <button class="box" style="border:0" data-action="toggle-place" data-id="${esc(p.id)}" aria-label="Посещено">✓</button>
          <button class="place-body" data-action="open-place" data-id="${esc(p.id)}">
            <span class="nm">${esc(p.title)}</span>
            ${p.comment ? `<span class="cm">${esc(p.comment)}</span>` : ''}
            ${km != null || day ? `<span class="tiny muted" style="display:block;margin-top:2px">${km != null ? '📏 ' + esc(fmtDistance(km)) + ' от отеля' : ''}${km != null && day ? ' · ' : ''}${day ? 'в плане: ' + esc(fmtDayShort(day)) : ''}</span>` : ''}
          </button>
          ${p.lat ? `<span class="pin">📍</span>` : ''}
        </div>`;
      }).join('')
    : '<div class="tiny muted" style="padding:18px">Пусто. Загрузи CSV или добавь место.</div>';

  return `
    ${groups.length ? `<div class="person-tabs">
      ${groups.map((g) => `<button class="person-tab ${g === placesGroup ? 'active' : ''}" data-action="pick-place-group" data-group="${esc(g)}">${esc(g)}</button>`).join('')}
    </div>` : ''}

    <div class="row-between" style="margin:2px 2px 12px">
      <span class="tiny muted" data-places-count>Посещено ${visited} из ${active.length}</span>
      <button class="btn small" data-action="import-places">Загрузить CSV</button>
    </div>

    <div class="field">
      <input placeholder="Поиск по местам" value="${esc(placesQuery)}" autocomplete="off" data-places-search>
    </div>

    <div class="rate-mode" style="margin:-4px 0 12px">
      <button type="button" data-places-filter="all" class="${placesFilter === 'unvisited' ? '' : 'active'}">Все</button>
      <button type="button" data-places-filter="unvisited" class="${placesFilter === 'unvisited' ? 'active' : ''}">Непосещённые</button>
    </div>

    ${visible.filter((p) => p.lat && p.lon).length >= 2 ? `
      <button class="btn small block" style="margin-bottom:12px" data-action="places-map">Все на карте</button>` : ''}

    <div class="card" style="padding:0">${rows}</div>

    <button class="btn block" style="margin-top:14px" data-action="add-place">＋ Добавить место</button>
    ${placesGroup ? `<button class="btn small block" style="margin-top:10px" data-action="rename-place-group">Переименовать список</button>` : ''}
    ${placesGroup ? `<button class="btn small danger block" style="margin-top:10px" data-action="delete-place-group">Удалить список «${esc(placesGroup)}»</button>` : ''}
    <input type="file" accept=".csv,text/csv" class="hidden" data-places-file>

    <p class="small-note" style="margin-top:10px">CSV: место, комментарий и либо широта с долготой, либо ссылка. Импорт заменяет список.</p>
  `;
}

function bindPlaces() {
  const search = document.querySelector('[data-places-search]');
  search?.addEventListener('input', () => {
    placesQuery = search.value;
    const q = placesQuery.trim().toLowerCase();
    document.querySelectorAll('.place-item').forEach((item) => {
      const hay = `${item.dataset.title || ''} ${item.dataset.comment || ''}`;
      item.classList.toggle('hidden', Boolean(q) && !hay.includes(q));
    });
  });

  document.querySelectorAll('[data-places-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      placesFilter = btn.dataset.placesFilter;
      render(true);
    });
  });

  const file = document.querySelector('[data-places-file]');
  file?.addEventListener('change', async () => {
    const picked = file.files?.[0];
    if (!picked) return;

    try {
      const text = await picked.text();
      const parsed = parsePlacesCsv(text);
      if (!parsed.length) { toast('В файле не нашлось мест', true); return; }

      const current = parseHash();
      const trip = current.tripId ? findTrip(current.tripId) : null;
      if (!trip) return;

      const suggested = picked.name.replace(/\.csv$/i, '').trim() || 'Список';

      const existingGroups = new Set((trip.places || []).map(placeGroup));

      openSheet({
        title: 'Название списка',
        sub: 'Импорт CSV',
        body: `
          <div class="field">
            <label>Список</label>
            <input name="group" value="${esc(suggested)}" maxlength="60" required>
            <p class="small-note" data-group-hint style="margin-top:8px"></p>
          </div>`,
        submitText: 'Импортировать',
        onSubmit: (data) => {
          const name = (formValues(data).group || suggested).trim();
          if (!name) return false;

          trip.places = (trip.places || [])
            .filter((p) => placeGroup(p) !== name)
            .concat(parsed.map((p) => ({ ...p, group: name })));

          placesGroup = name;
          placesQuery = '';
          persist();
          toast(`Список «${name}»: ${parsed.length} мест`);
        },
      });

      const groupSheet = document.querySelector('.sheet');
      const groupInput = groupSheet?.querySelector('input[name="group"]');
      const groupHint = groupSheet?.querySelector('[data-group-hint]');
      if (groupInput && groupHint) {
        const updateHint = () => {
          const name = (groupInput.value || '').trim();
          groupHint.textContent = existingGroups.has(name)
            ? `Список «${name}» уже есть — его места заменятся.`
            : 'Новый список — добавится к существующим.';
        };
        groupInput.addEventListener('input', updateHint);
        updateHint();
      }
    } catch {
      toast('Не удалось прочитать CSV', true);
    }
  });
}

function openPlaceForm(trip, place) {
  const isNew = !place;
  const p = place || { title: '', comment: '', url: '' };

  openSheet({
    title: isNew ? 'Новое место' : 'Изменить место',
    body: `
      <div class="field">
        <label>Место</label>
        <input name="title" value="${esc(p.title)}" maxlength="120" required>
      </div>
      <div class="field">
        <label>Комментарий</label>
        <textarea name="comment" maxlength="1000" placeholder="Чем интересно, часы работы, как добраться">${esc(p.comment || '')}</textarea>
      </div>
      <div class="field">
        <label>Точка на карте (для расстояний)</label>
        <input name="geo" placeholder="Найди адрес или место" autocomplete="off">
        <input type="hidden" name="lat" value="${p.lat ?? ''}">
        <input type="hidden" name="lon" value="${p.lon ?? ''}">
        <div class="suggest" hidden></div>
        <p class="small-note" data-geo-state style="margin-top:8px">${p.lat ? 'Точка задана: ' + esc(p.lat + ', ' + p.lon) : 'Пока без координат'}</p>
        <button type="button" class="btn small" data-geo-clear ${p.lat ? '' : 'hidden'}>Убрать точку</button>
      </div>
      <div class="field">
        <label>Ссылка на карту (необязательно)</label>
        <input name="url" value="${esc(p.url || '')}" placeholder="https://maps.apple.com/..." maxlength="500">
      </div>`,
    submitText: isNew ? 'Добавить' : 'Сохранить',
    dangerText: isNew ? '' : 'Удалить',
    onSubmit: (data) => {
      const v = formValues(data);
      if (!v.title) return false;

      const coords = (v.lat && v.lon) ? { lat: Number(v.lat), lon: Number(v.lon) } : {};

      if (isNew) {
        trip.places.push({
          id: uid('plc'),
          group: placesGroup || 'Общее',
          title: v.title,
          comment: v.comment || '',
          url: v.url || '',
          ...coords,
          lat: coords.lat ?? null,
          lon: coords.lon ?? null,
          visited: false,
        });
      } else {
        place.title = v.title;
        place.comment = v.comment || '';
        place.url = v.url || '';
        if (coords.lat) { place.lat = coords.lat; place.lon = coords.lon; }
        else { place.lat = null; place.lon = null; }
      }
      persist(true);
    },
    onDanger: () => {
      trip.places = (trip.places || []).filter((x) => x.id !== place.id);
      persist(true);
    },
  });

  const sheet = document.querySelector('.sheet');
  if (!sheet) return;

  const geoInput = sheet.querySelector('input[name="geo"]');
  const latInput = sheet.querySelector('input[name="lat"]');
  const lonInput = sheet.querySelector('input[name="lon"]');
  const suggest = sheet.querySelector('.suggest');
  const state = sheet.querySelector('[data-geo-state]');
  const clearBtn = sheet.querySelector('[data-geo-clear]');
  if (!geoInput || !suggest) return;

  let timer = null;
  let seq = 0;

  const hide = () => { suggest.hidden = true; suggest.innerHTML = ''; };
  const showState = () => {
    const has = Boolean(latInput.value && lonInput.value);
    state.textContent = has ? `Точка задана: ${Number(latInput.value).toFixed(5)}, ${Number(lonInput.value).toFixed(5)}` : 'Пока без координат';
    clearBtn.hidden = !has;
  };

  clearBtn?.addEventListener('click', () => {
    latInput.value = '';
    lonInput.value = '';
    geoInput.value = '';
    showState();
  });

  geoInput.addEventListener('input', () => {
    clearTimeout(timer);
    const query = geoInput.value.trim();
    if (query.length < 3) { hide(); return; }

    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const items = await searchPlaces(query);
        if (mine !== seq) return;
        if (!items.length) { hide(); return; }

        suggest.innerHTML = items.map((item, i) => `
          <button type="button" data-i="${i}">${esc(item.name)}${item.short ? `<span class="sub">${esc(item.short)}</span>` : ''}</button>`).join('');
        suggest.hidden = false;

        suggest.querySelectorAll('button').forEach((btn) => {
          btn.addEventListener('click', () => {
            const item = items[Number(btn.dataset.i)];
            latInput.value = item.lat;
            lonInput.value = item.lon;
            geoInput.value = item.name;
            hide();
            showState();
          });
        });
      } catch {
        hide();
      }
    }, 350);
  });

  showState();
}

function openPlaceDetails(trip, placeId) {
  const place = (trip.places || []).find((p) => p.id === placeId);
  if (!place) return;

  const dates = tripDates(trip);
  const point = place.lat && place.lon ? { lat: place.lat, lon: place.lon, name: place.title } : null;
  const provider = state.settings.mapProvider || 'apple';

  const prompt = `Расскажи о месте «${place.title}»`
    + (place.comment ? ` (${place.comment.slice(0, 140)})` : '')
    + '. Где оно находится, стоит ли идти, сколько времени заложить, часы работы и как добраться.';

  const askQuery = encodeURIComponent(prompt);
  const titleQuery = encodeURIComponent(place.title);

  const searchQuery = encodeURIComponent(place.title);

  const assistants = [
    { id: 'alice', label: 'Алиса', href: `https://ya.ru/alice?alice_deeplink=${encodeURIComponent(JSON.stringify({ text: prompt }))}` },
    { id: 'deepseek', label: 'DeepSeek', href: `https://chat.deepseek.com/?q=${askQuery}` },
    { id: 'chatgpt', label: 'ChatGPT', href: `https://chatgpt.com/?q=${askQuery}` },
  ];

  const searchEngines = [
    { id: 'yandex-search', label: 'Яндекс', href: `https://yandex.ru/search/?text=${searchQuery}` },
    { id: 'google-search', label: 'Google', href: `https://www.google.com/search?q=${searchQuery}` },
  ];

  const imageProviders = [
    { id: 'bing', label: 'Bing', href: `https://www.bing.com/images/search?q=${titleQuery}` },
    { id: 'google', label: 'Google', href: `https://www.google.com/search?tbm=isch&q=${titleQuery}` },
    { id: 'yandex', label: 'Яндекс', href: `https://yandex.ru/images/search?text=${titleQuery}` },
  ];

  const savedImage = state.settings.imageProvider || 'bing';
  const photoUrl = imageProviders.find((p) => p.id === savedImage)?.href || imageProviders[0].href;

  openSheet({
    title: place.title,
    sub: place.comment ? '' : 'Без комментария',
    body: `
      ${place.comment ? `<p class="place-comment">${esc(place.comment)}</p>` : ''}
      <div class="field" style="margin-bottom:0">
        <label>Карты</label>
        <div class="map-providers">
          ${MAP_PROVIDERS.map((m) => `
            <a class="btn small ${m.id === provider ? 'primary' : ''}"
               href="${point ? mapUrl(point, place.title, m.id) : mapSearchUrl(place.title, m.id)}"
               target="_blank" rel="noopener">${esc(m.short || m.label)}</a>`).join('')}
        </div>
      </div>

      <div class="field" style="margin:14px 0 0">
        <label>Спросить у ассистента</label>
        <div class="assistant-grid">
          ${assistants.map((a) => `<a class="btn small" href="${a.href}" target="_blank" rel="noopener">${esc(a.label)}</a>`).join('')}
        </div>
      </div>

      <div class="field" style="margin:14px 0 0">
        <label>Поиск в сети</label>
        <div class="search-grid">
          ${searchEngines.map((s2) => `<a class="btn small" href="${s2.href}" target="_blank" rel="noopener">${esc(s2.label)}</a>`).join('')}
        </div>
      </div>

      <div class="field" style="margin:14px 0 0">
        <label>Фото места</label>
        <div class="row2">
          <select data-image-provider>
            ${imageProviders.map((p) => `<option value="${p.id}" ${p.id === savedImage ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
          </select>
          <a class="btn small" href="${photoUrl}" target="_blank" rel="noopener" data-photo>Открыть фото</a>
        </div>
      </div>
      <div class="field" style="margin-top:14px">
        <label>Добавить в план</label>
        <select name="day">
          ${dates.map((d) => `<option value="${esc(d)}">${esc(fmtDayShort(d))}</option>`).join('')}
        </select>
      </div>
      <button type="button" class="btn block" data-place-to-plan>Добавить в этот день</button>
      <button type="button" class="btn block" style="margin-top:8px" data-place-edit>Изменить</button>`,
    submitText: 'Закрыть',
    cancelText: null,
    onSubmit: () => {},
  });

  const sheet = document.querySelector('.sheet');
  const imageSelect = sheet?.querySelector('[data-image-provider]');
  imageSelect?.addEventListener('change', () => {
    state.settings.imageProvider = imageSelect.value;
    saveState(state);
    const link = sheet.querySelector('[data-photo]');
    const found = imageProviders.find((p) => p.id === imageSelect.value);
    if (link && found) link.href = found.href;
  });

  sheet?.querySelector('[data-place-to-plan]')?.addEventListener('click', () => {
    const day = sheet.querySelector('select[name="day"]').value;
    trip.activities.push({
      id: uid('act'),
      date: day,
      title: place.title,
      place: place.title,
      category: 'fun',
      ...(place.lat && place.lon ? { lat: place.lat, lon: place.lon } : {}),
    });
    place.visited = true;
    persist();
    closeSheet();
    toast('Добавлено в план');
  });

  sheet?.querySelector('[data-place-edit]')?.addEventListener('click', () => {
    closeSheet();
    openPlaceForm(trip, place);
  });
}

function emptyBlock(title, text) {
  return `<div class="empty"><div class="big">📭</div><h3>${esc(title)}</h3><p>${esc(text)}</p></div>`;
}

/* ---------- Действия ---------- */

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  const { tripId } = parseHash();
  const trip = tripId ? findTrip(tripId) : null;

  switch (action) {
    case 'back':
      go('#/');
      break;

    case 'open-trip':
      go(`#/trip/${el.dataset.id}/plan`);
      break;

    case 'new-trip':
      openTripForm(null);
      break;

    case 'edit-trip':
      openTripForm(trip);
      break;

    case 'trip-menu':
      openTripMenu(trip);
      break;

    case 'search-trip':
      if (trip) openSearch(trip);
      break;

    case 'import-places':
      document.querySelector('[data-places-file]')?.click();
      break;

    case 'places-map': {
      if (!trip) break;
      const points = (trip.places || [])
        .filter((p) => placeGroup(p) === placesGroup && p.lat && p.lon);
      const url = routePoints(points, state.settings.mapProvider || 'apple');
      if (url) window.open(url, '_blank', 'noopener');
      break;
    }

    case 'pick-place-group':
      placesGroup = el.dataset.group;
      placesQuery = '';
      render(true);
      break;

    case 'rename-place-group': {
      if (!trip || !placesGroup) break;
      const oldName = placesGroup;

      openSheet({
        title: 'Переименовать список',
        sub: `Сейчас: «${oldName}»`,
        body: `
          <div class="field">
            <label>Новое название</label>
            <input name="group" value="${esc(oldName)}" maxlength="60" required>
          </div>`,
        submitText: 'Сохранить',
        onSubmit: (data) => {
          const name = (formValues(data).group || '').trim();
          if (!name) return false;
          if (name === oldName) return true;

          const exists = (trip.places || []).some((p) => placeGroup(p) === name);
          if (exists) { toast('Список с таким названием уже есть', true); return false; }

          (trip.places || []).forEach((p) => {
            if (placeGroup(p) === oldName) p.group = name;
          });
          placesGroup = name;
          persist();
          toast(`Список «${name}» готов`);
        },
      });
      break;
    }

    case 'delete-place-group': {
      if (!trip || !placesGroup) break;
      if (!confirm(`Удалить список «${placesGroup}» вместе со всеми местами?`)) break;
      trip.places = (trip.places || []).filter((p) => placeGroup(p) !== placesGroup);
      placesGroup = '';
      placesQuery = '';
      persist();
      toast('Список удалён');
      break;
    }

    case 'add-place':
      if (trip) openPlaceForm(trip);
      break;

    case 'open-place':
      if (trip) openPlaceDetails(trip, el.dataset.id);
      break;

    case 'toggle-place': {
      if (!trip) break;
      const place = (trip.places || []).find((p) => p.id === el.dataset.id);
      if (!place) break;
      place.visited = !place.visited;
      el.closest('.place-item')?.classList.toggle('done', place.visited);
      const counter = document.querySelector('[data-places-count]');
      if (counter) {
        const total = (trip.places || []).length;
        const done = (trip.places || []).filter((p) => p.visited).length;
        counter.textContent = `Посещено ${done} из ${total}`;
      }
      saveQuiet();
      break;
    }

    case 'add-activity':
      if (trip) openActivityForm(trip, null, el.dataset.date);
      break;

    case 'edit-activity': {
      if (!trip) break;
      const act = (trip.activities || []).find((a) => a.id === el.dataset.id);
      if (act) openActivityForm(trip, act, el.dataset.date);
      break;
    }

    case 'add-expense':
      if (trip) openExpenseForm(trip, null);
      break;

    case 'edit-expense': {
      if (!trip) break;
      const exp = (trip.expenses || []).find((x) => x.id === el.dataset.id);
      if (exp) openExpenseForm(trip, exp);
      break;
    }

    case 'add-check':
      if (trip) openCheckForm(trip, el.dataset.person);
      break;

    case 'pick-person':
      activeTravelerId = el.dataset.id;
      render(true);
      break;

    case 'rename-person':
      if (trip) openRenamePerson(trip, el.dataset.id);
      break;

    case 'toggle-check': {
      if (!trip) break;
      const item = (trip.checklist || []).find((i) => i.id === el.dataset.id);
      if (item) {
        item.done = !item.done;
        persist(true);
      }
      break;
    }

    case 'del-check': {
      if (!trip) break;
      trip.checklist = (trip.checklist || []).filter((i) => i.id !== el.dataset.id);
      persist(true);
      break;
    }

    case 'settings':
      openSettings();
      break;

    case 'seed-demo':
      seedDemo();
      break;
  }
});

function saveQuiet() {
  markChanges();
  saveState(state);
  scheduleSync();
}

function persist(keepScroll = false) {
  markChanges();
  const ok = saveState(state);
  if (!ok) toast('Не удалось сохранить: хранилище недоступно', true);
  render(keepScroll);
  scheduleSync();
}

/* ---------- Импорт ---------- */

// Сливает поездки из файла с текущими: по id, иначе по названию.
// Ничего не удаляет и не трогает бюджет уже существующей поездки.
function importTrips(incoming) {
  let added = 0;
  let updated = 0;

  for (const inc of incoming.trips) {
    const target = state.trips.find((t) => t.id === inc.id)
      || state.trips.find((t) => t.title.trim().toLowerCase() === inc.title.trim().toLowerCase());

    if (!target) {
      state.trips.push(inc);
      added++;
      continue;
    }

    target.title = inc.title;
    target.start = inc.start;
    target.end = inc.end;
    if (inc.activities?.length) target.activities = inc.activities;
    if (inc.expenses?.length) target.expenses = inc.expenses;
    if (inc.checklist?.length && !target.checklist?.length) target.checklist = inc.checklist;
    if (!target.currency && inc.currency) target.currency = inc.currency;
    if (!target.budget && inc.budget) target.budget = inc.budget;
    updated++;
  }

  return { added, updated };
}

/* ---------- Синхронизация ---------- */

function syncReady() {
  return isConfigured() && Boolean(currentUser());
}

function scheduleSync() {
  if (!syncReady() || !navigator.onLine) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow({ silent: true }), 1200);
}

async function syncNow({ silent = true } = {}) {
  if (!isConfigured()) {
    if (!silent) toast('Ключи Supabase не заданы в config.js', true);
    return;
  }
  const user = currentUser();
  if (!user) {
    if (!silent) toast('Сначала войди в облако', true);
    return;
  }
  if (!navigator.onLine) {
    if (!silent) toast('Нет сети', true);
    return;
  }
  if (syncing) return;

  syncing = true;
  try {
    // Первый обмен — отправляем всё локальное.
    if (!state.lastSync) {
      for (const trip of state.trips) {
        if (!state.dirty.includes(trip.id)) state.dirty.push(trip.id);
      }
    }

    const sentIds = [...state.dirty];
    const sentDeleted = [...state.deletedIds];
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

    await pushRows(user.id, rows);

    // Снимаем с очереди только те поездки, которые не изменились за время запроса.
    // Иначе правка, сделанная во время синка, потеряется.
    state.dirty = state.dirty.filter((id) => {
      if (!snapshots.has(id)) return true;
      const trip = state.trips.find((t) => t.id === id);
      if (!trip) return true;
      return JSON.stringify(trip) !== snapshots.get(id);
    });
    state.deletedIds = state.deletedIds.filter((id) => !sentDeleted.includes(id));

    if (state.dirty.length) {
      setTimeout(() => syncNow({ silent: true }), 1500);
    }

    const remote = await pullRows(state.lastSync);
    const touched = mergeRows(state, remote);

    lastSyncError = '';
    saveState(state);
    initSignatures();
    if (touched.length) render(true);
    if (!silent) toast(rows.length ? 'Синхронизировано' : 'Всё актуально');
  } catch (err) {
    lastSyncError = err?.message || 'Ошибка синхронизации';
    if (!silent) toast(lastSyncError, true);
  } finally {
    syncing = false;
  }
}

function syncStatusText() {
  if (!isConfigured()) return 'Ключи не заданы';
  if (!currentUser()) return 'Не включена';
  if (lastSyncError) return lastSyncError;
  if (syncing) return 'Синхронизирую…';
  if (!state.lastSync) return 'Ещё не обменивались';
  const d = new Date(state.lastSync);
  const p = (n) => String(n).padStart(2, '0');
  return `Обновлено ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function openSync() {
  const configured = isConfigured();
  const user = currentUser();

  if (!configured) {
    openSheet({
      title: 'Облако',
      body: `
        <p class="small-note">Ключи Supabase не заданы. Открой <b>assets/config.js</b> и вставь адрес проекта и anon-ключ — приложение подключится к общей базе.</p>
        <p class="small-note" style="margin-top:12px">Пока всё работает локально на этом устройстве.</p>`,
      submitText: 'Понятно',
      cancelText: null,
      onSubmit: () => {},
    });
    return;
  }

  if (!user) {
    openSheet({
      title: 'Вход в облако',
      sub: 'Один аккаунт на Mac и iPhone',
      body: `
        <div class="field">
          <label>Почта</label>
          <input type="email" name="email" autocomplete="username" placeholder="you@example.com" required>
        </div>
        <div class="field">
          <label>Пароль</label>
          <input type="password" name="password" autocomplete="current-password" minlength="6" placeholder="Минимум 6 символов" required>
        </div>
        <button class="btn small" type="button" data-signup>Создать новый аккаунт</button>
        <p class="small-note" style="margin-top:10px">Пароль хранится только в Supabase. Поездки видны лишь тебе — доступ закрыт на уровне строк.</p>`,
      submitText: 'Войти',
      onSubmit: async (data) => {
        const { email, password } = formValues(data);
        if (!email || !password) { toast('Нужны почта и пароль', true); return false; }
        try {
          await signIn(email, password);
        } catch (err) {
          toast(err.message, true);
          return false;
        }
        closeSheet();
        toast('Вошел в облако');
        render(true);
        await syncNow({ silent: false });
      },
    });

    const sheet = document.querySelector('.sheet');
    sheet?.querySelector('[data-signup]')?.addEventListener('click', async () => {
      const form = sheet.querySelector('form');
      const { email, password } = formValues(new FormData(form));
      if (!email || !password) { toast('Нужны почта и пароль', true); return; }
      try {
        const res = await signUp(email, password);
        closeSheet();
        if (res.needsConfirm) {
          toast('Аккаунт создан. Подтверди почту и войди');
        } else {
          toast('Аккаунт создан, вошел');
          render(true);
          await syncNow({ silent: false });
        }
      } catch (err) {
        toast(err.message, true);
      }
    });
    return;
  }

  openSheet({
    title: 'Облако',
    sub: user.email,
    body: `
      <div class="card" style="margin-bottom:14px">
        <div class="row-between">
          <span class="tiny muted">Статус</span>
          <b class="tiny">${esc(syncStatusText())}</b>
        </div>
      </div>
      <p class="small-note">Правки сохраняются на устройстве сразу, в облако уходят через пару секунд после изменения. На другом устройстве появятся при открытии приложения.</p>`,
    submitText: 'Готово',
    cancelText: null,
    onSubmit: () => {},
  });

  const sheet = document.querySelector('.sheet');
  const body = sheet?.querySelector('form');
  if (body) {
    const extra = document.createElement('div');
    extra.className = 'gap';
    extra.style.marginTop = '14px';
    extra.innerHTML = `
      <button class="btn" type="button" data-sync-now>Синхронизировать сейчас</button>
      <button class="btn danger" type="button" data-signout>Выйти из облака</button>`;
    body.insertBefore(extra, body.querySelector('.actions'));

    extra.querySelector('[data-sync-now]').addEventListener('click', async () => {
      closeSheet();
      await syncNow({ silent: false });
      openSync();
    });

    extra.querySelector('[data-signout]').addEventListener('click', async () => {
      if (!confirm('Выйти из облака? Данные останутся на устройстве.')) return;
      await signOut();
      closeSheet();
      toast('Вышел из облака');
      render(true);
    });
  }
}

/* ---------- Формы ---------- */

function timezoneOptions(selected) {
  let zones = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = ['Europe/Moscow', 'Asia/Shanghai', 'Asia/Bangkok', 'Europe/Istanbul'];
  }
  return zones
    .map((zone) => `<option value="${zone}" ${zone === selected ? 'selected' : ''}>${zone}</option>`)
    .join('');
}

/* Поля даты и времени: рисуем свой текст и иконку, а нативный input лежит
   прозрачным слоем сверху и открывает системный выбор. Вёрстка не зависит
   от внутренних размеров WebKit-виджета. */
const DT_CAL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M8 3v4M16 3v4M3 10h18"/></svg>';
const DT_CLOCK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>';

function fmtDayInput(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : (iso || '');
}

function dtPlaceholder(type) {
  return type === 'date' ? 'дд.мм.гггг' : '--:--';
}

function dtField({ type, name, value = '', min = '', max = '', required = false, label = '' }) {
  const v = value || '';
  const shown = v ? (type === 'date' ? fmtDayInput(v) : v) : dtPlaceholder(type);
  const attrs = [
    required ? 'required' : '',
    min ? `min="${esc(min)}"` : '',
    max ? `max="${esc(max)}"` : '',
    `aria-label="${esc(label || (type === 'date' ? 'Дата' : 'Время'))}"`,
  ].filter(Boolean).join(' ');
  return `<div class="dtf">
    <span class="dtf-val${v ? '' : ' empty'}" data-dtf-val>${esc(shown)}</span>
    <span class="dtf-ico">${type === 'date' ? DT_CAL_ICON : DT_CLOCK_ICON}</span>
    <input class="dtf-input" type="${type}" name="${esc(name)}" value="${esc(v)}" ${attrs}>
  </div>`;
}

function syncDtField(input) {
  const box = input.closest('.dtf');
  if (!box) return;
  const out = box.querySelector('[data-dtf-val]');
  if (!out) return;
  const v = input.value || '';
  out.textContent = v ? (input.type === 'date' ? fmtDayInput(v) : v) : dtPlaceholder(input.type);
  out.classList.toggle('empty', !v);
}

function detailFields(category, details = {}) {
  const d = details || {};
  const wrap = (inner) => `<div class="detail-fields">${inner}</div>`;

  if (category === 'flight') {
    return wrap(`
      <div class="field">
        <label>Номер рейса</label>
        <input name="d_flightNo" value="${esc(d.flightNo || '')}" placeholder="SU 1234" maxlength="20">
      </div>
      <div class="row2">
        <div class="field">
          <label>Вылет</label>
          ${dtField({ type: 'time', name: 'd_depTime', value: d.depTime, label: 'Время вылета' })}
        </div>
        <div class="field">
          <label>Прилёт</label>
          ${dtField({ type: 'time', name: 'd_arrTime', value: d.arrTime, label: 'Время прилёта' })}
        </div>
      </div>`);
  }

  if (category === 'train') {
    return wrap(`
      <div class="field">
        <label>Поезд</label>
        <input name="d_trainNo" value="${esc(d.trainNo || '')}" placeholder="020А" maxlength="20">
      </div>
      <div class="row2">
        <div class="field">
          <label>Вагон</label>
          <input name="d_car" value="${esc(d.car || '')}" placeholder="5" maxlength="10">
        </div>
        <div class="field">
          <label>Место</label>
          <input name="d_seat" value="${esc(d.seat || '')}" placeholder="12, 13" maxlength="20">
        </div>
      </div>
      <div class="row2">
        <div class="field">
          <label>Отправление</label>
          ${dtField({ type: 'time', name: 'd_depTime', value: d.depTime, label: 'Время отправления' })}
        </div>
        <div class="field">
          <label>Прибытие</label>
          ${dtField({ type: 'time', name: 'd_arrTime', value: d.arrTime, label: 'Время прибытия' })}
        </div>
      </div>`);
  }

  if (category === 'stay') {
    return wrap(`
      <div class="row2">
        <div class="field">
          <label>Заезд</label>
          ${dtField({ type: 'date', name: 'd_checkIn', value: d.checkIn, label: 'Дата заезда' })}
        </div>
        <div class="field">
          <label>Выезд</label>
          ${dtField({ type: 'date', name: 'd_checkOut', value: d.checkOut, label: 'Дата выезда' })}
        </div>
      </div>
      <p class="small-note" style="margin:-6px 0 0">Отель появится в каждом дне с заезда по выезд.</p>`);
  }

  return '';
}

function collectDetails(values) {
  const out = {};
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith('d_')) continue;
    const trimmed = typeof value === 'string' ? value.trim() : value;
    if (trimmed) out[key.slice(2)] = trimmed;
  }
  return out;
}

function timeRange(details) {
  const d = details || {};
  if (!d.depTime && !d.arrTime) return '';
  return [d.depTime || '—', d.arrTime || '—'].join(' → ');
}

function summaryFor(category, details) {
  const d = details || {};
  const range = timeRange(d);

  if (category === 'flight') {
    return [d.flightNo && `рейс ${d.flightNo}`, range].filter(Boolean).join(' · ');
  }

  if (category === 'train') {
    const seats = [d.trainNo && `поезд ${d.trainNo}`, d.car && `вагон ${d.car}`, d.seat && `место ${d.seat}`]
      .filter(Boolean).join(', ');
    return [seats, range].filter(Boolean).join(' · ');
  }

  if (category === 'stay' && d.checkIn && d.checkOut) {
    return `${fmtDayShort(d.checkIn)} — ${fmtDayShort(d.checkOut)}`;
  }

  return '';
}

function detailsSummary(expense) {
  return summaryFor(expense.category, expense.details);
}

function bindDetails(sheet) {
  const category = sheet.querySelector('select[name="category"]');
  const slot = sheet.querySelector('[data-detail-slot]');
  if (!category || !slot) return;

  category.addEventListener('change', () => {
    const details = collectDetails(formValues(sheet.querySelector('form')));
    slot.innerHTML = detailFields(category.value, details);
  });
}

function currencyOptions(selected) {
  return CURRENCIES
    .map((c) => `<option value="${c.code}" ${c.code === selected ? 'selected' : ''}>${esc(c.short || c.label)}</option>`)
    .join('');
}

function categoryOptions(selected) {
  return CATEGORIES
    .filter((c) => c.core || c.id === selected)
    .map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${c.emoji} ${esc(c.label)}</option>`)
    .join('');
}

// Расход из формы пункта плана: сумма, валюта и категория живут в «Деньгах».
function expenseRate(currency, baseCurrency, date) {
  const custom = Number(state.settings.customRates?.[currency]);
  if (rateMode() === 'custom' && custom > 0) return custom;
  const historical = rateOnDate(state, date, currency, baseCurrency);
  return historical ?? (toBase(1, currency, baseCurrency, state.settings.rates) || 1);
}

function expenseFromForm(trip, { activityId, title, amount, currency, category, comment, date, details, attachments }) {
  const rate = expenseRate(currency, trip.currency, date);
  const historical = rateOnDate(state, date, currency, trip.currency);
  const source = (rateMode() === 'custom' && Number(state.settings.customRates?.[currency]) > 0)
    ? 'custom'
    : (historical ? 'history' : 'cb');
  return {
    id: uid('exp'),
    activityId,
    date,
    title,
    amount,
    currency,
    category,
    comment: comment || '',
    ...(details && Object.keys(details).length ? { details } : {}),
    base: Math.round(amount * rate * 100) / 100,
    createdAt: new Date().toISOString(),
  };
}

function openTripForm(trip) {
  const isNew = !trip;
  const t = trip || {
    title: '',
    start: todayIso(),
    end: todayIso(),
    currency: state.settings.baseCurrency || 'RUB',
    budget: '',
  };

  const body = `
    <div class="field">
      <label>Название</label>
      <input name="title" value="${esc(t.title)}" placeholder="Например, Стамбул на майские" maxlength="80" required>
    </div>
    <div class="field">
      <label>Даты</label>
      <div class="row2">
        ${dtField({ type: 'date', name: 'start', value: t.start, required: true, label: 'Дата начала поездки' })}
        ${dtField({ type: 'date', name: 'end', value: t.end, required: true, label: 'Дата окончания поездки' })}
      </div>
    </div>
    <div class="field">
      <label>Заметка</label>
      <textarea name="note" placeholder="Коды броней, адреса, явки — всё, что не хочется искать" maxlength="2000">${esc(t.note || '')}</textarea>
    </div>
    <div class="field">
      <label>Часовой пояс поездки</label>
      <select name="timezone">
        <option value="">Локальное время устройства</option>
        ${timezoneOptions(t.timezone)}
      </select>
      <p class="small-note" style="margin-top:8px">Нужен для календаря: событие встанет по времени места, а не телефона.</p>
    </div>
    <div class="field">
      <label>Бюджет</label>
      <div class="row2">
        <input type="number" name="budget" inputmode="decimal" min="0" step="100" value="${t.budget || ''}" placeholder="Сколько всего">
        <select name="currency">${currencyOptions(t.currency)}</select>
      </div>
      <p class="small-note" style="margin-top:8px">Валюта поездки — в ней считается бюджет. Траты в других валютах пересчитаю по курсу.</p>
    </div>`;

  openSheet({
    title: isNew ? 'Новая поездка' : 'Изменить поездку',
    body,
    submitText: isNew ? 'Создать' : 'Сохранить',
    dangerText: isNew ? '' : 'Удалить',
    onSubmit: (data) => {
      const v = formValues(data);
      if (!v.title) { toast('Название не пустое', true); return false; }
      if (!v.start || !v.end) { toast('Нужны обе даты', true); return false; }
      if (v.end < v.start) { toast('Дата конца раньше начала', true); return false; }

      if (isNew) {
        const created = newTrip({
          title: v.title,
          start: v.start,
          end: v.end,
          currency: v.currency,
          budget: v.budget,
        });
        state.trips.push(created);
        persist();
        go(`#/trip/${created.id}/plan`);
        toast('Поездка создана');
      } else {
        const oldCurrency = trip.currency;
        trip.title = v.title;
        trip.start = v.start;
        trip.end = v.end;
        trip.currency = v.currency;
        trip.budget = Number(v.budget) || 0;
        trip.note = v.note || '';
        trip.timezone = v.timezone || '';

        // Валюта поездки сменилась — пересчитываем записанные траты в новую базу.
        if (oldCurrency !== v.currency) {
          for (const exp of trip.expenses || []) {
            exp.base = Math.round(exp.amount * toBase(1, exp.currency, v.currency, state.settings.rates) * 100) / 100;
          }
        }

        persist(true);
        toast('Сохранено');
      }
    },
    onDanger: () => {
      const answer = prompt(`Удалить поездку «${trip.title}»?\nДля подтверждения введи её название.`);
      if ((answer || '').trim().toLowerCase() !== trip.title.trim().toLowerCase()) {
        toast('Удаление отменено');
        return;
      }

      for (const activity of trip.activities || []) {
        (activity.attachments || []).forEach((file) => deleteAttachment(file.path));
      }
      state.trips = state.trips.filter((x) => x.id !== trip.id);
      persist();
      go('#/');
      toast('Поездка удалена');
    },
  });
}

function openSearch(trip) {
  openSheet({
    title: 'Поиск по поездке',
    body: `
      <div class="field">
        <input name="q" placeholder="Пункт плана, место, расход" autocomplete="off">
      </div>
      <div class="search-results"><p class="tiny muted">Начни вводить</p></div>`,
    submitText: 'Закрыть',
    cancelText: null,
    onSubmit: () => {},
  });

  const sheet = document.querySelector('.sheet');
  const input = sheet?.querySelector('input[name="q"]');
  const results = sheet?.querySelector('.search-results');
  if (!input || !results) return;

  const renderResults = (query) => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) {
      results.innerHTML = '<p class="tiny muted">Начни вводить</p>';
      return;
    }

    const acts = (trip.activities || []).filter((a) => `${a.title} ${a.place || ''}`.toLowerCase().includes(q));
    const exps = (trip.expenses || []).filter((e) => `${e.title} ${e.category}`.toLowerCase().includes(q));

    const rows = [
      ...acts.map((a) => `
        <button type="button" class="search-row" data-kind="activity" data-id="${esc(a.id)}">
          <span class="sr-title">${esc(a.title)}</span>
          <span class="sr-meta">${esc(fmtDayShort(a.date))}${a.place ? ' · ' + esc(a.place) : ''}</span>
        </button>`),
      ...exps.map((e) => `
        <button type="button" class="search-row" data-kind="expense" data-id="${esc(e.id)}">
          <span class="sr-title">${esc(e.title || 'Расход')}</span>
          <span class="sr-meta">${esc(fmtDayShort(e.date))} · ${esc(money(e.base, trip.currency))}</span>
        </button>`),
    ];

    results.innerHTML = rows.length
      ? rows.join('')
      : '<p class="tiny muted">Ничего не нашлось</p>';

    results.querySelectorAll('.search-row').forEach((row) => {
      row.addEventListener('click', () => {
        closeSheet();
        if (row.dataset.kind === 'activity') {
          const act = (trip.activities || []).find((a) => a.id === row.dataset.id);
          if (act) openActivityForm(trip, act, act.date);
        } else {
          const exp = (trip.expenses || []).find((e) => e.id === row.dataset.id);
          if (exp) openExpenseForm(trip, exp);
        }
      });
    });
  };

  input.addEventListener('input', () => renderResults(input.value));
  setTimeout(() => input.focus({ preventScroll: true }), 150);
}

function openTripMenu(trip) {
  openSheet({
    title: trip.title,
    sub: fmtRange(trip.start, trip.end),
    body: `
      <div class="gap">
        <button class="btn block" type="button" data-menu="edit">Изменить поездку</button>
        <button class="btn block" type="button" data-menu="note">Заметка к поездке</button>
        <button class="btn block" type="button" data-menu="ics">Экспорт поездки в календарь</button>
        <button class="btn block" type="button" data-menu="print">Печать маршрута</button>
        <button class="btn block" type="button" data-menu="settings">Настройки и курсы</button>
      </div>
      <p class="small-note" style="margin-top:14px">${esc(ratesLine(state))}</p>`,
    submitText: 'Готово',
    cancelText: null,
    onSubmit: () => {},
  });

  const sheet = document.querySelector('.sheet');
  if (!sheet) return;
  sheet.querySelector('[data-menu="edit"]').addEventListener('click', () => { closeSheet(); openTripForm(trip); });
  sheet.querySelector('[data-menu="note"]').addEventListener('click', () => { closeSheet(); openNoteForm(trip); });

  sheet.querySelector('[data-menu="print"]').addEventListener('click', () => {
    closeSheet();
    printTrip(trip);
  });

  sheet.querySelector('[data-menu="ics"]').addEventListener('click', async () => {
    const content = buildTripIcs(trip);
    if (!content) { toast('В поездке нет пунктов плана', true); return; }
    closeSheet();
    try {
      const how = await deliverIcs(`marshrut-${safeFileName(trip.title)}.ics`, content);
      toast(how === 'shared' ? 'Выбери «Календарь»' : 'Файл сохранён — открой его из «Файлов»');
    } catch {
      toast('Не удалось отдать файл', true);
    }
  });
  sheet.querySelector('[data-menu="settings"]').addEventListener('click', () => { closeSheet(); openSettings(); });
}

function buildPrintHtml(trip) {
  const totals = tripTotals(trip, state.settings.rates);
  const dates = tripDates(trip);
  const stays = collectStays(trip);
  const stayActivityIds = new Set(stays.map((e) => e.activityId).filter(Boolean));

  const sections = dates.map((date, index) => {
    const items = (trip.activities || [])
      .filter((a) => a.date === date && !stayActivityIds.has(a.id))
      .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));

    const expensesByActivity = new Map(
      (trip.expenses || []).filter((e) => e.activityId).map((e) => [e.activityId, e])
    );

    const rows = [
      ...stays.filter((s) => s.checkIn <= date && date < s.checkOut).map((stay) => `<div class="stay">🏨 ${esc(stay.title)} — до ${esc(fmtDayShort(stay.checkOut))}</div>`),
      ...items.map((a) => {
        const exp = (trip.expenses || []).find((e) => e.activityId === a.id);
        const extra = summaryFor(a.category || exp?.category, a.details || exp?.details);
        return `<div class="item"><span class="time">${esc(a.time || '')}</span><span><b>${esc(a.title)}</b>${a.place ? `<br><small>${esc(a.place)}</small>` : ''}${extra ? `<br><small>${esc(extra)}</small>` : ''}</span></div>`;
      }),
    ].join('');

    return `<section><h2>День ${index + 1} · ${esc(fmtDayLong(date))}</h2>${rows || '<p class="empty">Свободный день</p>'}</section>`;
  }).join('');

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(trip.title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; margin: 28px; line-height: 1.45; }
  h1 { font-size: 24px; margin: 0 0 4px; }
  .sub { color: #666; margin: 0 0 18px; font-size: 13px; }
  .note { background: #f4f4f4; border-radius: 10px; padding: 12px 14px; white-space: pre-wrap; font-size: 13px; margin-bottom: 18px; }
  section { break-inside: avoid; margin-bottom: 16px; }
  h2 { font-size: 15px; margin: 0 0 6px; border-bottom: 1px solid #ddd; padding-bottom: 4px; }
  .item { display: flex; gap: 12px; padding: 5px 0; }
  .item .time { flex: 0 0 52px; color: #666; font-variant-numeric: tabular-nums; }
  .stay { background: #f7f0e0; border-left: 3px solid #c98a1a; padding: 6px 10px; margin: 4px 0; border-radius: 6px; font-size: 13px; }
  .empty { color: #888; font-size: 13px; margin: 4px 0; }
  @media print { body { margin: 12mm; } }
</style></head><body>
<h1>${esc(trip.title)}</h1>
<p class="sub">${esc(fmtRange(trip.start, trip.end))} · ${dates.length} ${plural(dates.length, 'день', 'дня', 'дней')} · потрачено ${esc(money(totals.spent, trip.currency))}</p>
${trip.note ? `<div class="note">${esc(trip.note)}</div>` : ''}
${sections}
</body></html>`;
}

function printTrip(trip) {
  const html = buildPrintHtml(trip);
  const filename = `marshrut-${safeFileName(trip.title)}.html`;

  const download = () => {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('Файл сохранён — открой его из «Файлов»');
  };

  const file = new File([html], filename, { type: 'text/html' });
  const canShare = Boolean(navigator.canShare?.({ files: [file] }));

  openSheet({
    title: 'Маршрут готов',
    sub: 'Файл со всеми днями и пунктами',
    body: `
      <div class="gap">
        ${canShare ? '<button type="button" class="btn block" data-route-share>Поделиться файлом</button>' : ''}
        <button type="button" class="btn block" data-route-download>Скачать файл</button>
      </div>
      <p class="small-note" style="margin-top:12px">В файле — весь маршрут по дням. Чтобы получить PDF: открой файл, нажми «Поделиться» → «Печать» → в окне печати сохрани в PDF.</p>`,
    submitText: 'Закрыть',
    cancelText: null,
    onSubmit: () => {},
  });

  const sheet = document.querySelector('.sheet');
  sheet?.querySelector('[data-route-share]')?.addEventListener('click', async () => {
    try {
      await navigator.share({ files: [file], title: filename });
      closeSheet();
    } catch {}
  });
  sheet?.querySelector('[data-route-download]')?.addEventListener('click', () => {
    closeSheet();
    download();
  });
}

function openNoteForm(trip) {
  openSheet({
    title: 'Заметка к поездке',
    sub: 'Коды броней, адреса, явки',
    body: `
      <div class="field">
        <textarea name="note" placeholder="Например: отель Wyndham, бронь 123456, ресепшн до 22:00" maxlength="2000">${esc(trip.note || '')}</textarea>
      </div>`,
    submitText: 'Сохранить',
    onSubmit: (data) => {
      const v = formValues(data);
      trip.note = v.note || '';
      persist(true);
      toast('Заметка сохранена');
    },
  });
}

function openActivityForm(trip, act, date) {
  const isNew = !act;
  const a = act || { title: '', place: '', time: '', cost: '', currency: trip.currency };

  const linkedExpense = act ? (trip.expenses || []).find((e) => e.activityId === act.id) : null;
  const files = [...(a.attachments || [])];
  const uploadedNow = [];
  const toDelete = [];

  const body = `
    <div class="field">
      <label>Что делаем</label>
      <input name="title" value="${esc(a.title)}" placeholder="Музей, ужин, переезд" maxlength="100" required>
    </div>
    <div class="field place-field">
      <label>Место</label>
      <input name="place" value="${esc(a.place || '')}" placeholder="Начни вводить: Айя-София, отель, адрес" maxlength="120" autocomplete="off">
      <input type="hidden" name="lat" value="${a.lat ?? ''}">
      <input type="hidden" name="lon" value="${a.lon ?? ''}">
      <div class="suggest" hidden></div>
      <div class="place-actions" hidden></div>
    </div>
    <div class="field">
      <label>Дата и время</label>
      <div class="row2">
        ${dtField({ type: 'date', name: 'date', value: act?.date || date, min: trip.start, max: trip.end, required: true, label: 'Дата' })}
        ${dtField({ type: 'time', name: 'time', value: a.time || '', label: 'Время' })}
      </div>
      <button type="button" class="btn block" style="margin-top:8px" data-ics>Добавить в календарь</button>
    </div>
    <div class="field">
      <label>Сумма (факт)</label>
      <div class="row2">
        <input type="number" name="amount" inputmode="decimal" min="0" step="1" value="${linkedExpense?.amount ?? ''}" placeholder="0">
        <select name="currency">${currencyOptions(linkedExpense?.currency || trip.currency)}</select>
      </div>
    </div>
    <div class="field">
      <label>Категория расхода</label>
      <select name="category">${categoryOptions(linkedExpense?.category || a.category || 'fun')}</select>
      <div class="other-comment ${(linkedExpense?.category || a.category) === 'other' ? '' : 'hidden'}">
        <input name="comment" placeholder="Уточнение для «Другого»" maxlength="80" value="${esc(linkedExpense?.comment || '')}">
      </div>
    </div>
    <div data-detail-slot>${detailFields(linkedExpense?.category || a.category || 'fun', linkedExpense?.details || a.details)}</div>
    <p class="small-note" style="margin:-4px 0 14px">Сумма сразу уходит в «Деньги» — отдельно вносить не нужно.</p>
    <div class="field">
      <label>Файлы</label>
      <div class="attach-list"></div>
      <button type="button" class="btn small" data-attach ${canAttach() ? '' : 'disabled'}>＋ Прикрепить файл</button>
      <input type="file" class="hidden" multiple accept="${ACCEPT_FILES}">
      <p class="small-note">Билеты, ваучеры, брони — PDF и фото до 10 МБ. ${canAttach() ? 'Хранятся в облаке, видны на всех устройствах.' : 'Сначала войди в облако.'}</p>
    </div>
  `;

  openSheet({
    title: isNew ? 'Новый пункт плана' : 'Изменить пункт',
    sub: isNew ? fmtDayLong(date) : fmtDayLong(a.date),
    body,
    submitText: isNew ? 'Добавить' : 'Сохранить',
    dangerText: isNew ? '' : 'Удалить',
    onSubmit: (data) => {
      const v = formValues(data);
      if (!v.title) { toast('Нужно название', true); return false; }

      const coords = (v.lat && v.lon) ? { lat: Number(v.lat), lon: Number(v.lon) } : {};
      const attachments = files.length ? files : undefined;
      const amount = Number(v.amount) || 0;
      const category = v.category || 'other';
      const comment = v.comment || '';
      const details = collectDetails(v);
      const chosenDate = v.date || date;

      // Синхронизация могла обновить поездку, пока форма была открыта: берём актуальные объекты.
      const liveTrip = findTrip(trip.id) || trip;
      const liveAct = act ? (liveTrip.activities || []).find((x) => x.id === act.id) || act : null;

      if (isNew) {
        const activity = {
          id: uid('act'),
          date: chosenDate,
          title: v.title,
          place: v.place,
          time: details.depTime || v.time || '',
          category,
          ...(Object.keys(details).length ? { details } : {}),
          ...coords,
          ...(attachments ? { attachments } : {}),
        };

        if (amount > 0) {
          const expense = expenseFromForm(trip, {
            activityId: activity.id, title: v.title, amount, currency: v.currency, category, comment, date: chosenDate, details,
          });
          liveTrip.expenses.push(expense);
          activity.expenseId = expense.id;
        }

        liveTrip.activities.push(activity);
        persist(true);
        toDelete.forEach((path) => deleteAttachment(path));
        toast(amount > 0 ? 'Пункт и расход добавлены' : 'Добавлено в план');
      } else {
        liveAct.date = chosenDate;
        liveAct.title = v.title;
        liveAct.place = v.place;
        liveAct.time = details.depTime || v.time || '';
        liveAct.category = category;
        if (Object.keys(details).length) liveAct.details = details;
        else delete liveAct.details;
        if (coords.lat) { liveAct.lat = coords.lat; liveAct.lon = coords.lon; }
        else { delete liveAct.lat; delete liveAct.lon; }
        if (attachments) liveAct.attachments = attachments;
        else delete liveAct.attachments;

        const existing = (liveTrip.expenses || []).find((e) => e.activityId === liveAct.id);

        if (amount > 0) {
          if (existing) {
            Object.assign(existing, {
              date: chosenDate, title: v.title, amount, currency: v.currency, category, comment,
              base: Math.round(amount * expenseRate(v.currency, trip.currency, chosenDate) * 100) / 100,
            });
            if (Object.keys(details).length) existing.details = details;
            else delete existing.details;
          } else {
            const expense = expenseFromForm(trip, {
              activityId: liveAct.id, title: v.title, amount, currency: v.currency, category, comment, date: liveAct.date, details,
            });
            liveTrip.expenses.push(expense);
            liveAct.expenseId = expense.id;
          }
        } else if (existing) {
          liveTrip.expenses = liveTrip.expenses.filter((e) => e.id !== existing.id);
          delete liveAct.expenseId;
        }

        persist(true);
        toDelete.forEach((path) => deleteAttachment(path));
        toast('Сохранено');
      }
    },
    onDanger: () => {
      const liveTrip = findTrip(trip.id) || trip;
      const target = (liveTrip.activities || []).find((x) => x.id === act.id) || act;
      (target.attachments || []).forEach((file) => deleteAttachment(file.path));
      liveTrip.expenses = (liveTrip.expenses || []).filter((e) => e.activityId !== target.id);
      liveTrip.activities = liveTrip.activities.filter((x) => x.id !== target.id);
      persist(true);
      toast('Удалено');
    },
    onCancel: () => {
      // файлы, загруженные в этой форме, но не сохранённые, убираем из бакета
      uploadedNow.forEach((path) => deleteAttachment(path));
    },
  });

  const sheet = document.querySelector('.sheet');
  if (!sheet) return;

  bindDetails(sheet);

  const placeInput = sheet.querySelector('input[name="place"]');
  const latInput = sheet.querySelector('input[name="lat"]');
  const lonInput = sheet.querySelector('input[name="lon"]');
  const titleInput = sheet.querySelector('input[name="title"]');
  const suggest = sheet.querySelector('.suggest');
  if (!placeInput || !suggest) return;

  let timer = null;
  let seq = 0;

  const hideSuggest = () => {
    suggest.hidden = true;
    suggest.innerHTML = '';
  };

  const showSuggest = (items) => {
    if (!items.length) { hideSuggest(); return; }

    suggest.innerHTML = items.map((place, i) => `
      <button type="button" data-i="${i}">
        <span class="n">${esc(place.name)}</span>
        <span class="a">${esc(place.detail || '')}</span>
      </button>`).join('')
      + '<div class="credit">Данные OpenStreetMap</div>';
    suggest.hidden = false;

    suggest.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const place = items[Number(btn.dataset.i)];
        placeInput.value = place.short;
        latInput.value = place.lat;
        lonInput.value = place.lon;
        if (!titleInput.value.trim()) titleInput.value = place.name;
        renderPlaceActions(place);
        hideSuggest();
      });
    });
  };

  const actionsBox = sheet.querySelector('.place-actions');

  const renderPlaceActions = (place) => {
    if (!actionsBox) return;
    if (!place || !Number.isFinite(Number(place.lat))) {
      actionsBox.hidden = true;
      actionsBox.innerHTML = '';
      return;
    }
    const preferred = state.settings.mapProvider || 'apple';

    actionsBox.hidden = false;
    actionsBox.innerHTML = `
      <div class="map-providers">
        ${MAP_PROVIDERS.map((m) => `
          <a class="btn small ${m.id === preferred ? 'primary' : ''}"
             href="${routeUrl(place, 'walk', m.id)}"
             target="_blank" rel="noopener">${esc(m.short || m.label)}</a>`).join('')}
      </div>
      <a class="map-link" href="${mapUrl(place, place.short || place.name || '', preferred)}" target="_blank" rel="noopener">Показать на карте</a>`;
  };

  if (a.lat && a.lon) {
    renderPlaceActions({ lat: a.lat, lon: a.lon, short: a.place, name: a.title });
  }

  placeInput.addEventListener('input', () => {
    latInput.value = '';
    lonInput.value = '';
    renderPlaceActions(null);
    clearTimeout(timer);

    const query = placeInput.value.trim();
    if (query.length < 3) { hideSuggest(); return; }

    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const items = await searchPlaces(query);
        if (mine !== seq) return;
        showSuggest(items);
      } catch {
        hideSuggest();
      }
    }, 400);
  });

  // Скрываем подсказки при переходе к другому полю, а не по blur:
  // blur срабатывает и когда openSheet сам ставит фокус, и съедает только что загруженный список.
  sheet.querySelectorAll('input, select, textarea').forEach((el) => {
    if (el === placeInput) return;
    el.addEventListener('focus', hideSuggest);
  });

  const categorySelect = sheet.querySelector('select[name="category"]');
  const commentBox = sheet.querySelector('.other-comment');
  categorySelect?.addEventListener('change', () => {
    commentBox?.classList.toggle('hidden', categorySelect.value !== 'other');
  });

  /* ----- календарь ----- */

  const icsBtn = sheet.querySelector('[data-ics]');
  if (icsBtn) {
    icsBtn.addEventListener('click', async () => {
      const values = formValues(sheet.querySelector('form'));
      if (!values.title) { toast('Сначала название', true); return; }

      const activity = {
        id: act?.id || 'new',
        date: act?.date || date,
        time: values.time,
        title: values.title,
        place: values.place,
        lat: Number(values.lat) || undefined,
        lon: Number(values.lon) || undefined,
      };

      try {
        const how = await deliverIcs(`${safeFileName(activity.title)}.ics`, buildEventIcs(activity, trip));
        toast(how === 'shared' ? 'Выбери «Календарь»' : 'Файл сохранён — открой его из «Файлов»');
      } catch {
        toast('Не удалось отдать файл', true);
      }
    });
  }

  bindAttachments(sheet, files, uploadedNow, toDelete);
}

function bindAttachments(sheet, files, uploadedNow, toDelete = []) {

  const attachList = sheet.querySelector('.attach-list');
  const attachBtn = sheet.querySelector('[data-attach]');
  const fileInput = sheet.querySelector('input[type="file"]');

  const renderFiles = () => {
    if (!attachList) return;

    if (!files.length) {
      attachList.innerHTML = '<p class="tiny muted" style="margin:0 0 4px">Пока ничего не прикреплено</p>';
      return;
    }

    attachList.innerHTML = files.map((f, i) => `
      <div class="attach">
        <span class="ic">${fileIcon(f.type, f.name)}</span>
        <span class="nm">${esc(f.name)}<span class="sz">${formatSize(f.size)}</span></span>
        <button type="button" class="link" data-open="${i}">Открыть</button>
        <button type="button" class="link del" data-del="${i}" aria-label="Убрать">✕</button>
      </div>`).join('');

    attachList.querySelectorAll('[data-open]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await openAttachment(files[Number(btn.dataset.open)].path);
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    attachList.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dropped = files.splice(Number(btn.dataset.del), 1)[0];
        if (!dropped) { renderFiles(); return; }

        const fresh = uploadedNow.indexOf(dropped.path);
        if (fresh >= 0) {
          // Файл загружен в этой форме и ещё ни к чему не привязан — можно удалять сразу.
          uploadedNow.splice(fresh, 1);
          deleteAttachment(dropped.path);
        } else {
          // Лежит в сохранённом пункте: удалим с сервера только после «Сохранить».
          toDelete.push(dropped.path);
        }
        renderFiles();
      });
    });
  };

  renderFiles();

  if (attachBtn && fileInput) {
    attachBtn.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', async () => {
      const chosen = [...fileInput.files];
      fileInput.value = '';
      if (!chosen.length) return;

      const label = attachBtn.textContent;
      attachBtn.disabled = true;
      attachBtn.textContent = 'Загружаю…';

      for (const file of chosen) {
        try {
          const meta = await uploadAttachment(file);
          files.push(meta);
          uploadedNow.push(meta.path);
          renderFiles();
        } catch (err) {
          toast(err.message, true);
        }
      }

      attachBtn.disabled = false;
      attachBtn.textContent = label;
    });
  }
}

function openExpenseForm(trip, exp, preset = {}) {
  const isNew = !exp;
  const today = todayIso();
  const defaultDate = today >= trip.start && today <= trip.end ? today : trip.start;

  const e = exp || {
    title: preset.title || '',
    amount: preset.amount ?? '',
    currency: preset.currency || trip.currency,
    category: preset.category || 'food',
    date: preset.date || defaultDate,
  };

  const files = [...(e.attachments || [])];
  const uploadedNow = [];
  const toDelete = [];

  const body = `
    <div class="field">
      <label>На что</label>
      <input name="title" value="${esc(e.title)}" placeholder="Ужин, такси, билет" maxlength="100">
    </div>
    <div class="field">
      <label>Сумма</label>
      <div class="row2">
        <input type="number" name="amount" inputmode="decimal" min="0" step="0.01" value="${e.amount}" placeholder="0" required>
        <select name="currency">${currencyOptions(e.currency)}</select>
      </div>
    </div>

    <div class="rate-mode" style="margin:-4px 0 14px">
      <button type="button" data-expense-rate="auto" class="${rateMode() === 'custom' ? '' : 'active'}">Курс ЦБ</button>
      <button type="button" data-expense-rate="custom" class="${rateMode() === 'custom' ? 'active' : ''}">Свой курс</button>
    </div>
    <div class="field">
      <label>Категория</label>
      <select name="category">${categoryOptions(e.category)}</select>
    </div>
    <div data-detail-slot>${detailFields(e.category, e.details)}</div>
    <div class="field">
      <label>Дата</label>
      ${dtField({ type: 'date', name: 'date', value: e.date, min: trip.start, max: trip.end, required: true, label: 'Дата' })}
    </div>

    <div class="purchase-info hidden" data-purchase-info></div>

    <div class="field">
      <label>Чек</label>
      <div class="attach-list"></div>
      <button type="button" class="btn small" data-attach ${canAttach() ? '' : 'disabled'}>＋ Прикрепить чек</button>
      <input type="file" class="hidden" multiple accept="${ACCEPT_FILES}">
      <p class="small-note">Скан или фото чека на случай проверки на таможне. ${canAttach() ? 'Хранится в облаке.' : 'Сначала войди в облако.'}</p>
    </div>`;

  openSheet({
    title: isNew ? 'Новый расход' : 'Изменить расход',
    body,
    submitText: isNew ? 'Добавить' : 'Сохранить',
    dangerText: isNew ? '' : 'Удалить',
    onSubmit: (data) => {
      const v = formValues(data);
      const amount = Number(v.amount);
      if (!(amount > 0)) { toast('Сумма должна быть больше нуля', true); return false; }

      const rate = expenseRate(v.currency, trip.currency, v.date);
      const historical = rateOnDate(state, v.date, v.currency, trip.currency);
      const source = (rateMode() === 'custom' && Number(state.settings.customRates?.[v.currency]) > 0)
        ? 'custom'
        : (historical ? 'history' : 'cb');
      const details = collectDetails(v);
      const payload = {
        title: v.title,
        amount,
        currency: v.currency,
        category: v.category,
        date: v.date,
        base: Math.round(amount * rate * 100) / 100,
        rate,
        rateSource: source,
        ...(Object.keys(details).length ? { details } : {}),
        ...(files.length ? { attachments: files } : {}),
      };

      if (isNew) {
        trip.expenses.push({ id: uid('exp'), createdAt: new Date().toISOString(), ...payload });
        persist(true);
        toDelete.forEach((path) => deleteAttachment(path));
        toast('Расход записан');
      } else {
        Object.assign(exp, payload);
        if (!Object.keys(details).length) delete exp.details;
        if (!files.length) delete exp.attachments;
        persist(true);
        toDelete.forEach((path) => deleteAttachment(path));
        toast('Сохранено');
      }
    },
    onDanger: () => {
      const linked = (trip.activities || []).find((a) => a.id === exp.activityId);
      if (linked) delete linked.expenseId;
      (exp.attachments || []).forEach((file) => deleteAttachment(file.path));
      trip.expenses = trip.expenses.filter((x) => x.id !== exp.id);
      persist(true);
      toast('Удалено');
    },
    onCancel: () => {
      uploadedNow.forEach((path) => deleteAttachment(path));
    },
  });

  const expenseSheet = document.querySelector('.sheet');
  if (expenseSheet) {
    bindDetails(expenseSheet);
    bindExpenseExtras(expenseSheet, trip);
    bindAttachments(expenseSheet, files, uploadedNow, toDelete);
  }
}

function bindExpenseExtras(sheet, trip) {
  const form = sheet.querySelector('form');
  const info = sheet.querySelector('[data-purchase-info]');
  if (!form || !info) return;

  const update = () => {
    const amount = Number(form.amount.value) || 0;
    const currency = form.currency.value;
    const category = form.category.value;
    const date = form.date.value || todayIso();
    const country = countryByCurrency(currency);

    if (category !== 'shopping' || amount <= 0 || !country) {
      info.classList.add('hidden');
      info.innerHTML = '';
      return;
    }

    const rate = expenseRate(currency, trip.currency, date);
    const rub = amount * rate;
    const refund = practicalRefund(country, amount);
    const final = amount - refund;
    const min = meetMinimum(country, amount);

    info.classList.remove('hidden');
    info.innerHTML = `
      <div>Сумма: <b>${esc(money(rub, trip.currency))}</b></div>
      <div>Возврат НДС: <b>${esc(money(refund, currency))}</b> ≈ ${esc(money(refund * rate, trip.currency))}</div>
      <div>Итого с вычетом: <b>${esc(money(final, currency))}</b> ≈ ${esc(money(final * rate, trip.currency))}</div>
      ${min.ok ? '' : `<div style="color:var(--bad)">${esc(min.text)}</div>`}`;
  };

  form.addEventListener('input', update);
  form.addEventListener('change', update);

  sheet.querySelectorAll('[data-expense-rate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setRateMode(btn.dataset.expenseRate);
      sheet.querySelectorAll('[data-expense-rate]').forEach((b) => {
        b.classList.toggle('active', b.dataset.expenseRate === rateMode());
      });
      update();
    });
  });

  update();
}

function openCheckForm(trip, travelerId) {
  openSheet({
    title: 'Новый пункт',
    sub: 'Что нельзя забыть',
    body: `
      <div class="field">
        <label>Пункт</label>
        <input name="text" placeholder="Например, переходник для розеток" maxlength="80" required>
      </div>`,
    submitText: 'Добавить',
    onSubmit: (data) => {
      const v = formValues(data);
      if (!v.text) return false;
      trip.checklist.push({
        id: uid('chk'),
        text: v.text,
        done: false,
        travelerId: travelerId || trip.travelers?.[0]?.id,
      });
      persist(true);
    },
  });
}

function openRenamePerson(trip, personId) {
  const person = (trip.travelers || []).find((p) => p.id === personId);
  if (!person) return;

  openSheet({
    title: 'Имя',
    sub: 'Как подписывать список',
    body: `
      <div class="field">
        <label>Имя</label>
        <input name="name" value="${esc(person.name)}" maxlength="40" required>
      </div>`,
    submitText: 'Сохранить',
    onSubmit: (data) => {
      const v = formValues(data);
      if (!v.name) return false;
      person.name = v.name;
      persist(true);
    },
  });
}

function openSettings() {
  const body = `
    <div class="field">
      <label>Валюта новых поездок</label>
      <select name="baseCurrency">${currencyOptions(state.settings.baseCurrency || 'RUB')}</select>
    </div>
    <div class="field">
      <label>Карты</label>
      <select name="mapProvider">
        ${MAP_PROVIDERS.map((m) => `<option value="${m.id}" ${(state.settings.mapProvider || 'apple') === m.id ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
      </select>
      <p class="small-note" style="margin-top:8px">В Китае Google заблокирован: выбирай Apple или AMap. AMap ждёт координаты GCJ-02, я конвертирую их сам.</p>
    </div>
    <div class="field">
      <label>Курсы</label>
      <p class="tiny muted" style="margin:0 0 8px">${esc(ratesLine(state))}</p>
      <button class="btn small" type="button" data-rates>Обновить курсы</button>
    </div>
    <div class="field">
      <label>Облако</label>
      <button class="btn small" type="button" data-sync>${currentUser() ? 'Синхронизация: ' + esc(currentUser().email) : 'Подключить синхронизацию'}</button>
      <p class="small-note" style="margin-top:8px">${esc(syncStatusText())}</p>
    </div>
    <div class="field">
      <label>Данные</label>
      <div class="gap">
        <button class="btn small" type="button" data-export>Скачать резервную копию (JSON)</button>
        <button class="btn small" type="button" data-import>Загрузить из файла</button>
        <input type="file" name="file" accept="application/json" class="hidden">
      </div>
      <p class="small-note" style="margin-top:10px">Данные лежат на этом устройстве. Копия — страховка от чистки Safari.</p>
    </div>
    <div class="danger-zone">
      <button class="btn small danger" type="button" data-wipe>Удалить все данные</button>
    </div>
    <p class="small-note" style="margin-top:16px">Маршрут · версия 5.35<br>На iPhone: Safari → Поделиться → «На экран Домой».</p>`;

  openSheet({
    title: 'Настройки',
    body,
    submitText: 'Готово',
    cancelText: null,
    onSubmit: (data) => {
      const v = formValues(data);
      state.settings.baseCurrency = v.baseCurrency;
      if (v.mapProvider) state.settings.mapProvider = v.mapProvider;
      persist(true);
    },
  });

  const sheet = document.querySelector('.sheet');
  if (!sheet) return;

  sheet.querySelector('[data-sync]').addEventListener('click', () => {
    closeSheet();
    openSync();
  });

  sheet.querySelector('[data-rates]').addEventListener('click', async (ev) => {
    ev.currentTarget.disabled = true;
    ev.currentTarget.textContent = 'Обновляю…';
    try {
      await refreshRates(state);
      saveState(state);
      toast('Курсы обновлены');
      closeSheet();
      render(true);
      openSettings();
    } catch (err) {
      toast('Не вышло обновить курсы', true);
      ev.currentTarget.disabled = false;
      ev.currentTarget.textContent = 'Обновить курсы';
    }
  });

  sheet.querySelector('[data-export]').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ ...state, exportedAt: new Date().toISOString() }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `marshrut-backup-${todayIso()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Копия скачана');
  });

  const fileInput = sheet.querySelector('input[type=file]');
  sheet.querySelector('[data-import]').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const incoming = normalizeState(parsed);
      if (!incoming.trips.length) throw new Error('empty');
      const stats = importTrips(incoming);
      persist();
      closeSheet();
      toast(`Импорт: добавлено ${stats.added}, обновлено ${stats.updated}`);
    } catch {
      toast('Файл не подошёл', true);
    }
  });

  sheet.querySelector('[data-wipe]').addEventListener('click', () => {
    if (!confirm('Удалить все поездки и расходы? Это необратимо.')) return;
    const typed = prompt('Для подтверждения введи слово УДАЛИТЬ');
    if ((typed || '').trim().toUpperCase() !== 'УДАЛИТЬ') { toast('Отменено'); return; }
    state = { ...state, trips: [] };
    persist();
    closeSheet();
    go('#/');
    toast('Всё удалено');
  });
}

/* ---------- Утилиты ---------- */

function distanceKm(a, b) {
  if (!a?.lat || !a?.lon || !b?.lat || !b?.lon) return null;
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const la1 = a.lat * Math.PI / 180;
  const la2 = b.lat * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function fmtDistance(km) {
  if (km == null) return '';
  if (km < 1) return `${Math.round(km * 1000)} м`;
  return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(km)} км`;
}

function rateNote(expense) {
  const rate = Number(expense.rate) || (expense.amount ? expense.base / expense.amount : 0);
  if (!rate) return '';

  const custom = Number(state.settings.customRates?.[expense.currency]);
  let source = expense.rateSource;
  if (!source) source = custom && Math.abs(rate - custom) < 0.0005 ? 'custom' : 'cb';

  const label = source === 'custom' ? 'Реальный курс' : (source === 'history' ? 'На дату' : 'По курсу ЦБ');
  const digits = rate < 1 ? 4 : (rate < 10 ? 3 : 2);
  const shown = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: digits }).format(rate);
  return `${label} ${shown} ₽`;
}

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

/* ---------- Демо ---------- */

function seedDemo(silent = false) {
  const existing = state.trips.find((t) => t.id === 'demo-trip');
  if (existing) {
    if (!silent) go('#/trip/demo-trip/plan');
    return existing;
  }

  if (!state.settings.rates.USD) {
    state.settings.rates = { ...state.settings.rates, USD: 90, EUR: 100, TRY: 2.6, GEL: 33 };
  }

  const start = addDays(todayIso(), 5);
  const end = addDays(start, 5);
  const trip = newTrip({ title: 'Стамбул', start, end, currency: 'RUB', budget: 90000 });
  trip.id = 'demo-trip';

  const rate = (cur) => toBase(1, cur, 'RUB', state.settings.rates);
  const exp = (offset, title, amount, currency, category) => ({
    id: uid('exp'),
    date: addDays(start, offset),
    title,
    amount,
    currency,
    category,
    base: Math.round(amount * rate(currency) * 100) / 100,
    createdAt: new Date().toISOString(),
  });

  trip.activities = [
    { id: uid('act'), date: start, time: '14:00', title: 'Прилёт в IST', place: 'Аэропорт Стамбул', cost: 0, currency: 'RUB' },
    { id: uid('act'), date: start, time: '16:30', title: 'Заселение в отель', place: 'Бейоглу', cost: 0, currency: 'RUB' },
    { id: uid('act'), date: start, time: '19:30', title: 'Ужин в Каракёе', place: 'Karaköy Lokantası', cost: 1200, currency: 'TRY' },
    { id: uid('act'), date: addDays(start, 1), time: '10:00', title: 'Айя-София', place: 'Sultan Ahmet', cost: 25, currency: 'EUR' },
    { id: uid('act'), date: addDays(start, 1), time: '13:00', title: 'Гранд-базар', place: 'Beyazıt', cost: 0, currency: 'RUB' },
    { id: uid('act'), date: addDays(start, 1), time: '18:30', title: 'Прогулка на Босфоре', place: 'Причал Эминёню', cost: 400, currency: 'TRY' },
    { id: uid('act'), date: addDays(start, 2), time: '11:00', title: 'Галатская башня', place: 'Galata', cost: 30, currency: 'EUR' },
    { id: uid('act'), date: addDays(start, 2), time: '15:00', title: 'Кофе и баклава', place: 'Karaköy Güllüoğlu', cost: 200, currency: 'TRY' },
  ];

  trip.expenses = [
    exp(0, 'Перелёт туда-обратно', 32000, 'RUB', 'flight'),
    exp(0, 'Отель, 5 ночей', 18000, 'RUB', 'stay'),
    exp(0, 'Ужин в Каракёе', 1200, 'TRY', 'food'),
    exp(1, 'Айя-София', 25, 'EUR', 'activity'),
    exp(1, 'Такси по городу', 350, 'TRY', 'transport'),
    exp(2, 'Кофе и баклава', 200, 'TRY', 'food'),
  ];

  trip.checklist = trip.checklist.map((c) => (
    ['Паспорт и копии', 'Билеты и брони'].includes(c.text) ? { ...c, done: true } : c
  ));

  state.trips.push(trip);

  // Вторая, прошедшая поездка — чтобы список не выглядел пустым и был виден статус «Прошла».
  const pastStart = addDays(todayIso(), -44);
  const past = newTrip({ title: 'Тбилиси', start: pastStart, end: addDays(pastStart, 3), currency: 'RUB', budget: 60000 });
  past.id = 'demo-trip-2';
  past.activities = [
    { id: uid('act'), date: pastStart, time: '12:00', title: 'Серные бани', place: 'Абанотубани', cost: 0, currency: 'RUB' },
    { id: uid('act'), date: addDays(pastStart, 1), time: '19:00', title: 'Ужин с видом', place: 'Мтацминда', cost: 3000, currency: 'RUB' },
  ];
  past.expenses = [
    exp(0, 'Перелёт', 26000, 'RUB', 'flight'),
    exp(0, 'Апартаменты, 4 ночи', 16000, 'RUB', 'stay'),
    exp(1, 'Хинкали и вино', 2400, 'RUB', 'food'),
    exp(2, 'Канатка и музеи', 1500, 'RUB', 'activity'),
    exp(3, 'Такси в аэропорт', 900, 'RUB', 'transport'),
  ];
  // У прошлой поездки расходы привязаны к её датам, а не к стамбульским.
  for (const e of past.expenses) {
    const idx = past.expenses.indexOf(e);
    e.date = addDays(pastStart, Math.min(idx, 3));
  }
  state.trips.push(past);

  saveState(state);

  if (!silent) {
    render();
    go('#/trip/demo-trip/plan');
    toast('Это пример — удали его в меню ⋯');
  }
  return trip;
}

/* ---------- Курсы и service worker ---------- */

async function syncRates() {
  if (!navigator.onLine) return;
  if (!ratesAreStale(state.settings.ratesUpdated)) return;
  try {
    await refreshRates(state);
    saveState(state);
    render(true);
  } catch {
    /* тихо: останемся на старых курсах */
  }
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

window.addEventListener('online', () => { syncRates(); if (syncReady()) syncNow({ silent: true }); });

if (new URLSearchParams(location.search).get('demo') === '1') {
  seedDemo(true);
}

initSignatures();
render();
syncRates();

if (syncReady()) syncNow({ silent: true });

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && syncReady()) syncNow({ silent: true });
});

setInterval(() => {
  if (!document.hidden && syncReady()) syncNow({ silent: true });
}, 120_000);

// Подпись у полей даты и времени: обновляем по мере выбора.
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t && t.classList && t.classList.contains('dtf-input')) syncDtField(t);
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t && t.classList && t.classList.contains('dtf-input')) syncDtField(t);
});
