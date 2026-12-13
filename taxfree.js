// Такс-фри: ставки и правила возврата НДС для туристов.
// Данные ориентировочные — на кассе сумма может отличаться.

export const TAX_FREE_COUNTRIES = [
  {
    code: 'TH',
    country: 'Таиланд',
    currency: 'THB',
    vat: 7,
    minStore: 2000,
    minTrip: 5000,
    mode: 'table',
    note: 'Не менее 2000 бат в одном магазине за день и 5000 бат за поездку. Возврат по таблице, фактически ~5–6%.',
  },
  {
    code: 'CN',
    country: 'Китай',
    currency: 'CNY',
    vat: 13,
    refundRate: 11,
    minStore: 500,
    mode: 'rate',
    note: 'Возврат 11% при ставке НДС 13% (для товаров со ставкой 9% — 8%). Минимум 500 юаней в магазине за день.',
  },
  {
    code: 'JP',
    country: 'Япония',
    currency: 'JPY',
    vat: 10,
    refundRate: 10,
    minStore: 0,
    mode: 'rate',
    note: 'С 1 ноября 2026 — возврат в аэропорту при выезде, порог 5000 йен отменён. Ставка 10%.',
  },
  {
    code: 'SG',
    country: 'Сингапур',
    currency: 'SGD',
    vat: 9,
    refundRate: 8.5,
    minStore: 100,
    mode: 'rate',
    note: 'eTRS: минимум 100 SGD, возврат GST за вычетом комиссии — около 8,5%.',
  },
  {
    code: 'VN',
    country: 'Вьетнам',
    currency: 'VND',
    vat: 10,
    refundRate: 8.5,
    minStore: 2000000,
    mode: 'rate',
    note: 'Возврат 85% от НДС, минимум 2 млн донгов, вывоз в течение 60 дней.',
  },
  {
    code: 'MY',
    country: 'Малайзия',
    currency: 'MYR',
    vat: 0,
    refundRate: 0,
    minStore: 0,
    mode: 'none',
    note: 'Возврата НДС для туристов нет.',
  },
  {
    code: 'TR',
    country: 'Турция',
    currency: 'TRY',
    vat: 20,
    refundRate: 15,
    minStore: 100,
    mode: 'rate',
    note: 'Ставка НДС 20%, возврат зависит от магазина и обычно 10–15%.',
  },
  {
    code: 'UZ',
    country: 'Узбекистан',
    currency: 'UZS',
    vat: 12,
    refundRate: 12,
    minStore: 0,
    mode: 'rate',
    note: 'Возврат НДС 12% для иностранцев, оформляется в аэропорту.',
  },
];

// Таблица возврата Таиланда: с 2000 бат, шаг 500, +20 бат к возврату.
export function thailandRefund(amount) {
  const a = Number(amount) || 0;
  if (a < 2000) return 0;
  if (a < 20000) {
    const step = Math.floor((a - 2000) / 500);
    return 80 + step * 20;
  }
  return Math.round(a * 0.04);
}

export function theoreticalRefund(country, amount) {
  const a = Number(amount) || 0;
  if (!country || !a) return 0;
  return (a * country.vat) / 100;
}

export function practicalRefund(country, amount) {
  const a = Number(amount) || 0;
  if (!country || !a) return 0;
  if (country.mode === 'none') return 0;
  if (country.mode === 'table' && country.code === 'TH') return thailandRefund(a);
  return (a * (country.refundRate || 0)) / 100;
}

export function meetMinimum(country, amount) {
  const a = Number(amount) || 0;
  if (!country) return { ok: false, text: '' };
  if (country.minStore && a < country.minStore) {
    return {
      ok: false,
      text: `Минимум ${country.minStore.toLocaleString('ru-RU')} ${country.currency} в одном магазине`,
    };
  }
  return { ok: true, text: '' };
}


// Страна по валюте — для подсказки о такс-фри в расходах.
export function countryByCurrency(code) {
  if (!code) return null;
  return TAX_FREE_COUNTRIES.find((c) => c.currency === code) || null;
}
