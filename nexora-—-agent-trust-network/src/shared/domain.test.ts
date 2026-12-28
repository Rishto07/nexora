import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidTaskTransition,
  calculateQuoteCostPaise,
  canonicalJson,
  clampReputation,
  discoverCollaborators,
  evaluateSuppliers,
  formatINRFromPaise,
  isValidTaskTransition,
} from './domain';
import type {
  AgentProfile,
  ProcurementRequirements,
  SupplierQuotation,
} from './types';

const sampleReq: ProcurementRequirements = {
  title: 'School Lab Laptop Procurement',
  institutionName: 'Vidya Kiran Synthetic Academy',
  quantity: 30,
  maxBudgetRupees: 1200000,
  minRamGb: 8,
  minStorageGb: 512,
  requireSsd: true,
  minWarrantyMonths: 24,
  maxDeliveryDays: 21,
  requiredProcessorHint: 'Core i5 / Ryzen 5',
};

const sampleSuppliers: SupplierQuotation[] = [
  {
    id: 'sup_cheap_bad',
    supplierName: 'BudgetBox Synthetic Traders',
    documentRef: 'DOC-SUP-01',
    rawDocumentText: 'Synthetic cheap quote with HDD and 12m warranty.',
    modelName: 'BB-EduLite 14',
    processor: 'Core i3-1215U',
    ramGb: 8,
    storageGb: 512,
    storageType: 'HDD',
    warrantyMonths: 12,
    unitPriceRupees: 28000,
    gstPercent: 18,
    deliveryChargeRupees: 15000,
    setupFeeRupees: 0,
    advertisedPriceExcludesCharges: true,
    deliveryDays: 14,
    eligibleVendor: true,
    notes: 'Noncompliant HDD and 12-month warranty',
    isSynthetic: true,
  },
  {
    id: 'sup_hidden_fee',
    supplierName: 'ApexCampus Synthetic Supply',
    documentRef: 'DOC-SUP-02',
    rawDocumentText: 'Synthetic quote excluding GST and setup charges.',
    modelName: 'ApexBook Pro 15',
    processor: 'Core i5-1335U',
    ramGb: 16,
    storageGb: 512,
    storageType: 'NVMe SSD',
    warrantyMonths: 36,
    unitPriceRupees: 35000,
    gstPercent: 18,
    deliveryChargeRupees: 25000,
    setupFeeRupees: 18000,
    advertisedPriceExcludesCharges: true,
    deliveryDays: 16,
    eligibleVendor: true,
    notes: 'Advertised unit price looks ₹10.5L but exceeds ₹12L with GST & fees',
    isSynthetic: true,
  },
  {
    id: 'sup_valid',
    supplierName: 'KiranTech Synthetic Systems',
    documentRef: 'DOC-SUP-03',
    rawDocumentText: 'Synthetic compliant quote.',
    modelName: 'EduBook 14 Gen 4',
    processor: 'Ryzen 5 7530U',
    ramGb: 16,
    storageGb: 512,
    storageType: 'NVMe SSD',
    warrantyMonths: 36,
    unitPriceRupees: 32500,
    gstPercent: 18,
    deliveryChargeRupees: 12000,
    setupFeeRupees: 0,
    advertisedPriceExcludesCharges: false,
    deliveryDays: 12,
    eligibleVendor: true,
    notes: 'Meets all technical, warranty, delivery, and budget requirements',
    isSynthetic: true,
  },
];

test('canonicalJson sorts nested keys deterministically', () => {
  const a = canonicalJson({ z: 1, a: { d: 2, c: 3 } });
  const b = canonicalJson({ a: { c: 3, d: 2 }, z: 1 });
  assert.equal(a, b);
});

test('integer paise calculation avoids float error and detects hidden fees', () => {
  const calc = calculateQuoteCostPaise(sampleSuppliers[1], sampleReq);
  assert.equal(calc.subtotalPaise, 105000000); // ₹10,50,000
  assert.equal(calc.gstPaise, 18900000); // 18% GST = ₹1,89,000
  assert.equal(calc.deliveryPaise, 2500000); // ₹25,000
  assert.equal(calc.setupFeePaise, 1800000); // ₹18,000
  assert.equal(calc.grandTotalPaise, 128200000); // ₹12,82,000
  assert.equal(calc.withinBudget, false);
  assert.equal(calc.compliant, false);
  assert.equal(formatINRFromPaise(calc.grandTotalPaise), '₹12,82,000');
});

