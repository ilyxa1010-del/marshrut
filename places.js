// Поиск мест через Nominatim (OpenStreetMap). Без ключа, с кэшем в localStorage.
// Правила сервиса: не чаще одного запроса в секунду и никаких массовых выгрузок.

const CACHE_KEY = 'marshrut.places.v1';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 120;

let memory = null;

function readCache() {
  if (memory) return memory;
  try {
    memory = JSON.parse(localStorage.getItem(CACHE_KEY)) || {};
  } catch {
    memory = {};
  }
  return memory;
}

function writeCache(cache) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > MAX_ENTRIES) {
      keys
        .sort((a, b) => (cache[a].t || 0) - (cache[b].t || 0))
        .slice(0, keys.length - MAX_ENTRIES)
        .forEach((k) => delete cache[k]);
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {}
  memory = cache;
}

export function normalizePlace(item) {
  const addr = item.address || {};
  const city = addr.city || addr.town || addr.village || addr.municipality || addr.state || '';
  const country = addr.country || '';
  const name = item.name || (item.display_name || '').split(',')[0] || 'Место';

  // Убираем дубль вроде «Гуанчжоу · Гуанчжоу, Китай».
  let detail = [city, country].filter(Boolean).join(', ');
  if (detail.toLowerCase().startsWith(name.toLowerCase())) {
    detail = detail.slice(name.length).replace(/^[,\s]+/, '');
  }

  const short = detail ? `${name}, ${detail}` : name;

  return {
    name,
    short,
    detail,
    lat: Number(item.lat),
    lon: Number(item.lon),
    kind: item.type || item.category || '',
  };
}

let lastRequest = 0;

export async function searchPlaces(query) {
  const q = query.trim();
  if (q.length < 3) return [];

  const cache = readCache();
  const key = q.toLowerCase();
  const hit = cache[key];
  if (hit && Date.now() - hit.t < TTL_MS) return hit.v;

  // Не чаще одного запроса в секунду.
  const wait = Math.max(0, 1000 - (Date.now() - lastRequest));
  if (wait) await new Promise((r) => setTimeout(r, wait));
  lastRequest = Date.now();

  const url = 'https://nominatim.openstreetmap.org/search'
    + `?format=jsonv2&addressdetails=1&limit=6&accept-language=ru&q=${encodeURIComponent(q)}`;

  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Поиск недоступен (${res.status})`);

  const data = await res.json();
  const items = (Array.isArray(data) ? data : []).map(normalizePlace).filter((p) => Number.isFinite(p.lat));

  cache[key] = { t: Date.now(), v: items };
  writeCache(cache);
  return items;
}

export const MAP_PROVIDERS = [
  { id: 'apple', label: 'Apple Карты', short: 'Apple', note: 'iPhone и Mac, работает в Китае' },
  { id: 'google', label: 'Google Maps', short: 'Google', note: 'в Китае недоступен' },
  { id: 'yandex', label: 'Яндекс Карты', short: 'Яндекс', note: 'удобно в России' },
  { id: 'amap', label: 'AMap (高德)', short: 'AMap', note: 'китайские карты, координаты GCJ-02' },
];

// WGS-84 → GCJ-02: в Китае карты используют сдвинутую систему координат.
export function wgs84ToGcj02(lat, lon) {
  const outOfChina = lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
  if (outOfChina) return { lat, lon };

  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  const pi = Math.PI;
  const dLat0 = lat - 35;
  const dLon0 = lon - 105;

  let dLat = -100 + 2 * dLon0 + 3 * dLat0 + 0.2 * dLat0 * dLat0
    + 0.1 * dLon0 * dLat0 + 0.2 * Math.sqrt(Math.abs(dLat0));
  dLat += ((20 * Math.sin(6 * dLon0 * pi) + 20 * Math.sin(2 * dLon0 * pi)) * 2) / 3;
  dLat += ((20 * Math.sin(dLat0 * pi) + 40 * Math.sin((dLat0 / 3) * pi)) * 2) / 3;
  dLat += ((160 * Math.sin((dLat0 / 12) * pi) + 320 * Math.sin((dLat0 * pi) / 30)) * 2) / 3;

  let dLon = 300 + dLon0 + 2 * dLat0 + 0.1 * dLon0 * dLon0
    + 0.1 * dLon0 * dLat0 + 0.1 * Math.sqrt(Math.abs(dLon0));
  dLon += ((20 * Math.sin(6 * dLon0 * pi) + 20 * Math.sin(2 * dLon0 * pi)) * 2) / 3;
  dLon += ((20 * Math.sin(dLon0 * pi) + 40 * Math.sin((dLon0 / 3) * pi)) * 2) / 3;
  dLon += ((150 * Math.sin((dLon0 / 12) * pi) + 300 * Math.sin((dLon0 / 30) * pi)) * 2) / 3;

  const radLat = (lat / 180) * pi;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);

  const outLat = lat + (dLat * 180) / (((a * (1 - ee)) / (magic * sqrtMagic)) * pi);
  const outLon = lon + (dLon * 180) / ((a / sqrtMagic) * Math.cos(radLat) * pi);

  return { lat: outLat, lon: outLon };
}

function coords(place, provider) {
  const lat = Number(place?.lat);
  const lon = Number(place?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (provider === 'amap') return wgs84ToGcj02(lat, lon);
  return { lat, lon };
}

// Маршрут до объекта. mode: 'walk' | 'transit' | 'drive'
export function routeUrl(place, mode = 'walk', provider = 'apple') {
  const c = coords(place, provider);
  if (!c) return '';
  const { lat, lon } = c;
  const label = encodeURIComponent(place?.short || place?.name || 'Цель');

  switch (provider) {
    case 'google': {
      const travel = { walk: 'walking', transit: 'transit', drive: 'driving' }[mode] || 'walking';
      return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=${travel}`;
    }
    case 'yandex': {
      const rtt = { walk: 'pd', transit: 'mt', drive: 'auto' }[mode] || 'pd';
      return `https://yandex.ru/maps/?rtext=~${lat},${lon}&rtt=${rtt}`;
    }
    case 'amap': {
      const m = { walk: 'walk', transit: 'bus', drive: 'car' }[mode] || 'walk';
      return `https://uri.amap.com/navigation?to=${lon},${lat},${label}&mode=${m}&coordinate=gaode&callnative=1`;
    }
    default: {
      const flag = { walk: 'w', transit: 'r', drive: 'd' }[mode] || 'w';
      return `https://maps.apple.com/?daddr=${lat},${lon}&dirflg=${flag}`;
    }
  }
}

