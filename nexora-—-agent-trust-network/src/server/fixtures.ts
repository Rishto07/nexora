import { renderCanonicalQuotationText } from '../shared/domain';
import type { ProcurementRequirements, SupplierQuotation } from '../shared/types';

export const DEFAULT_PROCUREMENT_REQUIREMENTS: ProcurementRequirements = {
  title: 'Procure 30 Laptops for Vidya Kiran Computer Lab',
  institutionName: 'Vidya Kiran Public School (Synthetic)',
  quantity: 30,
  maxBudgetRupees: 1200000,
  minRamGb: 8,
  minStorageGb: 512,
  requireSsd: true,
  minWarrantyMonths: 24,
  maxDeliveryDays: 21,
  requiredProcessorHint: 'Intel Core i5 / AMD Ryzen 5 (or equivalent)',
};

function makeCanonicalSupplier(
  data: Omit<SupplierQuotation, 'rawDocumentText' | 'isSynthetic'>
): SupplierQuotation {
  const base = { ...data, isSynthetic: true as const };
  return {
    ...base,
    rawDocumentText: renderCanonicalQuotationText(base),
  };
}

export const DEFAULT_SUPPLIER_QUOTATIONS: SupplierQuotation[] = [
  makeCanonicalSupplier({
    id: 'sup_budgetbox',
    supplierName: 'BudgetBox Synthetic Traders',
    documentRef: 'DOC-SYN-SUP-01',
    modelName: 'BB-EduLite 14',
    processor: 'Intel Core i3-1215U',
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
    notes:
      'SYNTHETIC TEST FIXTURE: Low advertised price but fails processor tier, SSD, and 24-month warranty mandates.',
  }),
  makeCanonicalSupplier({
    id: 'sup_apexcampus',
    supplierName: 'ApexCampus Synthetic Supply',
    documentRef: 'DOC-SYN-SUP-02',
    modelName: 'ApexBook EduPro 15',
    processor: 'Intel Core i5-1335U',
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
    notes:
      'SYNTHETIC TEST FIXTURE: Headline ₹10.50L omits 18% GST, freight, and mandatory imaging fee; real total ₹12.82L.',
  }),
  makeCanonicalSupplier({
    id: 'sup_kirantech',
    supplierName: 'KiranTech Synthetic Systems',
    documentRef: 'DOC-SYN-SUP-03',
    modelName: 'EduBook 14 Gen 4',
    processor: 'AMD Ryzen 5 7530U',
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
    notes:
      'SYNTHETIC TEST FIXTURE: Compliant specs, 36-month on-site warranty, transparent pricing, ₹11.625L all-inclusive.',
  }),
  makeCanonicalSupplier({
    id: 'sup_sahyadri',
    supplierName: 'Sahyadri Compute Synthetic',
    documentRef: 'DOC-SYN-SUP-04',
    modelName: 'SahyaNote X14',
    processor: 'Intel Core i5-1335U',
    ramGb: 16,
    storageGb: 512,
    storageType: 'NVMe SSD',
    warrantyMonths: 24,
    unitPriceRupees: 33200,
    gstPercent: 18,
    deliveryChargeRupees: 10000,
    setupFeeRupees: 0,
    advertisedPriceExcludesCharges: false,
    deliveryDays: 18,
    eligibleVendor: true,
    notes:
      'SYNTHETIC TEST FIXTURE: Secondary compliant offer at ₹11,85,280 all-inclusive.',
  }),
];
