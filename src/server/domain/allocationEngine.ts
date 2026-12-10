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
  status?: 'active' | 'paused' | 'draft';
  destinationCategory?: string;
  destinationActive?: boolean;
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
  status: 'funded' | 'skipped_insufficient_funds';
  skipReason?: string;
}

export interface AllocationPreviewResult {
  grossSalaryKobo: number;
  totalAllocatedKobo: number;
  remainingBalanceKobo: number;
  totalPercentageBps: number;
  activeRuleCount: number;
  skippedInactiveCount: number;
  skippedInsufficientFundsCount: number;
  roundingStrategy: 'floor_integer_kobo';
  isValid: boolean;
  validationErrors: string[];
  items: ComputedAllocationItem[];
  skippedItems: ComputedAllocationItem[];
}

/**
 * Deterministic, integer-kobo salary allocation engine.
 * - Evaluates active rules strictly in `priority ASC, createdAt ASC, id ASC` order.
 * - Percentage rules compute `Math.floor((grossSalaryKobo * percentageBps) / 10000)`.
 * - Predictable insufficient-funds handling: if a rule's amount exceeds the remaining
 *   salary balance at its priority step, that rule is recorded in `skippedItems` with
 *   `status: 'skipped_insufficient_funds'`, subsequent lower-priority fundable rules still
 *   execute, and any unallocated remainder stays in `remainingBalanceKobo` (collection account).
 */
export function calculateAllocations(
  grossSalaryKobo: number,
  rules: AllocationRuleInput[],
): AllocationPreviewResult {
  const validationErrors: string[] = [];
  const validSalary = Number.isSafeInteger(grossSalaryKobo) && grossSalaryKobo > 0;

  if (!validSalary) {
    validationErrors.push('Incoming salary amount must be a positive integer in kobo.');
  }

  const activeRules = rules
    .filter((r) => r.isActive && r.destinationActive !== false)
    .slice()
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.id.localeCompare(b.id);
    });

  const skippedInactiveCount = rules.length - activeRules.length;
  const items: ComputedAllocationItem[] = [];
  const skippedItems: ComputedAllocationItem[] = [];
  let totalAllocatedKobo = 0;
  let totalPercentageBps = 0;
  let availableKobo = validSalary ? grossSalaryKobo : 0;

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
      if (validSalary) {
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

    if (validSalary && amountKobo > availableKobo) {
      skippedItems.push({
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
        status: 'skipped_insufficient_funds',
        skipReason: `Required ${formatNgnFromKobo(amountKobo)} exceeds remaining ${formatNgnFromKobo(availableKobo)}.`,
      });
      continue;
    }

    availableKobo -= amountKobo;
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
      status: 'funded',
    });
  }

  if (totalPercentageBps > 10_000) {
    validationErrors.push(
      `Combined percentage rules (${(totalPercentageBps / 100).toFixed(2)}%) exceed 100.00%.`,
    );
  }

  const remainingBalanceKobo = validSalary ? Math.max(0, grossSalaryKobo - totalAllocatedKobo) : 0;

  return {
    grossSalaryKobo: Math.max(0, grossSalaryKobo),
    totalAllocatedKobo,
    remainingBalanceKobo,
    totalPercentageBps,
    activeRuleCount: activeRules.length,
    skippedInactiveCount,
    skippedInsufficientFundsCount: skippedItems.length,
    roundingStrategy: 'floor_integer_kobo',
    isValid: validationErrors.length === 0,
    validationErrors,
    items,
    skippedItems,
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