// Маршрут по нескольким точкам (день поездки).
export function routePoints(points, provider = 'apple') {
  const list = (points || [])
    .map((p, i) => ({ ...coords(p, provider), label: p.title || '', i }))
    .filter((p) => p.lat && p.lon);

  if (list.length < 2) return '';

  const first = list[0];
  const last = list[list.length - 1];
  const middle = list.slice(1, -1).slice(0, 8);

  switch (provider) {
    case 'google': {
      const waypoints = middle.map((p) => `${p.lat},${p.lon}`).join('|');
      return `https://www.google.com/maps/dir/?api=1&origin=${first.lat},${first.lon}`
        + `&destination=${last.lat},${last.lon}`
        + (waypoints ? `&waypoints=${waypoints}` : '')
        + '&travelmode=walking';
    }
    case 'yandex': {
      const rtext = list.map((p) => `${p.lat},${p.lon}`).join('~');
      return `https://yandex.ru/maps/?rtext=${rtext}&rtt=pd`;
    }
    case 'amap':
      return `https://uri.amap.com/navigation?to=${last.lon},${last.lat},${encodeURIComponent(last.label)}&mode=walk&coordinate=gaode&callnative=1`;
    default:
      return `https://maps.apple.com/?saddr=${first.lat},${first.lon}&daddr=${last.lat},${last.lon}&dirflg=w`;
  }
}

// Поиск места по названию, когда координат нет.
export function mapSearchUrl(query, provider = 'apple') {
  const q = encodeURIComponent(query || '');
  if (!q) return '';

  switch (provider) {
    case 'google':
      return `https://www.google.com/maps/search/?api=1&query=${q}`;
    case 'yandex':
      return `https://yandex.ru/maps/?text=${q}`;
    case 'amap':
      return `https://uri.amap.com/search?keyword=${q}&coordinate=gaode`;
    default:
      return `https://maps.apple.com/?q=${q}`;
  }
}

export function mapUrl(place, label = '', provider = 'apple') {
  const c = coords(place, provider);
  if (!c) return '';
  const { lat, lon } = c;
  const q = encodeURIComponent(label || place?.name || '');

  switch (provider) {
    case 'google':
      return `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
    case 'yandex':
      return `https://yandex.ru/maps/?pt=${lon},${lat}&z=16&l=map`;
    case 'amap':
      return `https://uri.amap.com/marker?position=${lon},${lat}&name=${q}&coordinate=gaode&callnative=1`;
    default:
      return `https://maps.apple.com/?ll=${lat},${lon}&q=${q}`;
  }
}
