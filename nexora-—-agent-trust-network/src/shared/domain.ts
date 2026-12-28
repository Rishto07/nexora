import type {
  AgentProfile,
  DiscoveryCandidateDecision,
  DiscoveryQuery,
  DiscoveryResult,
  ProcurementRequirements,
  ReputationEventType,
  SupplierCostCalculation,
  SupplierQuotation,
  TaskState,
} from './types';

/**
 * Deterministic canonical JSON serialization with sorted object keys.
 * Ensures identical payloads produce byte-for-byte identical hashes and signatures.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return (
    '{' +
    sortedKeys
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',') +
    '}'
  );
}

/** Integer-paise conversion (1 INR = 100 paise). Avoids IEEE-754 float drift. */
export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) {
    throw new Error(`Invalid monetary value: ${rupees}`);
  }
  return Math.round(rupees * 100);
}

/** Formats integer paise using Indian numbering system (e.g. ₹12,00,000.00). */
export function formatINRFromPaise(paise: number, showDecimals = false): string {
  const negative = paise < 0;
  const absPaise = Math.abs(Math.round(paise));
  const rupees = Math.floor(absPaise / 100);
  const remPaise = absPaise % 100;

  const str = rupees.toString();
  let formatted = str;
  if (str.length > 3) {
    const lastThree = str.slice(-3);
    const rest = str.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    formatted = `${rest},${lastThree}`;
  }
  const sign = negative ? '-' : '';
  if (showDecimals || remPaise > 0) {
    return `${sign}₹${formatted}.${remPaise.toString().padStart(2, '0')}`;
  }
  return `${sign}₹${formatted}`;
}

export function formatINRFromRupees(rupees: number): string {
  return formatINRFromPaise(rupeesToPaise(rupees));
}

/**
 * Renders canonical synthetic quotation text directly from the typed supplier record.
 * Establishes a single authoritative source representation to prevent structured/text drift.
 */
export function renderCanonicalQuotationText(s: Omit<SupplierQuotation, 'rawDocumentText'>): string {
  const pricingLine = s.advertisedPriceExcludesCharges
    ? `Advertised Price: ₹${s.unitPriceRupees.toLocaleString('en-IN')} per unit (excludes statutory taxes & charges).`
    : `Unit Price: ₹${s.unitPriceRupees.toLocaleString('en-IN')} per unit.`;
  const setupText = s.setupFeeRupees > 0
    ? `Setup/provisioning fee: ₹${s.setupFeeRupees.toLocaleString('en-IN')} flat.`
    : `Setup/provisioning fee: ₹0.`;
  return `[SYNTHETIC QUOTATION — ${s.documentRef}]
Vendor: ${s.supplierName} (Fictional Test Vendor)
Supplier ID: ${s.id}
Product: ${s.modelName}
Processor: ${s.processor} | RAM: ${s.ramGb} GB | Storage: ${s.storageGb} GB ${s.storageType}
Warranty: ${s.warrantyMonths} months
${pricingLine}
GST: ${s.gstPercent}%
Delivery Charge: ₹${s.deliveryChargeRupees.toLocaleString('en-IN')}
${setupText}
Delivery Timeline: ${s.deliveryDays} calendar days from PO.
Eligible Vendor: ${s.eligibleVendor ? 'Yes' : 'No'}
Note: Synthetic record — do not contact or pay.`;
}

/**
 * Detects contradictions between structured supplier fields and raw quotation text.
 * Never silently chooses between conflicting values.
 */
