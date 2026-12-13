// Курсы валют: рубль за единицу валюты. Источник — open.er-api.com (без ключа).

const RATES_URL = 'https://open.er-api.com/v6/latest/RUB';
const TTL_MS = 12 * 60 * 60 * 1000;

export function ratesAreStale(updated) {
  if (!updated) return true;
  return Date.now() - new Date(updated).getTime() > TTL_MS;
}

const HISTORY_CODES = ['USD', 'EUR', 'CNY', 'HKD', 'SGD', 'VND', 'IDR', 'MYR', 'JPY', 'THB', 'TRY', 'UZS'];
const HISTORY_DAYS = 10;

// Срез курсов на сегодня: open.er-api истории не отдаёт, копим сами.
export function saveRateSnapshot(state) {
  const today = new Date().toISOString().slice(0, 10);
  const snapshot = { RUB: 1 };
  for (const code of HISTORY_CODES) {
    if (state.settings.rates?.[code]) snapshot[code] = state.settings.rates[code];
  }

  const history = Array.isArray(state.settings.rateHistory) ? state.settings.rateHistory : [];
  const existing = history.findIndex((entry) => entry.date === today);
  const entry = { date: today, rates: snapshot };

  if (existing >= 0) history[existing] = entry;
  else history.push(entry);

  history.sort((a, b) => a.date.localeCompare(b.date));
  state.settings.rateHistory = history.slice(-HISTORY_DAYS);
}

export async function refreshRates(state) {
  const res = await fetch(RATES_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.result !== 'success' || !data.rates) throw new Error('Нет данных о курсах');

  const rubPer = { RUB: 1 };
  for (const [code, value] of Object.entries(data.rates)) {
    if (typeof value === 'number' && value > 0) {
      rubPer[code] = Math.round((1 / value) * 1e6) / 1e6;
    }
  }

  state.settings.rates = rubPer;
  state.settings.ratesUpdated = new Date().toISOString();
  saveRateSnapshot(state);
  return rubPer;
}

export function ratesLine(state) {
  if (!state.settings.ratesUpdated) return 'Курсы ещё не загружены';
  const d = new Date(state.settings.ratesUpdated);
  const p = (n) => String(n).padStart(2, '0');
  return `Курсы: ${d.getDate()}.${p(d.getMonth() + 1)}.${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}


// Курс на конкретную дату из истории (если она есть), иначе null.
export function rateOnDate(state, date, code, home) {
  const history = state.settings.rateHistory || [];
  const snapshot = history.find((entry) => entry.date === date);
  if (!snapshot?.rates?.[code] || !snapshot.rates[home]) return null;
  return snapshot.rates[code] / snapshot.rates[home];
}
