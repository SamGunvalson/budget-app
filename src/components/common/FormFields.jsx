import { errorClass, inputClass, labelClass } from '../../utils/formClasses';

/** Labelled form field with an optional hint (hidden while there is an error). */
export function Field({ id, label, error, hint, children }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      {children}
      {hint && !error && <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{hint}</p>}
      {error && <p className={errorClass}>{error}</p>}
    </div>
  );
}

/** Text input with a leading "$"; the value is the raw text (parse with parseMoneyInput). */
export function MoneyInput({ id, value, onChange, placeholder = '0.00', ...rest }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-stone-400">$</span>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputClass} pl-7`}
        {...rest}
      />
    </div>
  );
}

/** Bordered group of fields with a legend and optional content above them. */
export function Fieldset({ legend, children, aside }) {
  return (
    <fieldset className="space-y-4 rounded-xl border border-stone-200/60 p-4 dark:border-stone-700/60">
      <legend className="px-1 text-sm font-semibold text-stone-800 dark:text-stone-200">{legend}</legend>
      {aside}
      {children}
    </fieldset>
  );
}
