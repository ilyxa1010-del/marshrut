// Шторки, тосты и мелкие утилиты интерфейса.

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

let toastTimer = null;

export function toast(message, bad = false) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  root.innerHTML = `<div class="toast${bad ? ' bad' : ''}">${esc(message)}</div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { root.innerHTML = ''; }, 2600);
}

let currentSheet = null;

export function closeSheet() {
  if (!currentSheet) return;
  currentSheet.remove();
  currentSheet = null;
  document.body.style.overflow = '';
}

export function openSheet({ title, sub = '', body = '', submitText = 'Сохранить', dangerText = '', cancelText = 'Отмена', onSubmit = null, onDanger = null, onCancel = null }) {
  closeSheet();

  const back = document.createElement('div');
  back.className = 'sheet-backdrop';
  back.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true">
      <button type="button" class="sheet-close" data-close aria-label="Закрыть">✕</button>
      <h2>${esc(title)}</h2>
      ${sub ? `<p class="sheet-sub">${esc(sub)}</p>` : ''}
      <form novalidate>
        ${body}
        <div class="actions">
          ${dangerText ? `<button type="button" class="btn danger" data-danger>${esc(dangerText)}</button>` : ''}
          ${cancelText === null ? '' : `<button type="button" class="btn" data-cancel>${esc(cancelText)}</button>`}
          <button type="submit" class="btn primary">${esc(submitText)}</button>
        </div>
      </form>
    </div>`;

  currentSheet = back;
  document.body.style.overflow = 'hidden';
  document.body.appendChild(back);

  const cancel = () => {
    if (onCancel) onCancel();
    closeSheet();
  };

  back.addEventListener('click', (e) => {
    if (e.target === back) cancel();
  });

  back.querySelector('[data-cancel]')?.addEventListener('click', cancel);
  back.querySelector('[data-close]')?.addEventListener('click', cancel);

  if (dangerText && onDanger) {
    back.querySelector('[data-danger]').addEventListener('click', () => {
      closeSheet();
      onDanger();
    });
  }

  const form = back.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!onSubmit) { closeSheet(); return; }
    const data = new FormData(form);
    const result = await onSubmit(data, form);
    if (result !== false) closeSheet();
  });

  const first = form.querySelector('input:not([type=hidden]), select, textarea');
  if (first) setTimeout(() => { try { first.focus({ preventScroll: true }); } catch {} }, 120);

  return back;
}

export function formValues(input) {
  const fd = input instanceof FormData ? input : new FormData(input);
  const out = {};
  for (const [k, v] of fd.entries()) out[k] = typeof v === 'string' ? v.trim() : v;
  return out;
}
