import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_ASSUMPTIONS,
  defaultModel,
  duplicateScenario,
  evaluateScenario,
  formatBp,
  isPlanReady,
  newScenario,
  normalizeRetirementPlan,
  parsePercentToBp,
  removeScenario,
  scenarioInputs,
  upsertScenario,
  validateSetup,
} from '../src/utils/retirementPlan.js';
import { HISTORICAL_RETURNS } from '../src/data/historicalReturns.js';

test('an empty preference normalizes to a usable default plan', () => {
  for (const raw of [null, undefined, {}, 'junk', { scenarios: 'x' }]) {
    const plan = normalizeRetirementPlan(raw);
    assert.equal(plan.me.birth_year, null);
    assert.equal(plan.me.end_age, 95);
    assert.equal(plan.partner, null);
    assert.equal(plan.account_ids, null);
    assert.deepEqual(plan.assumptions, DEFAULT_ASSUMPTIONS);
    assert.equal(plan.target_success_pct, 95);
    assert.equal(plan.scenarios.length, 1);
    assert.equal(plan.active_scenario_id, plan.scenarios[0].id);
    assert.equal(plan.scenarios[0].annual_spending, null);
    assert.deepEqual(plan.scenarios[0].spending_model, { type: 'constant' });
    assert.equal(isPlanReady(plan), false);
  }
});

test('normalization clamps values and fills model defaults', () => {
  const plan = normalizeRetirementPlan({
    me: { birth_year: '1990', end_age: 500 },
    assumptions: { stock_pct: 140, swr_bp: 'x' },
    target_success_pct: 10,
    scenarios: [
      { id: 'a', name: '  ', annual_spending: -5, retire_age: '50', spending_model: { type: 'percent' },
        income_streams: [{ name: 'SS', annual: 2400000, inflation_adjusted: false }, null] },
      { id: 'b', spending_model: { type: 'bogus' } },
    ],
    active_scenario_id: 'b',
  });
  assert.equal(plan.me.birth_year, 1990);
  assert.equal(plan.me.end_age, 120);
  assert.equal(plan.assumptions.stock_pct, 100);
  assert.equal(plan.assumptions.swr_bp, 400);
  assert.equal(plan.target_success_pct, 50);
  const [a, b] = plan.scenarios;
  assert.equal(a.name, 'Scenario');
  assert.equal(a.annual_spending, 0);
  assert.equal(a.retire_age, 50);
  assert.deepEqual(a.spending_model, { type: 'percent', rate_bp: 400, floor_pct: 70 });
  assert.equal(a.income_streams.length, 1);
  assert.equal(a.income_streams[0].owner, 'me');
  assert.equal(a.income_streams[0].start_age, 67);
  assert.equal(a.income_streams[0].inflation_adjusted, false);
  assert.deepEqual(b.spending_model, { type: 'constant' });
  assert.equal(plan.active_scenario_id, 'b');
  assert.deepEqual(defaultModel('guardrails'), { type: 'guardrails', band_pct: 20, adjust_pct: 10, floor_pct: 75 });
});

test('validateSetup checks birth years and end ages', () => {
  const plan = normalizeRetirementPlan({ me: { birth_year: 1990 } });
  assert.deepEqual(validateSetup(plan, 2026), {});
  assert.ok(validateSetup(normalizeRetirementPlan({}), 2026).birth_year);
  assert.ok(validateSetup(normalizeRetirementPlan({ me: { birth_year: 1920, end_age: 100 } }), 2026).end_age);
  const withPartner = normalizeRetirementPlan({ me: { birth_year: 1990 }, partner: { birth_year: 2030 } });
  assert.ok(validateSetup(withPartner, 2026).partner_birth_year);
});

