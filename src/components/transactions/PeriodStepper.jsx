import { useEffect, useRef, useState } from 'react';
import { getMonthName } from '../../utils/helpers';
import { fromMonthIndex, monthIndexLabel, toMonthIndex } from '../../utils/periodWindow';
import { buttonClasses } from '../../utils/buttonClasses';

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

const ICON_BUTTON =
  'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:opacity-30 dark:text-stone-400 dark:hover:bg-stone-700 dark:hover:text-stone-100';

function Chevron({ direction }) {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d={{ left: 'M15.75 19.5L8.25 12l7.5-7.5', right: 'M8.25 4.5l7.5 7.5-7.5 7.5', down: 'M19.5 8.25l-7.5 7.5-7.5-7.5' }[direction]}
      />
    </svg>
  );
}

function optionClass(selected, current) {
  const tone = selected
    ? 'bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900'
    : 'text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-stone-700';
  return `min-h-10 rounded-lg px-2 text-sm font-medium tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${tone} ${
    current && !selected ? 'ring-1 ring-inset ring-amber-500' : ''
  }`;
}

/**
 * Previous / next arrows around a period label that opens a picker, plus Today.
 *
 * @param {{
 *   unit: 'month' | 'year',
 *   monthIndex: number,               // selected month (see utils/periodWindow)
 *   years: number[],                  // selectable years, ascending
 *   onChange: (monthIndex: number) => void,
 *   onToday: () => void,
 * }} props
 */
export default function PeriodStepper({ unit, monthIndex, years, onChange, onToday }) {
  const { month, year } = fromMonthIndex(monthIndex);
  const [open, setOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(year);
  const rootRef = useRef(null);
  const labelRef = useRef(null);
  const now = new Date();
  const currentIndex = toMonthIndex(now.getMonth() + 1, now.getFullYear());
  const step = unit === 'year' ? 12 : 1;

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e) => {
      if (!rootRef.current?.contains(e.target)) setOpen(false);
    };
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      labelRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const choose = (index) => {
    setOpen(false);
    labelRef.current?.focus();
    onChange(index);
  };

  return (
    <div className="flex items-center gap-2">
      <div
        ref={rootRef}
        className="relative flex items-center rounded-xl border border-stone-200 bg-white shadow-sm mobile:flex-1 dark:border-stone-700 dark:bg-stone-800"
      >
        <button type="button" className={ICON_BUTTON} aria-label={`Previous ${unit}`} onClick={() => onChange(monthIndex - step)}>
          <Chevron direction="left" />
        </button>
        <button
          ref={labelRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            setPickerYear(year);
            setOpen((v) => !v);
          }}
          className="inline-flex h-10 min-w-44 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-stone-900 hover:bg-stone-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 mobile:min-w-0 mobile:flex-1 dark:text-stone-100 dark:hover:bg-stone-700"
        >
          <span aria-live="polite" className="whitespace-nowrap">
            {unit === 'year' ? year : (
              <>
                <span className="max-[430px]:hidden">{monthIndexLabel(monthIndex)}</span>
                <span className="min-[430px]:hidden">{getMonthName(month).slice(0, 3)} {year}</span>
              </>
            )}
          </span>
          <Chevron direction="down" />
        </button>
        <button type="button" className={ICON_BUTTON} aria-label={`Next ${unit}`} onClick={() => onChange(monthIndex + step)}>
          <Chevron direction="right" />
        </button>

        {open && (
          <div
            role="dialog"
            aria-label={`Choose a ${unit}`}
            className="absolute left-1/2 top-full z-30 mt-2 w-72 -translate-x-1/2 max-[430px]:left-0 max-[430px]:translate-x-0 rounded-2xl border border-stone-200 bg-white p-3 shadow-lg dark:border-stone-700 dark:bg-stone-800"
          >
            {unit === 'year' ? (
              <div className="grid max-h-64 grid-cols-3 gap-1 overflow-y-auto">
                {years.map((y) => (
                  <button
                    key={y}
                    type="button"
                    aria-pressed={y === year}
                    className={optionClass(y === year, y === now.getFullYear())}
                    onClick={() => choose(toMonthIndex(month, y))}
                  >
                    {y}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <div className="mb-2 flex items-center justify-between">
                  <button type="button" className={ICON_BUTTON} aria-label="Previous year" disabled={pickerYear <= years[0]} onClick={() => setPickerYear((y) => y - 1)}>
                    <Chevron direction="left" />
                  </button>
                  <span aria-live="polite" className="text-sm font-semibold tabular-nums text-stone-900 dark:text-stone-100">{pickerYear}</span>
                  <button type="button" className={ICON_BUTTON} aria-label="Next year" disabled={pickerYear >= years[years.length - 1]} onClick={() => setPickerYear((y) => y + 1)}>
                    <Chevron direction="right" />
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {MONTHS.map((m) => {
                    const index = toMonthIndex(m, pickerYear);
                    return (
                      <button
                        key={m}
                        type="button"
                        aria-label={monthIndexLabel(index)}
                        aria-pressed={index === monthIndex}
                        className={optionClass(index === monthIndex, index === currentIndex)}
                        onClick={() => choose(index)}
                      >
                        {getMonthName(m).slice(0, 3)}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      <button type="button" onClick={onToday} className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'h-10' })}>
        Today
      </button>
    </div>
  );
}
