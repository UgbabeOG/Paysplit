export interface AllocationRuleInput {
  id: string;
  name: string;
  destinationType: 'beneficiary' | 'savings';
  beneficiaryId: string | null;
  savingsWalletId: string | null;
  destinationLabel: string;
  ruleType: 'fixed' | 'percentage';
  fixedAmountKobo: number | null;
  percentageBps: number | null;
  priority: number;
  isActive: boolean;
  createdAt: string;
}

export interface ComputedAllocationItem {
  ruleId: string;
  ruleName: string;
  destinationType: 'beneficiary' | 'savings';
  beneficiaryId: string | null;
  savingsWalletId: string | null;
  destinationLabel: string;
  ruleType: 'fixed' | 'percentage';
  percentageBps: number | null;
  amountKobo: number;
  priority: number;
}

export interface AllocationPreviewResult {
  grossSalaryKobo: number;
  totalAllocatedKobo: number;
  remainingBalanceKobo: number;
  totalPercentageBps: number;
  activeRuleCount: number;
  skippedInactiveCount: number;
  roundingStrategy: 'floor_integer_kobo';
  isValid: boolean;
  validationErrors: string[];
  items: ComputedAllocationItem[];
}

/**
 * Deterministic, integer-kobo salary allocation engine.
 * - Percentage rules use gross incoming salary in kobo and basis points (10000 bps = 100.00%).
 * - Rounding strategy: integer floor division `(grossSalaryKobo * percentageBps) / 10000`.
 *   Any sub-kobo remainder remains unallocated in `remainingBalanceKobo` so no kobo is ever lost or minted.
 * - Rule ordering: `priority ASC, createdAt ASC, id ASC`.
 */
export function calculateAllocations(
  grossSalaryKobo: number,
  rules: AllocationRuleInput[],
): AllocationPreviewResult {
  const validationErrors: string[] = [];

  if (!Number.isSafeInteger(grossSalaryKobo) || grossSalaryKobo <= 0) {
    validationErrors.push('Incoming salary amount must be a positive integer in kobo.');
  }

  const activeRules = rules
    .filter((r) => r.isActive)
    .slice()
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.id.localeCompare(b.id);
    });

  const skippedInactiveCount = rules.length - activeRules.length;
  const items: ComputedAllocationItem[] = [];
  let totalAllocatedKobo = 0;
  let totalPercentageBps = 0;

  for (const rule of activeRules) {
    if (rule.destinationType === 'beneficiary' && !rule.beneficiaryId) {
      validationErrors.push(`Rule "${rule.name}" is missing a target beneficiary.`);
      continue;
    }
    if (rule.destinationType === 'savings' && !rule.savingsWalletId) {
      validationErrors.push(`Rule "${rule.name}" is missing a target savings wallet.`);
      continue;
    }

    let amountKobo = 0;

    if (rule.ruleType === 'fixed') {
      if (
        rule.fixedAmountKobo === null ||
        !Number.isSafeInteger(rule.fixedAmountKobo) ||
        rule.fixedAmountKobo <= 0
      ) {
        validationErrors.push(`Fixed rule "${rule.name}" must specify a positive integer kobo amount.`);
        continue;
      }
      amountKobo = rule.fixedAmountKobo;
    } else if (rule.ruleType === 'percentage') {
      if (
        rule.percentageBps === null ||
        !Number.isSafeInteger(rule.percentageBps) ||
        rule.percentageBps <= 0 ||
        rule.percentageBps > 10_000
      ) {
        validationErrors.push(`Percentage rule "${rule.name}" must be between 0.01% (1 bps) and 100% (10000 bps).`);
        continue;
      }
      totalPercentageBps += rule.percentageBps;
      if (Number.isSafeInteger(grossSalaryKobo) && grossSalaryKobo > 0) {
        amountKobo = Math.floor((grossSalaryKobo * rule.percentageBps) / 10_000);
      }
    } else {
      validationErrors.push(`Rule "${rule.name}" has an unsupported rule type.`);
      continue;
    }

    if (amountKobo <= 0) {
      validationErrors.push(`Rule "${rule.name}" resolves to 0 kobo for this salary amount.`);
      continue;
    }

    totalAllocatedKobo += amountKobo;
    items.push({
      ruleId: rule.id,
      ruleName: rule.name,
      destinationType: rule.destinationType,
      beneficiaryId: rule.beneficiaryId,
      savingsWalletId: rule.savingsWalletId,
      destinationLabel: rule.destinationLabel,
      ruleType: rule.ruleType,
      percentageBps: rule.percentageBps,
      amountKobo,
      priority: rule.priority,
    });
  }

  if (totalPercentageBps > 10_000) {
    validationErrors.push(
      `Combined percentage rules (${(totalPercentageBps / 100).toFixed(2)}%) exceed 100.00%.`,
    );
  }

  if (Number.isSafeInteger(grossSalaryKobo) && grossSalaryKobo > 0 && totalAllocatedKobo > grossSalaryKobo) {
    validationErrors.push(
      `Total allocations (${totalAllocatedKobo} kobo) exceed incoming salary (${grossSalaryKobo} kobo).`,
    );
  }

  const remainingBalanceKobo =
    Number.isSafeInteger(grossSalaryKobo) && grossSalaryKobo > 0
      ? Math.max(0, grossSalaryKobo - totalAllocatedKobo)
      : 0;

  return {
    grossSalaryKobo: Math.max(0, grossSalaryKobo),
    totalAllocatedKobo,
    remainingBalanceKobo,
    totalPercentageBps,
    activeRuleCount: activeRules.length,
    skippedInactiveCount,
    roundingStrategy: 'floor_integer_kobo',
    isValid: validationErrors.length === 0,
    validationErrors,
    items,
  };
}

export function formatNgnFromKobo(kobo: number): string {
  const naira = kobo / 100;
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(naira);
}
