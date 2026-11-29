// Display helpers shared by the Retirement page components.

export { inputClass, labelClass, errorClass, panelClass, sectionLabelClass, centsToField } from '../home/homeFormat';

/** 0.9675 → "97%"; values just under 100% never round up to it. */
export function formatSuccess(rate) {
  if (rate == null) return '—';
  const pct = rate * 100;
  if (pct < 100 && pct > 99) return '99%';
  return `${Math.round(pct)}%`;
}

/** "Age 52 · 2042" for a retirement `yearsFromNow` from `age` in `currentYear`. */
export function formatRetireAt(age, yearsFromNow, currentYear) {
  if (yearsFromNow === 0) return 'Now';
  return `Age ${age + yearsFromNow} · ${currentYear + yearsFromNow}`;
}

/** 13 → "13 years"; 1 → "1 year". */
export function formatYears(n) {
  return `${n} year${n === 1 ? '' : 's'}`;
}

/** Retirement-page chart colors (palette series hexes, see constants/palette.js). */
export const RETIRE_COLORS = {
  median: 'var(--app-income)',
  band: '#2a9d9a', // teal
  worst: '#c0607a', // rose
  target: '#eeb444', // gold: the FI number line
};