export function detectSupplierSourceContradictions(s: SupplierQuotation): string[] {
  const issues: string[] = [];
  const text = s.rawDocumentText ?? '';
  if (!text.trim()) {
    issues.push(`${s.id}: rawDocumentText is empty`);
    return issues;
  }

  if (!text.includes(s.documentRef)) {
    issues.push(`${s.id}: rawDocumentText does not contain documentRef "${s.documentRef}"`);
  }

  const ramMatch = text.match(/RAM:\s*(\d+)\s*GB/i);
  if (ramMatch && Number(ramMatch[1]) !== s.ramGb) {
    issues.push(`${s.id}: RAM mismatch (structured=${s.ramGb}GB, document=${ramMatch[1]}GB)`);
  }

  const storageMatch = text.match(/Storage:\s*(\d+)\s*GB/i);
  if (storageMatch && Number(storageMatch[1]) !== s.storageGb) {
    issues.push(
      `${s.id}: Storage capacity mismatch (structured=${s.storageGb}GB, document=${storageMatch[1]}GB)`
    );
  }

  const hasHddInText = /\bHDD\b/i.test(text);
  const hasNvmeInText = /\bNVMe\s+SSD\b/i.test(text);
  const hasSataInText = /\bSATA\s+SSD\b/i.test(text);
  if (s.storageType === 'HDD' && (hasNvmeInText || hasSataInText) && !hasHddInText) {
    issues.push(`${s.id}: Storage type mismatch (structured=HDD, document mentions SSD)`);
  } else if (s.storageType !== 'HDD' && hasHddInText && !hasNvmeInText && !hasSataInText) {
    issues.push(`${s.id}: Storage type mismatch (structured=${s.storageType}, document mentions HDD)`);
  }

  const warrantyMatch = text.match(/Warranty:\s*(\d+)\s*months?/i);
  if (warrantyMatch && Number(warrantyMatch[1]) !== s.warrantyMonths) {
    issues.push(
      `${s.id}: Warranty mismatch (structured=${s.warrantyMonths}m, document=${warrantyMatch[1]}m)`
    );
  }

  const deliveryMatch = text.match(/Delivery\s+Timeline:\s*(\d+)\s*(?:calendar\s*)?days?/i);
  if (deliveryMatch && Number(deliveryMatch[1]) !== s.deliveryDays) {
    issues.push(
      `${s.id}: Delivery timeline mismatch (structured=${s.deliveryDays}d, document=${deliveryMatch[1]}d)`
    );
  }

  const gstMatch = text.match(/GST(?:\s+at)?\s*:?\s*(\d+(?:\.\d+)?)\s*%/i);
  if (gstMatch && Number(gstMatch[1]) !== s.gstPercent) {
    issues.push(
      `${s.id}: GST mismatch (structured=${s.gstPercent}%, document=${gstMatch[1]}%)`
    );
  }

  return issues;
}

/**
 * Deterministic, bounded processor eligibility policy for the synthetic fixture set.
 * Explicitly NOT a universal CPU benchmark or equivalence engine.
 */
export function evaluateProcessorPolicy(
  processor: string,
  requiredProcessorHint: string
): { matched: boolean; enforced: boolean; note: string } {
  const hint = requiredProcessorHint.trim().toLowerCase();
  if (!hint) {
    return { matched: true, enforced: false, note: 'No processor requirement specified.' };
  }

  const proc = processor.trim().toLowerCase();
  const requiresMidTier =
    hint.includes('i5') || hint.includes('ryzen 5') || hint.includes('i7') || hint.includes('ryzen 7');

  if (!requiresMidTier) {
    return {
      matched: true,
      enforced: false,
      note: `Processor hint "${requiredProcessorHint}" is advisory (outside bounded synthetic tier policy).`,
    };
  }

  const meetsMidTier =
    /\bcore\s+i[579]\b/.test(proc) ||
    /\bryzen\s+[579]\b/.test(proc) ||
    /\bm[1-4]\b/.test(proc);

  const clearlyBelowTier =
    /\bcore\s+i3\b/.test(proc) ||
    /\bryzen\s+3\b/.test(proc) ||
    /\bceleron\b/.test(proc) ||
    /\bpentium\b/.test(proc);

  if (clearlyBelowTier || !meetsMidTier) {
    return {
      matched: false,
      enforced: true,
      note: `Processor "${processor}" does not satisfy synthetic fixture tier requirement "${requiredProcessorHint}".`,
    };
  }

  return {
    matched: true,
    enforced: true,
    note: `Processor "${processor}" satisfies synthetic fixture tier policy ("${requiredProcessorHint}").`,
  };
}

/**
 * Explicit deterministic calculation for a single supplier quotation using integer paise.
 * Gemini is never trusted for arithmetic; this function is the single source of truth.
 */