test('scenario edits keep one active scenario and never remove the last', () => {
  let plan = normalizeRetirementPlan({});
  const first = plan.scenarios[0].id;
  plan = upsertScenario(plan, { ...newScenario('Lean'), annual_spending: 30_000_00 });
  assert.equal(plan.scenarios.length, 2);
  assert.equal(plan.active_scenario_id, plan.scenarios[1].id);
  plan = upsertScenario(plan, { ...plan.scenarios[1], name: 'Lean FIRE' });
  assert.equal(plan.scenarios.length, 2);
  assert.equal(plan.scenarios[1].name, 'Lean FIRE');
  plan = duplicateScenario(plan, plan.scenarios[1].id);
  assert.equal(plan.scenarios[2].name, 'Lean FIRE (copy)');
  assert.notEqual(plan.scenarios[2].id, plan.scenarios[1].id);
  plan = removeScenario(plan, plan.active_scenario_id);
  assert.equal(plan.scenarios.length, 2);
  assert.equal(plan.active_scenario_id, first);
  plan = removeScenario(removeScenario(plan, plan.scenarios[1].id), first);
  assert.equal(plan.scenarios.length, 1);
});

test('scenarioInputs uses actuals unless overridden and folds in the partner', () => {
  const plan = normalizeRetirementPlan({
    me: { birth_year: 1990, end_age: 90 },
    partner: { birth_year: 1992, end_age: 95, portfolio: 50_000_00, annual_savings: 10_000_00 },
    scenarios: [{ id: 's', income_streams: [
      { owner: 'me', start_age: 67, annual: 20_000_00 },
      { owner: 'partner', start_age: 67, annual: 15_000_00 },
    ] }],
  });
  const ctx = { currentYear: 2026, portfolio: 200_000_00, actualSpending: 45_000_00, actualSavings: 25_000_00 };
  const inputs = scenarioInputs(plan, plan.scenarios[0], ctx);
  assert.deepEqual(inputs.people, [{ age: 36, endAge: 90 }, { age: 34, endAge: 95 }]);
  assert.equal(inputs.portfolio, 250_000_00);
  assert.equal(inputs.annualSavings, 35_000_00);
  assert.equal(inputs.spending, 45_000_00);
  assert.equal(inputs.yearsToRetire, undefined);
  assert.deepEqual(inputs.incomes.map((s) => s.person), [0, 1]);

  const override = scenarioInputs(plan, { ...plan.scenarios[0], annual_spending: 30_000_00, annual_savings: 0, retire_age: 50 }, ctx);
  assert.equal(override.spending, 30_000_00);
  assert.equal(override.annualSavings, 10_000_00);
  assert.equal(override.yearsToRetire, 14);

  // Without a partner, partner-owned streams are ignored.
  const solo = scenarioInputs({ ...plan, partner: null }, plan.scenarios[0], ctx);
  assert.equal(solo.people.length, 1);
  assert.equal(solo.incomes.length, 1);
  // Negative actual savings (spent more than earned) count as zero.
  assert.equal(scenarioInputs({ ...plan, partner: null }, plan.scenarios[0], { ...ctx, actualSavings: -5 }).annualSavings, 0);
});

test('evaluateScenario solves the retirement year when none is set', () => {
  const plan = normalizeRetirementPlan({ me: { birth_year: 1990 } });
  const ctx = { currentYear: 2026, portfolio: 300_000_00, actualSpending: 50_000_00, actualSavings: 40_000_00 };
  const solved = evaluateScenario(plan, plan.scenarios[0], ctx, HISTORICAL_RETURNS);
  assert.equal(solved.retireSolved, true);
  assert.equal(solved.unreachable, false);
  assert.equal(solved.retireAt, solved.earliest.yearsToRetire);
  assert.ok(solved.historical.successRate >= 0.95);
  assert.ok(solved.maxSpending >= 50_000_00);

  const fixed = evaluateScenario(plan, { ...plan.scenarios[0], retire_age: 40 }, ctx, HISTORICAL_RETURNS);
  assert.equal(fixed.retireSolved, false);
  assert.equal(fixed.retireAt, 4);
  assert.ok(fixed.historical.successRate < 0.95);

  const broke = evaluateScenario(plan, plan.scenarios[0], { ...ctx, portfolio: 0, actualSavings: 0 }, HISTORICAL_RETURNS);
  assert.equal(broke.unreachable, true);
  assert.equal(broke.retireAt, 65 - 36);
});

