import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateAllocations, type AllocationRuleInput } from '../src/server/domain/allocationEngine.ts';

function makeRule(overrides: Partial<AllocationRuleInput>): AllocationRuleInput {
  return {
    id: overrides.id ?? '00000000-0000-4000-8000-000000000001',
    name: overrides.name ?? 'Rule',
    destinationType: overrides.destinationType ?? 'beneficiary',
    beneficiaryId:
      overrides.destinationType === 'savings' ? null : (overrides.beneficiaryId ?? 'ben-1'),
    savingsWalletId:
      overrides.destinationType === 'savings' ? (overrides.savingsWalletId ?? 'sav-1') : null,
    destinationLabel: overrides.destinationLabel ?? 'Destination',
    ruleType: overrides.ruleType ?? 'fixed',
    fixedAmountKobo: overrides.fixedAmountKobo ?? null,
    percentageBps: overrides.percentageBps ?? null,
    priority: overrides.priority ?? 1,
    isActive: overrides.isActive ?? true,
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00Z',
  };
}

test('fixed allocation calculates exact kobo and remaining balance', () => {
  const res = calculateAllocations(60_000_000, [
    makeRule({ id: 'r1', name: 'Mother', ruleType: 'fixed', fixedAmountKobo: 10_000_000, priority: 1 }),
    makeRule({ id: 'r2', name: 'Brother', ruleType: 'fixed', fixedAmountKobo: 5_000_000, priority: 2 }),
  ]);

  assert.equal(res.isValid, true);
  assert.equal(res.totalAllocatedKobo, 15_000_000);
  assert.equal(res.remainingBalanceKobo, 45_000_000);
});

test('percentage allocation computes basis points against gross salary', () => {
  const res = calculateAllocations(60_000_000, [
    makeRule({ id: 'r1', name: 'Tithe', ruleType: 'percentage', percentageBps: 1000, priority: 1 }),
  ]);

  assert.equal(res.isValid, true);
  assert.equal(res.items[0].amountKobo, 6_000_000);
  assert.equal(res.remainingBalanceKobo, 54_000_000);
});

test('mixed rules match the ₦600,000 example accurately', () => {
  const res = calculateAllocations(60_000_000, [
    makeRule({ id: 'r1', name: 'Beneficiary 10%', ruleType: 'percentage', percentageBps: 1000, priority: 1 }),
    makeRule({ id: 'r2', name: 'Mother', ruleType: 'fixed', fixedAmountKobo: 10_000_000, priority: 2 }),
    makeRule({ id: 'r3', name: 'Brother', ruleType: 'fixed', fixedAmountKobo: 5_000_000, priority: 3 }),
    makeRule({
      id: 'r4',
      name: 'Savings',
      destinationType: 'savings',
      ruleType: 'fixed',
      fixedAmountKobo: 20_000_000,
      priority: 4,
    }),
  ]);

  assert.equal(res.isValid, true);
  assert.equal(res.totalAllocatedKobo, 41_000_000);
  assert.equal(res.remainingBalanceKobo, 19_000_000);
  assert.equal(res.totalAllocatedKobo + res.remainingBalanceKobo, 60_000_000);
});

test('floor rounding preserves exact kobo conservation without floating-point drift', () => {
  // 33.33% (3333 bps) of 10,001 kobo = floor(33,333,333 / 10000) = 3333 kobo
  const res = calculateAllocations(10_001, [
    makeRule({ id: 'r1', ruleType: 'percentage', percentageBps: 3333 }),
  ]);

  assert.equal(res.isValid, true);
  assert.equal(res.items[0].amountKobo, 3333);
  assert.equal(res.remainingBalanceKobo, 6668);
  assert.equal(res.totalAllocatedKobo + res.remainingBalanceKobo, 10_001);
});

test('skips unfundable rules in priority order and preserves remaining balance', () => {
  const res = calculateAllocations(10_000_000, [
    makeRule({ id: 'r1', name: 'Rent', ruleType: 'fixed', fixedAmountKobo: 7_000_000, priority: 1 }),
    makeRule({ id: 'r2', name: 'Vault', destinationType: 'savings', ruleType: 'fixed', fixedAmountKobo: 4_000_000, priority: 2 }),
  ]);

  assert.equal(res.isValid, true);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].ruleId, 'r1');
  assert.equal(res.skippedInsufficientFundsCount, 1);
  assert.equal(res.skippedItems[0].ruleId, 'r2');
  assert.equal(res.skippedItems[0].status, 'skipped_insufficient_funds');
  assert.equal(res.totalAllocatedKobo, 7_000_000);
  assert.equal(res.remainingBalanceKobo, 3_000_000);
  assert.equal(res.totalAllocatedKobo + res.remainingBalanceKobo, 10_000_000);
});

test('continues evaluating lower-priority fundable rules after skipping an unfundable rule', () => {
  const res = calculateAllocations(8_000_000, [
    makeRule({ id: 'r1', name: 'P1 60k', ruleType: 'fixed', fixedAmountKobo: 6_000_000, priority: 1 }),
    makeRule({ id: 'r2', name: 'P2 50k', ruleType: 'fixed', fixedAmountKobo: 5_000_000, priority: 2 }),
    makeRule({ id: 'r3', name: 'P3 20k', destinationType: 'savings', ruleType: 'fixed', fixedAmountKobo: 2_000_000, priority: 3 }),
  ]);

  assert.equal(res.isValid, true);
  assert.deepEqual(
    res.items.map((i) => i.ruleId),
    ['r1', 'r3'],
  );
  assert.deepEqual(
    res.skippedItems.map((i) => i.ruleId),
    ['r2'],
  );
  assert.equal(res.totalAllocatedKobo, 8_000_000);
  assert.equal(res.remainingBalanceKobo, 0);
});

test('supports exact 100% allocation with zero remaining balance', () => {
  const res = calculateAllocations(50_000_000, [
    makeRule({ id: 'r1', ruleType: 'percentage', percentageBps: 4000, priority: 1 }),
    makeRule({
      id: 'r2',
      destinationType: 'savings',
      ruleType: 'fixed',
      fixedAmountKobo: 30_000_000,
      priority: 2,
    }),
  ]);

  assert.equal(res.isValid, true);
  assert.equal(res.totalAllocatedKobo, 50_000_000);
  assert.equal(res.remainingBalanceKobo, 0);
});

test('skips inactive rules cleanly', () => {
  const res = calculateAllocations(20_000_000, [
    makeRule({ id: 'r1', ruleType: 'fixed', fixedAmountKobo: 5_000_000, isActive: true }),
    makeRule({ id: 'r2', ruleType: 'fixed', fixedAmountKobo: 99_000_000, isActive: false }),
  ]);

  assert.equal(res.isValid, true);
  assert.equal(res.skippedInactiveCount, 1);
  assert.equal(res.totalAllocatedKobo, 5_000_000);
  assert.equal(res.remainingBalanceKobo, 15_000_000);
});

test('rejects invalid salary or rule values', () => {
  const badSalary = calculateAllocations(0, []);
  assert.equal(badSalary.isValid, false);

  const badRule = calculateAllocations(10_000_000, [
    makeRule({ id: 'r1', ruleType: 'percentage', percentageBps: 12000 }),
  ]);
  assert.equal(badRule.isValid, false);
});