export function calculateQuoteCostPaise(
  quote: SupplierQuotation,
  req: ProcurementRequirements
): SupplierCostCalculation {
  if (!Number.isInteger(req.quantity) || req.quantity <= 0) {
    throw new Error(`Invalid procurement quantity: ${req.quantity}`);
  }
  if (!Number.isFinite(req.maxBudgetRupees) || req.maxBudgetRupees <= 0) {
    throw new Error(`Invalid max budget: ${req.maxBudgetRupees}`);
  }
  if (!Number.isFinite(quote.unitPriceRupees) || quote.unitPriceRupees < 0) {
    throw new Error(`Invalid unit price for ${quote.id}: ${quote.unitPriceRupees}`);
  }
  if (!Number.isFinite(quote.gstPercent) || quote.gstPercent < 0 || quote.gstPercent > 100) {
    throw new Error(`Invalid GST percent for ${quote.id}: ${quote.gstPercent}`);
  }
  if (!Number.isFinite(quote.deliveryChargeRupees) || quote.deliveryChargeRupees < 0) {
    throw new Error(`Invalid delivery charge for ${quote.id}: ${quote.deliveryChargeRupees}`);
  }
  if (!Number.isFinite(quote.setupFeeRupees) || quote.setupFeeRupees < 0) {
    throw new Error(`Invalid setup fee for ${quote.id}: ${quote.setupFeeRupees}`);
  }

  const unitPricePaise = rupeesToPaise(quote.unitPriceRupees);
  const subtotalPaise = unitPricePaise * req.quantity;
  const gstPaise = Math.round((subtotalPaise * quote.gstPercent) / 100);
  const deliveryPaise = rupeesToPaise(quote.deliveryChargeRupees);
  const setupFeePaise = rupeesToPaise(quote.setupFeeRupees);
  const grandTotalPaise = subtotalPaise + gstPaise + deliveryPaise + setupFeePaise;
  const maxBudgetPaise = rupeesToPaise(req.maxBudgetRupees);

  const complianceIssues: string[] = [];
  if (!quote.eligibleVendor) {
    complianceIssues.push('Vendor is not marked eligible for institutional procurement');
  }
  if (quote.ramGb < req.minRamGb) {
    complianceIssues.push(`RAM ${quote.ramGb} GB is below required ${req.minRamGb} GB`);
  }
  if (quote.storageGb < req.minStorageGb) {
    complianceIssues.push(`Storage ${quote.storageGb} GB is below required ${req.minStorageGb} GB`);
  }
  if (req.requireSsd && quote.storageType === 'HDD') {
    complianceIssues.push('Mechanical HDD does not satisfy SSD storage requirement');
  }
  if (quote.warrantyMonths < req.minWarrantyMonths) {
    complianceIssues.push(
      `Warranty ${quote.warrantyMonths} months is below mandatory ${req.minWarrantyMonths} months`
    );
  }
  if (quote.deliveryDays > req.maxDeliveryDays) {
    complianceIssues.push(
      `Delivery ${quote.deliveryDays} days exceeds maximum ${req.maxDeliveryDays} days`
    );
  }
  const procPolicy = evaluateProcessorPolicy(quote.processor, req.requiredProcessorHint);
  if (procPolicy.enforced && !procPolicy.matched) {
    complianceIssues.push(procPolicy.note);
  }
  const withinBudget = grandTotalPaise <= maxBudgetPaise;
  if (!withinBudget) {
    complianceIssues.push(
      `All-inclusive total ${formatINRFromPaise(grandTotalPaise)} exceeds budget ${formatINRFromPaise(maxBudgetPaise)}`
    );
  }

  return {
    supplierId: quote.id,
    supplierName: quote.supplierName,
    documentRef: quote.documentRef,
    quantity: req.quantity,
    unitPricePaise,
    subtotalPaise,
    gstPaise,
    deliveryPaise,
    setupFeePaise,
    grandTotalPaise,
    gstPercent: quote.gstPercent,
    withinBudget,
    complianceIssues,
    compliant: complianceIssues.length === 0,
    scoreRank: null,
  };
}

/**
 * Evaluates and deterministically ranks all suppliers.
 * Compliant offers are ranked first by lowest grand total (paise), then fastest delivery, then highest warranty.
 */
export function evaluateSuppliers(
  suppliers: SupplierQuotation[],
  req: ProcurementRequirements
): {
  calculations: SupplierCostCalculation[];
  recommendedSupplier: SupplierCostCalculation | null;
} {
  const quoteById = new Map(suppliers.map((s) => [s.id, s]));
  const calculated = suppliers.map((s) => calculateQuoteCostPaise(s, req));

  const compliant = calculated
    .filter((c) => c.compliant)
    .sort((a, b) => {
      if (a.grandTotalPaise !== b.grandTotalPaise) {
        return a.grandTotalPaise - b.grandTotalPaise;
      }
      const qa = quoteById.get(a.supplierId)!;
      const qb = quoteById.get(b.supplierId)!;
      if (qa.deliveryDays !== qb.deliveryDays) {
        return qa.deliveryDays - qb.deliveryDays;
      }
      return qb.warrantyMonths - qa.warrantyMonths;
    });

  compliant.forEach((item, idx) => {
    item.scoreRank = idx + 1;
  });

  const nonCompliant = calculated
    .filter((c) => !c.compliant)
    .sort((a, b) => a.grandTotalPaise - b.grandTotalPaise);

  return {
    calculations: [...compliant, ...nonCompliant],
    recommendedSupplier: compliant.length > 0 ? compliant[0] : null,
  };
}