test('percent input parsing', () => {
  assert.equal(parsePercentToBp('4'), 400);
  assert.equal(parsePercentToBp(' 3.25% '), 325);
  assert.equal(parsePercentToBp('-1'), -100);
  for (const bad of ['', 'x', '-', '.', '1..2']) assert.equal(parsePercentToBp(bad), null);
  assert.equal(formatBp(325), '3.25');
  assert.equal(formatBp(400), '4');
  assert.equal(formatBp(null), '');
});

test('tax settings normalize with sensible defaults', () => {
  const plan = normalizeRetirementPlan({});
  assert.equal(plan.tax.enabled, true);
  assert.equal(plan.tax.filing_status, null);
  assert.equal(plan.tax.state_rate_bp, 0);
  assert.equal(plan.tax.contribution_mix, null);
  assert.deepEqual(plan.scenarios[0].withdrawal_strategy, { type: 'conventional' });
  const odd = normalizeRetirementPlan({
    tax: { filing_status: 'x', state_rate_bp: 99999, contribution_mix: { tx: 50, tr: 20 }, accounts: { a: { treatment: 'bogus', basis_pct: 150 } } },
    scenarios: [{ withdrawal_strategy: { type: 'fill', bracket_top: '99' }, income_streams: [{ name: 'Pension' }, { name: 'Social Security' }] }],
  });
  assert.equal(odd.tax.filing_status, null);
  assert.equal(odd.tax.state_rate_bp, 1500);
  assert.equal(odd.tax.contribution_mix, null); // must sum to 100
  assert.deepEqual(odd.tax.accounts.a, { treatment: 'taxable', roth_pct: 0, basis_pct: 100 });
  assert.deepEqual(odd.scenarios[0].withdrawal_strategy, { type: 'fill', bracket_top: '12' });
  assert.deepEqual(odd.scenarios[0].income_streams.map((s) => s.kind), ['ordinary', 'social_security']);
});

test('scenarioInputs splits accounts into tax buckets', () => {
  const plan = normalizeRetirementPlan({
    me: { birth_year: 1990 },
    partner: { birth_year: 1991, portfolio: 10_000_00 },
    tax: {
      state_rate_bp: 450,
      accounts: { k: { treatment: 'traditional', roth_pct: 25, basis_pct: 40 }, r: { treatment: 'roth', basis_pct: 50 } },
      partner_treatment: { treatment: 'hsa' },
    },
    scenarios: [{ id: 's', withdrawal_strategy: { type: 'ladder', bracket_top: '12' } }],
  });
  const ctx = {
    currentYear: 2026, portfolio: 0, actualSpending: 40_000_00, actualSavings: 10_000_00,
    accounts: [
      { id: 'k', type: 'retirement', balance: 100_000_00 },
      { id: 'r', type: 'retirement', balance: 20_000_00 },
      { id: 'b', type: 'brokerage', balance: 50_000_00 },
    ],
  };
  const inputs = scenarioInputs(plan, plan.scenarios[0], ctx);
  // 401(k): 75k Traditional, 25k Roth (40% basis); Roth 20k (50% basis); brokerage default 60% basis; partner HSA.
  assert.deepEqual(inputs.buckets, { tx: 50_000_00, txb: 30_000_00, tr: 75_000_00, ro: 45_000_00, rob: 20_000_00, hs: 10_000_00 });
  assert.equal(inputs.tax.status, 'mfj');
  assert.equal(inputs.tax.stateRate, 0.045);
  assert.equal(inputs.tax.rmdAge, 75);
  assert.deepEqual(inputs.tax.strategy, { type: 'ladder', bracket_top: '12' });
  const total = 180_000_00;
  assert.equal(inputs.mix.tr, 75_000_00 / total);

  const off = scenarioInputs({ ...plan, tax: { ...plan.tax, enabled: false } }, plan.scenarios[0], ctx);
  assert.equal(off.tax, undefined);
  const fixedMix = scenarioInputs({ ...plan, tax: { ...plan.tax, contribution_mix: { tx: 0, tr: 50, ro: 50, hs: 0 } } }, plan.scenarios[0], ctx);
  assert.deepEqual(fixedMix.mix, { tx: 0, tr: 0.5, ro: 0.5, hs: 0 });
});
