// Синхронизация с Supabase: вход по email/паролю, push/pull поездок.
// Без ключей в config.js модуль просто отключён — приложение работает локально.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const AUTH_KEY = 'marshrut.demo.auth.v1';

export class SyncError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'SyncError';
    this.status = status;
  }
}

export function isConfigured() {
  return Boolean(
    SUPABASE_URL
    && SUPABASE_ANON_KEY
    && /^https?:\/\//.test(SUPABASE_URL)
    && SUPABASE_ANON_KEY.length > 10
  );
}

/* ---------- Сессия ---------- */

export function getSession() {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(payload) {
  const session = {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    expires_at: Date.now() + (Number(payload.expires_in) || 3600) * 1000,
    user: { id: payload.user?.id, email: payload.user?.email },
  };
  localStorage.setItem(AUTH_KEY, JSON.stringify(session));
  return session;
}

export function clearSession() {
  try { localStorage.removeItem(AUTH_KEY); } catch {}
}

export function currentUser() {
  return getSession()?.user || null;
}

/* ---------- HTTP ---------- */

async function request(path, { method = 'GET', body, token, headers = {} } = {}) {
  if (!isConfigured()) throw new SyncError('Supabase не настроен', 0);

  let res;
  try {
    res = await fetch(`${SUPABASE_URL}${path}`, {
      method,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new SyncError('Нет связи с облаком', 0);
  }

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }

  if (!res.ok) {
    const msg = data?.msg || data?.message || data?.error_description || data?.error || `HTTP ${res.status}`;
    throw new SyncError(humanize(msg, res.status), res.status);
  }
  return data;
}

function humanize(msg, status) {
  const map = {
    'Invalid login credentials': 'Неверная почта или пароль',
    'Email not confirmed': 'Почта не подтверждена — проверь письмо',
    'User already registered': 'Такая почта уже зарегистрирована',
    'Password should be at least 6 characters': 'Пароль короче 6 символов',
    'Email rate limit exceeded': 'Слишком много писем, подожди минуту',
  };
  return map[msg] || msg || `Ошибка ${status}`;
}

/* ---------- Вход ---------- */

export async function signIn(email, password) {
  const data = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  return saveSession(data).user;
}

export async function signUp(email, password) {
  const data = await request('/auth/v1/signup', {
    method: 'POST',
    body: { email, password },
  });
  if (data?.access_token) return { user: saveSession(data).user, needsConfirm: false };
  return { user: null, needsConfirm: true };
}

export async function signOut() {
  const s = getSession();
  clearSession();
  if (s?.access_token) {
    try {
      await request('/auth/v1/logout', { method: 'POST', token: s.access_token });
    } catch {}
  }
}

async function validSession() {
  const s = getSession();
  if (!s) throw new SyncError('Нужно войти', 401);
  if (s.expires_at - 60_000 > Date.now()) return s;

  try {
    const data = await request('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      body: { refresh_token: s.refresh_token },
    });
    return saveSession(data);
  } catch (err) {
    if (err.status === 400 || err.status === 401) clearSession();
    throw new SyncError('Сессия истекла — войди заново', 401);
  }
}

export async function accessToken() {
  const session = await validSession();
  return session.access_token;
}

/* ---------- Данные ---------- */

// Отправляет изменённые поездки. rows: [{ id, payload, updatedAt }]
export async function pushRows(userId, rows) {
  if (!rows.length) return;
  const s = await validSession();
  const stamp = new Date().toISOString();
  await request('/rest/v1/trips?on_conflict=user_id,id', {
    method: 'POST',
    token: s.access_token,
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: rows.map((r) => ({
      user_id: userId,
      id: r.id,
      payload: r.payload,
      updated_at: stamp,
    })),
  });
}

// Забирает строки, обновлённые после since (ISO).
export async function pullRows(since) {
  const s = await validSession();
  const query = since
    ? `&updated_at=gt.${encodeURIComponent(since)}`
    : '';
  const rows = await request(`/rest/v1/trips?select=id,payload,updated_at${query}`, {
    token: s.access_token,
  });
  return Array.isArray(rows) ? rows : [];
}

/* ---------- Слияние (чистые функции, тестируются) ---------- */

const META_FIELDS = ['title', 'start', 'end', 'currency', 'budget', 'note', 'timezone'];
const KINDS = ['activities', 'expenses', 'checklist', 'places'];

const ts = (value) => new Date(value || 0).getTime();

function mergeTombstones(local = {}, remote = {}) {
  const out = {};
  for (const kind of KINDS) {
    out[kind] = { ...(local?.[kind] || {}) };
    for (const [id, when] of Object.entries(remote?.[kind] || {})) {
      if (!out[kind][id] || ts(when) > ts(out[kind][id])) out[kind][id] = when;
    }
  }
  return out;
}

function mergeList(local = [], remote = [], tombstones = {}) {
  const map = new Map();
  for (const item of local || []) map.set(item.id, item);

  for (const item of remote || []) {
    const prev = map.get(item.id);
    if (!prev) { map.set(item.id, item); continue; }
    if (ts(item.updatedAt) > ts(prev.updatedAt)) map.set(item.id, item);
  }

  for (const [id, when] of Object.entries(tombstones || {})) {
    const item = map.get(id);
    if (item && ts(item.updatedAt) <= ts(when)) map.delete(id);
  }

  return [...map.values()];
}

// Объединяет две версии одной поездки: шапка — по metaUpdatedAt,
// каждый пункт, расход и пункт чек-листа — по своему updatedAt.
export function mergeTrip(local, remote) {
  if (!local) return remote;
  if (!remote) return local;

  const out = { ...local };

  if (ts(remote.metaUpdatedAt) > ts(local.metaUpdatedAt)) {
    for (const field of META_FIELDS) {
      if (remote[field] !== undefined) out[field] = remote[field];
    }
    out.metaUpdatedAt = remote.metaUpdatedAt;
  }

  out.tombstones = mergeTombstones(local.tombstones, remote.tombstones);
  for (const kind of KINDS) {
    out[kind] = mergeList(local[kind], remote[kind], out.tombstones[kind]);
  }

  out.updatedAt = ts(remote.updatedAt) > ts(local.updatedAt) ? remote.updatedAt : local.updatedAt;
  return out;
}

export function mergeRows(state, rows) {
  const touched = [];
  let newest = state.lastSync || null;

  for (const row of rows || []) {
    const payload = row.payload || {};
    const stamp = payload.updatedAt || row.updated_at;
    if (stamp && (!newest || ts(stamp) > ts(newest))) newest = stamp;

    if (payload.deleted) {
      const before = state.trips.length;
      state.trips = state.trips.filter((t) => t.id !== row.id);
      if (state.trips.length !== before) touched.push(row.id);
      state.deletedIds = state.deletedIds.filter((id) => id !== row.id);
      continue;
    }

    const idx = state.trips.findIndex((t) => t.id === row.id);
    if (idx === -1) {
      state.trips.push(payload);
    } else {
      // Обновляем поездку на месте: открытая форма держит ссылку на этот объект.
      Object.assign(state.trips[idx], mergeTrip(state.trips[idx], payload));
    }
    touched.push(row.id);
    state.deletedIds = state.deletedIds.filter((id) => id !== row.id);
  }

  state.lastSync = newest;
  return touched;
}