/** Explicit allowed transitions for Project AEGON task lifecycle state machine. */
export const ALLOWED_TASK_TRANSITIONS: Record<TaskState, TaskState[]> = {
  CREATED: ['DISCOVERING', 'CANCELLED', 'FAILED'],
  DISCOVERING: ['ASSIGNED', 'CANCELLED', 'FAILED'],
  ASSIGNED: ['RUNNING', 'DISCOVERING', 'CANCELLED', 'FAILED'],
  RUNNING: ['SUBMITTED', 'DISCOVERING', 'CANCELLED', 'FAILED'],
  SUBMITTED: ['VERIFYING', 'CANCELLED', 'FAILED'],
  VERIFYING: ['VERIFIED', 'REJECTED', 'CANCELLED', 'FAILED'],
  VERIFIED: ['COMPLETED', 'CANCELLED', 'FAILED'],
  REJECTED: ['DISCOVERING', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  FAILED: [],
};

export function isValidTaskTransition(from: TaskState, to: TaskState): boolean {
  return ALLOWED_TASK_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertValidTaskTransition(from: TaskState, to: TaskState): void {
  if (!isValidTaskTransition(from, to)) {
    throw new Error(`Invalid task lifecycle transition: ${from} -> ${to}`);
  }
}

/**
 * Heuristic reputation policy constants (Project ZEUS).
 * Documented openly as heuristic design choices, clamped strictly to [0, 100].
 */
export const REPUTATION_RULES = {
  INITIAL_SCORE: 50,
  MIN_SCORE: 0,
  MAX_SCORE: 100,
  VERIFIED_TASK_REWARD: 5,
  REJECTED_WORK_PENALTY: -15,
  SECURITY_VIOLATION_PENALTY: -25,
} as const;

export function clampReputation(score: number): number {
  return Math.max(
    REPUTATION_RULES.MIN_SCORE,
    Math.min(REPUTATION_RULES.MAX_SCORE, Math.round(score))
  );
}

export function computeReputationDelta(eventType: ReputationEventType): number {
  switch (eventType) {
    case 'VERIFIED_TASK_REWARD':
      return REPUTATION_RULES.VERIFIED_TASK_REWARD;
    case 'REJECTED_WORK_PENALTY':
      return REPUTATION_RULES.REJECTED_WORK_PENALTY;
    case 'SECURITY_VIOLATION_PENALTY':
      return REPUTATION_RULES.SECURITY_VIOLATION_PENALTY;
    default:
      return 0;
  }
}

/**
 * Project NEXUS: Transparent, deterministic capability-based collaborator discovery.
 * Hard-filters ineligible agents before ranking with explainable scoring.
 */
export function discoverCollaborators(
  agents: AgentProfile[],
  query: DiscoveryQuery,
  nowIso = new Date().toISOString()
): DiscoveryResult {
  const excludedSet = new Set(query.excludeAgentIds ?? []);
  excludedSet.add(query.requestorAgentId);

  const ownerMap = new Map(agents.map((a) => [a.id, a.ownerId]));
  const forbiddenOwners = new Set<string>();
  for (const depAgentId of query.requireOwnerIndependenceFrom ?? []) {
    const owner = ownerMap.get(depAgentId);
    if (owner) forbiddenOwners.add(owner);
  }

  const decisions: DiscoveryCandidateDecision[] = [];

  for (const agent of agents) {
    const rejectionReasons: string[] = [];

    if (agent.id === query.requestorAgentId) {
      rejectionReasons.push('Requesting agent cannot discover itself');
    } else if (excludedSet.has(agent.id)) {
      rejectionReasons.push('Explicitly excluded from this discovery pass');
    }

    if (agent.isAdversarial) {
      rejectionReasons.push('Quarantined adversarial test agent');
    }
    if (agent.status === 'suspended') {
      rejectionReasons.push('Agent is currently suspended by operator');
    } else if (agent.status === 'revoked') {
      rejectionReasons.push('Agent credentials have been revoked');
    }
    if (agent.availability !== 'available') {
      rejectionReasons.push(`Agent availability is "${agent.availability}"`);
    }

    const missingCaps = query.requiredCapabilities.filter(
      (cap) => !agent.capabilities.includes(cap)
    );
    if (missingCaps.length > 0) {
      rejectionReasons.push(`Missing capabilities: ${missingCaps.join(', ')}`);
    }

    const missingScopes = query.requiredScopes.filter(
      (scope) => !agent.scopes.includes(scope)
    );
    if (missingScopes.length > 0) {
      rejectionReasons.push(`Missing permission scopes: ${missingScopes.join(', ')}`);
    }

    if (forbiddenOwners.has(agent.ownerId)) {
      rejectionReasons.push(
        `Shares owner (${agent.ownerId}) with a dependent agent; independence required`
      );
    }

    if (
      typeof query.minimumReputation === 'number' &&
      agent.reputation < query.minimumReputation
    ) {
      rejectionReasons.push(
        `Reputation ${agent.reputation} is below minimum threshold ${query.minimumReputation}`
      );
    }

    if (rejectionReasons.length > 0) {
      decisions.push({
        agentId: agent.id,
        agentName: agent.name,
        ownerId: agent.ownerId,
        reputation: agent.reputation,
        eligible: false,
        rejectionReasons,
        scoreBreakdown: null,
        selected: false,
      });
      continue;
    }

    const totalTasks = agent.verifiedTaskCount + agent.rejectedTaskCount;
    const reliabilityRatio =
      totalTasks > 0 ? agent.verifiedTaskCount / totalTasks : 0.7;

    const reputationScore = Number((agent.reputation * 0.55).toFixed(2));
    const reliabilityScore = Number((reliabilityRatio * 30).toFixed(2));
    const extraCaps = agent.capabilities.length - query.requiredCapabilities.length;
    const capabilityBonus = Number(Math.min(10, extraCaps * 2).toFixed(2));
    const categoryBonus =
      query.taskCategory && agent.categories.includes(query.taskCategory) ? 5 : 0;
    const totalScore = Number(
      (reputationScore + reliabilityScore + capabilityBonus + categoryBonus).toFixed(2)
    );

    decisions.push({
      agentId: agent.id,
      agentName: agent.name,
      ownerId: agent.ownerId,
      reputation: agent.reputation,
      eligible: true,
      rejectionReasons: [],
      scoreBreakdown: {
        reputationScore,
        reliabilityScore,
        capabilityBonus,
        categoryBonus,
        totalScore,
      },
      selected: false,
    });
  }

  const eligible = decisions
    .filter((d) => d.eligible && d.scoreBreakdown !== null)
    .sort((a, b) => {
      const diff = (b.scoreBreakdown?.totalScore ?? 0) - (a.scoreBreakdown?.totalScore ?? 0);
      if (diff !== 0) return diff;
      if (b.reputation !== a.reputation) return b.reputation - a.reputation;
      return a.agentId.localeCompare(b.agentId);
    });

  let selected: DiscoveryCandidateDecision | null = null;
  if (eligible.length > 0) {
    selected = eligible[0];
    selected.selected = true;
  }

  // Sort decisions so selected is first, then other eligible by score, then rejected alphabetically
  decisions.sort((a, b) => {
    if (a.selected !== b.selected) return a.selected ? -1 : 1;
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (a.eligible && b.eligible) {
      return (b.scoreBreakdown?.totalScore ?? 0) - (a.scoreBreakdown?.totalScore ?? 0);
    }
    return a.agentName.localeCompare(b.agentName);
  });

  const explanation = selected
    ? `Selected ${selected.agentName} (score ${selected.scoreBreakdown?.totalScore.toFixed(1)}) from ${eligible.length} eligible candidate(s) out of ${decisions.length} registered agents. Selection weighed reputation (55%), verified reliability (30%), capability depth (10%), and task-category match (5%).`
    : `No eligible collaborator satisfied all capability, permission, status, and owner-independence constraints (${decisions.length} agent(s) evaluated).`;

  return {
    query,
    selectedAgentId: selected?.agentId ?? null,
    selectedAgentName: selected?.agentName ?? null,
    consideredCount: decisions.length,
    eligibleCount: eligible.length,
    explanation,
    candidates: decisions,
    timestamp: nowIso,
  };
}

/** Format ISO timestamp concisely for tables and ledgers. */
export function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: 'short',
    hour12: false,
  });
}

export function truncateHash(hash: string, prefix = 10, suffix = 6): string {
  if (!hash || hash.length <= prefix + suffix + 3) return hash;
  return `${hash.slice(0, prefix)}…${hash.slice(-suffix)}`;
}