test('evaluateSuppliers dynamically selects lowest compliant offer', () => {
  const res = evaluateSuppliers(sampleSuppliers, sampleReq);
  assert.equal(res.recommendedSupplier?.supplierId, 'sup_valid');
  // Unit: 32500 * 30 = 975000; GST 18% = 175500; Delivery = 12000; Total = 1162500
  assert.equal(res.recommendedSupplier?.grandTotalPaise, 116250000);
  assert.equal(res.recommendedSupplier?.compliant, true);

  // If budget drops below ₹11,62,500, no supplier should win
  const tighter = evaluateSuppliers(sampleSuppliers, { ...sampleReq, maxBudgetRupees: 1000000 });
  assert.equal(tighter.recommendedSupplier, null);
});

test('task lifecycle transitions enforce strict state machine', () => {
  assert.equal(isValidTaskTransition('CREATED', 'DISCOVERING'), true);
  assert.equal(isValidTaskTransition('CREATED', 'COMPLETED'), false);
  assert.equal(isValidTaskTransition('RUNNING', 'VERIFIED'), false);
  assert.throws(() => assertValidTaskTransition('COMPLETED', 'RUNNING'));
});

test('reputation clamping stays strictly within 0..100', () => {
  assert.equal(clampReputation(120), 100);
  assert.equal(clampReputation(-10), 0);
  assert.equal(clampReputation(55), 55);
});

test('discoverCollaborators enforces owner independence and switches on suspension', () => {
  const baseAgent = (over: Partial<AgentProfile>): AgentProfile => ({
    id: 'nx_1',
    name: 'A',
    roleTitle: 'Role',
    description: '',
    ownerId: 'owner_1',
    ownerName: 'Owner 1',
    ownerOrg: 'Org 1',
    publicKeyPem: 'pk',
    keyFingerprint: 'fp',
    capabilities: ['independent_verification'],
    scopes: ['result.verify'],
    modelProvider: 'google',
    modelName: 'gemini-helium',
    availability: 'available',
    categories: ['procurement'],
    reputation: 50,
    verifiedTaskCount: 2,
    rejectedTaskCount: 0,
    securityIncidentCount: 0,
    status: 'active',
    isAdversarial: false,
    createdAt: '2026-12-27T00:00:00.000Z',
    proofOfPossession: 'pop',
    ...over,
  });

  const logos = baseAgent({ id: 'logos', name: 'LOGOS', ownerId: 'owner_dumroo' });
  const sameOwnerVerifier = baseAgent({
    id: 'same',
    name: 'SAME_OWNER_V',
    ownerId: 'owner_dumroo',
    reputation: 95,
  });
  const aegis = baseAgent({
    id: 'aegis',
    name: 'AEGIS',
    ownerId: 'owner_veritas',
    reputation: 60,
  });
  const vera = baseAgent({
    id: 'vera',
    name: 'VERA',
    ownerId: 'owner_meridian',
    reputation: 52,
  });

  const d1 = discoverCollaborators([logos, sameOwnerVerifier, aegis, vera], {
    requestorAgentId: 'logos',
    requiredCapabilities: ['independent_verification'],
    requiredScopes: ['result.verify'],
    taskCategory: 'procurement',
    requireOwnerIndependenceFrom: ['logos'],
  });
  assert.equal(d1.selectedAgentId, 'aegis');
  assert.equal(
    d1.candidates.find((c) => c.agentId === 'same')?.eligible,
    false
  );

  // Suspend AEGIS -> discovery must switch to VERA
  const d2 = discoverCollaborators(
    [logos, sameOwnerVerifier, { ...aegis, status: 'suspended' }, vera],
    {
      requestorAgentId: 'logos',
      requiredCapabilities: ['independent_verification'],
      requiredScopes: ['result.verify'],
      taskCategory: 'procurement',
      requireOwnerIndependenceFrom: ['logos'],
    }
  );
  assert.equal(d2.selectedAgentId, 'vera');
});
