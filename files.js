// Файлы к пунктам плана: приватный бакет Supabase Storage.
// Путь всегда начинается с id пользователя — это же проверяет RLS.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { accessToken, getSession, isConfigured } from './sync.js';

const BUCKET = 'attachments';
export const MAX_FILE_SIZE = 10 * 1024 * 1024;
export const ACCEPT_FILES = 'application/pdf,image/*,.doc,.docx,.heic,.webp';

const urlCache = new Map();

export function canAttach() {
  return isConfigured() && Boolean(getSession()?.user);
}

export function formatSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} Б`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} КБ`;
  return `${(b / (1024 * 1024)).toFixed(1)} МБ`;
}

export function fileIcon(type = '', name = '') {
  if (type.startsWith('image/')) return '🖼️';
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return '📄';
  return '📎';
}

export async function uploadAttachment(file) {
  if (!canAttach()) throw new Error('Сначала войди в облако');
  if (file.size > MAX_FILE_SIZE) throw new Error(`«${file.name}» больше 10 МБ`);

  const token = await accessToken();
  const userId = getSession().user.id;
  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
  const id = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const path = `${userId}/${id}.${ext}`;

  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': file.type || 'application/octet-stream',
      'x-upsert': 'false',
    },
    body: file,
  });

  if (!res.ok) {
    let detail = '';
    try {
      const body = await res.json();
      detail = body.message || body.error || '';
    } catch {}

    let msg = `Не удалось загрузить (${res.status})`;
    if (res.status === 404 || /bucket/i.test(detail)) msg = 'Бакет attachments не создан — выполни storage.sql';
    else if (res.status === 403 || /policy|permission/i.test(detail)) msg = 'Нет доступа к бакету — проверь политики Storage';
    else if (detail) msg = detail;
    throw new Error(msg);
  }

  return { path, name: file.name, size: file.size, type: file.type || '' };
}

export async function signedUrl(path) {
  const hit = urlCache.get(path);
  if (hit && hit.expires > Date.now() + 60_000) return hit.url;

  const token = await accessToken();
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ expiresIn: 3600 }),
  });

  if (!res.ok) throw new Error('Не удалось получить ссылку на файл');
  const data = await res.json();
  const url = `${SUPABASE_URL}/storage/v1${data.signedURL}`;
  urlCache.set(path, { url, expires: Date.now() + 50 * 60_000 });
  return url;
}

export async function deleteAttachment(path) {
  try {
    const token = await accessToken();
    await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
      method: 'DELETE',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    });
  } catch {
    /* файл мог уже исчезнуть — не мешаем */
  }
  urlCache.delete(path);
}

export async function openAttachment(path) {
  const url = await signedUrl(path);
  const win = window.open(url, '_blank', 'noopener');
  if (!win) window.location.href = url;
}
