// US federal tax figures used by the Retirement page (tax year 2026, Rev. Proc. 2025-32).
//
// The retirement engine works in today's dollars. Brackets, the standard
// deduction and capital-gains thresholds are indexed to inflation, so they stay
// fixed in real terms. The Social Security taxation thresholds and NIIT
// thresholds are NOT indexed, so the engine shrinks them by cumulative inflation.
//
// Sources:
//  - https://www.irs.gov/newsroom/irs-releases-tax-inflation-adjustments-for-tax-year-2026-including-amendments-from-the-one-big-beautiful-bill
//  - https://taxfoundation.org/data/all/federal/2026-tax-brackets/
//  - RMD divisors: IRS Uniform Lifetime Table (Treas. Reg. §1.401(a)(9)-9, effective 2022)
//
// All amounts are integer cents.

export const TAX_YEAR = 2026;

/** Ordinary-income brackets: [rate, upper bound of taxable income] (last bound Infinity). */
export const BRACKETS = {
  single: [
    [0.1, 12_400_00],
    [0.12, 50_400_00],
    [0.22, 105_700_00],
    [0.24, 201_775_00],
    [0.32, 256_225_00],
    [0.35, 640_600_00],
    [0.37, Infinity],
  ],
  mfj: [
    [0.1, 24_800_00],
    [0.12, 100_800_00],
    [0.22, 211_400_00],
    [0.24, 403_550_00],
    [0.32, 512_450_00],
    [0.35, 768_700_00],
    [0.37, Infinity],
  ],
};

export const STANDARD_DEDUCTION = { single: 16_100_00, mfj: 32_200_00 };

/** Extra standard deduction per person aged 65+ (permanent, indexed). */
export const AGE_65_DEDUCTION = { single: 2_050_00, mfj: 1_650_00 };

/**
 * Enhanced senior deduction (P.L. 119-21 §70103): $6,000 per person aged 65+
 * for tax years 2025–2028, each person's amount reduced by 6% of MAGI above
 * the threshold. Neither the amount nor the thresholds are indexed.
 * https://www.irs.gov/newsroom/working-families-tax-cuts-individuals-and-workers
 */
export const SENIOR_DEDUCTION = {
  amount: 6_000_00,
  phaseOutRate: 0.06,
  threshold: { single: 75_000_00, mfj: 150_000_00 },
  firstYear: 2025,
  lastYear: 2028,
};

/** Long-term capital gains: taxable-income ceilings of the 0% and 15% rates. */
export const CAPITAL_GAINS = {
  single: { zeroTop: 49_450_00, fifteenTop: 545_500_00 },
  mfj: { zeroTop: 98_900_00, fifteenTop: 613_700_00 },
};

/** Social Security taxation thresholds on provisional income (not indexed since 1984/1993). */
export const SS_THRESHOLDS = {
  single: { base: 25_000_00, adjusted: 34_000_00 },
  mfj: { base: 32_000_00, adjusted: 44_000_00 },
};

/** 3.8% net investment income tax on gains above these MAGI levels (not indexed). */
export const NIIT = { rate: 0.038, single: 200_000_00, mfj: 250_000_00 };

/** Early-withdrawal penalty on Traditional (and Roth earnings) before 59½. */
export const EARLY_PENALTY = 0.1;
export const PENALTY_FREE_AGE = 60; // whole-year approximation of 59½

/** RMD start age by birth year (SECURE 2.0). */
export function rmdStartAge(birthYear) {
  if (birthYear == null) return 75;
  if (birthYear >= 1960) return 75;
  if (birthYear >= 1951) return 73;
  return 72;
}

/** Uniform Lifetime Table divisors, ages 72–120. */
const RMD_DIVISORS = [
  27.4, 26.5, 25.5, 24.6, 23.7, 22.9, 22.0, 21.1, 20.2, 19.4, // 72–81
  18.5, 17.7, 16.8, 16.0, 15.2, 14.4, 13.7, 12.9, 12.2, 11.5, // 82–91
  10.8, 10.1, 9.5, 8.9, 8.4, 7.8, 7.3, 6.8, 6.4, 6.0, // 92–101
  5.6, 5.2, 4.9, 4.6, 4.3, 4.1, 3.9, 3.7, 3.5, 3.4, // 102–111
  3.3, 3.1, 3.0, 2.9, 2.8, 2.7, 2.5, 2.3, 2.0, // 112–120
];

export function rmdDivisor(age) {
  if (age < 72) return null;
  return RMD_DIVISORS[Math.min(age, 120) - 72];
}

/** Bracket-fill targets offered in the UI: label and top of taxable income (cents, by status). */
export const FILL_TARGETS = {
  deduction: { label: 'Standard deduction only (0% tax)', top: () => 0 },
  10: { label: 'Top of the 10% bracket', top: (s) => BRACKETS[s][0][1] },
  12: { label: 'Top of the 12% bracket', top: (s) => BRACKETS[s][1][1] },
  22: { label: 'Top of the 22% bracket', top: (s) => BRACKETS[s][2][1] },
  24: { label: 'Top of the 24% bracket', top: (s) => BRACKETS[s][3][1] },
};
