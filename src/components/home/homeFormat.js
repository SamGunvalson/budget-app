// Shared display helpers and form styles for the Home tab components.

/** "2050-01-01" → "Jan 2050" (local date, no UTC shift). */
export function formatMonth(dateStr) {
  if (!dateStr) return '—';
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

/** 27 → "2 yrs 3 mos"; 5 → "5 mos". */
export function formatDuration(months) {
  const m = Math.abs(months);
  const years = Math.floor(m / 12);
  const rest = m % 12;
  const parts = [];
  if (years) parts.push(`${years} yr${years === 1 ? '' : 's'}`);
  if (rest || !years) parts.push(`${rest} mo${rest === 1 ? '' : 's'}`);
  return parts.join(' ');
}

/** Cents → plain dollar string for an input field ("" for null). */
export function centsToField(cents) {
  if (cents == null) return '';
  return (cents / 100).toFixed(2).replace(/\.00$/, '');
}

/** Payment component colors (palette series hexes, see constants/palette.js). */
export const PAYMENT_PARTS = [
  { key: 'principal', label: 'Principal', color: '#2a9d9a' },
  { key: 'extra', label: 'Extra principal', color: '#7a8f3a' },
  { key: 'interest', label: 'Interest', color: '#c0607a' },
  { key: 'tax', label: 'Property tax', color: '#4f86c6' },
  { key: 'insurance', label: 'Insurance', color: '#5c6bc0' },
  { key: 'pmi', label: 'PMI', color: '#a0715a' },
  { key: 'hoa', label: 'HOA', color: '#9a6b9e' },
];

export const inputClass =
  'w-full rounded-xl border border-stone-200 bg-white px-4 py-1.5 sm:py-2.5 text-sm text-stone-900 shadow-sm transition-all focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100';
export const labelClass = 'mb-1 sm:mb-1.5 block text-sm font-medium text-stone-700 dark:text-stone-300';
export const errorClass = 'mt-1 text-xs text-red-500';
export const panelClass =
  'rounded-2xl border border-stone-200/60 bg-white p-4 shadow-sm sm:p-6 dark:border-stone-700/60 dark:bg-stone-800';
export const sectionLabelClass =
  'px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-600 dark:text-stone-300';
