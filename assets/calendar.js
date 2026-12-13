// Экспорт пунктов плана в iCalendar (.ics) — открывается в Apple Календаре.

function pad(n) {
  return String(n).padStart(2, '0');
}

function localStamp() {
  const d = new Date();
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function dateOnly(isoDate) {
  return String(isoDate).replaceAll('-', '');
}

// Плавающее время: без TZID — календарь покажет его в поясе устройства.
function dateTime(isoDate, time) {
  return `${dateOnly(isoDate)}T${String(time).replace(':', '')}00`;
}

function nextDay(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d + 1);
  return `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}`;
}

function escapeText(value) {
  return String(value ?? '')
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replaceAll('\n', '\\n');
}

// Складываем длинные строки по 73 символа, как требует RFC 5545.
function fold(line) {
  if (line.length <= 73) return line;
  const parts = [line.slice(0, 73)];
  let rest = line.slice(73);
  while (rest.length > 72) {
    parts.push(' ' + rest.slice(0, 72));
    rest = rest.slice(72);
  }
  if (rest) parts.push(' ' + rest);
  return parts.join('\r\n');
}

function eventBlock(activity, trip) {
  const lines = ['BEGIN:VEVENT'];
  lines.push(`UID:${activity.id || 'event'}@marshrut`);
  lines.push(`DTSTAMP:${localStamp()}`);

  if (activity.time) {
    const zone = trip?.timezone ? `;TZID=${trip.timezone}` : '';
    const start = dateTime(activity.date, activity.time);
    const endHour = String(Number(activity.time.slice(0, 2)) + 1).padStart(2, '0');
    const end = `${dateOnly(activity.date)}T${endHour}${activity.time.slice(3)}00`;
    lines.push(`DTSTART${zone}:${start}`);
    lines.push(`DTEND${zone}:${end}`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${dateOnly(activity.date)}`);
    lines.push(`DTEND;VALUE=DATE:${nextDay(activity.date)}`);
  }

  lines.push(`SUMMARY:${escapeText(activity.title || 'Пункт плана')}`);

  if (activity.place) lines.push(`LOCATION:${escapeText(activity.place)}`);

  const expense = (trip?.expenses || []).find((e) => e.activityId === activity.id);
  const details = expense?.details || {};

  const desc = [];
  if (trip?.title) desc.push(`Поездка: ${trip.title}`);
  if (details.flightNo) desc.push(`Рейс: ${details.flightNo}`);
  if (details.depTime || details.arrTime) {
    desc.push(`Время: ${details.depTime || '—'} → ${details.arrTime || '—'}`);
  }
  if (details.trainNo) {
    desc.push(`Поезд: ${details.trainNo}${details.car ? `, вагон ${details.car}` : ''}${details.seat ? `, место ${details.seat}` : ''}`);
  }
  if (details.checkIn && details.checkOut) desc.push(`Проживание: ${details.checkIn} — ${details.checkOut}`);
  if (activity.place) desc.push(`Место: ${activity.place}`);
  if (activity.lat && activity.lon) {
    desc.push(`Карта: https://maps.apple.com/?ll=${activity.lat},${activity.lon}&q=${encodeURIComponent(activity.title || '')}`);
  }
  if (desc.length) lines.push(`DESCRIPTION:${escapeText(desc.join('\n'))}`);

  lines.push('BEGIN:VALARM');
  lines.push('TRIGGER:-PT30M');
  lines.push('ACTION:DISPLAY');
  lines.push(`DESCRIPTION:${escapeText(activity.title || 'Напоминание')}`);
  lines.push('END:VALARM');

  lines.push('END:VEVENT');
  return lines.map(fold).join('\r\n');
}

function wrap(events) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Marshrut//Trip planner//RU',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    events.join('\r\n'),
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export function buildEventIcs(activity, trip) {
  return wrap([eventBlock(activity, trip)]);
}

export function buildTripIcs(trip) {
  const items = (trip.activities || [])
    .filter((a) => a.date)
    .sort((a, b) => `${a.date}${a.time || '99:99'}`.localeCompare(`${b.date}${b.time || '99:99'}`));

  if (!items.length) return '';
  return wrap(items.map((a) => eventBlock(a, trip)));
}

export function safeFileName(name) {
  return String(name || 'marshrut')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .slice(0, 60);
}

// На iOS надёжнее «Поделиться»: оттуда файл уходит в Календарь или Файлы.
export async function deliverIcs(filename, content) {
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });

  const file = new File([content], filename, { type: 'text/calendar' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    } catch {
      /* пользователь отменил — пробуем скачивание */
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return 'downloaded';
}
