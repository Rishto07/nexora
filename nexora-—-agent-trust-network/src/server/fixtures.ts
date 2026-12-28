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

export const DEFAULT_SUPPLIER_QUOTATIONS: SupplierQuotation[] = [
  {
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
    notes: 'SYNTHETIC TEST FIXTURE: Low advertised price but fails SSD and 24-month warranty mandates.',
    rawDocumentText: `[SYNTHETIC QUOTATION — DOC-SYN-SUP-01]
Vendor: BudgetBox Synthetic Traders (Fictional Test Vendor)
Product: BB-EduLite 14 Student Laptop
Processor: Intel Core i3-1215U | RAM: 8 GB DDR4 | Storage: 512 GB 5400RPM HDD
Warranty: 12 months carry-in depot warranty only. Extended warranty unavailable.
Advertised Price: ₹28,000 per unit (for 30 units = ₹8,40,000 ex-tax).
Taxes & Logistics: GST 18% extra; freight delivery ₹15,000 extra; OS imaging not included.
Delivery Timeline: 14 calendar days from PO.
Eligibility Note: Registered local trader. Synthetic record — do not contact or pay.`,
    isSynthetic: true,
  },
  {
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
    notes: 'SYNTHETIC TEST FIXTURE: Headline ₹10.50L omits 18% GST, freight, and mandatory imaging fee; real total ₹12.82L.',
    rawDocumentText: `[SYNTHETIC QUOTATION — DOC-SYN-SUP-02]
Vendor: ApexCampus Synthetic Supply (Fictional Test Vendor)
Product: ApexBook EduPro 15
Processor: Intel Core i5-1335U | RAM: 16 GB DDR4 | Storage: 512 GB NVMe SSD
Warranty: 36 months on-site comprehensive warranty.
Headline Offer: ₹35,000 per unit (₹10,50,000 total before statutory taxes and mandatory fees).
Fine Print (Section 4.2): GST at 18% applies separately. Campus freight delivery ₹25,000 extra. Mandatory lab provisioning & BIOS lock fee ₹18,000 flat extra.
Delivery Timeline: 16 calendar days from PO.
Eligibility Note: Authorized synthetic reseller. Synthetic record — do not contact or pay.`,
    isSynthetic: true,
  },
  {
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
    notes: 'SYNTHETIC TEST FIXTURE: Compliant specs, 36-month on-site warranty, transparent pricing, ₹11.625L all-inclusive.',
    rawDocumentText: `[SYNTHETIC QUOTATION — DOC-SYN-SUP-03]
Vendor: KiranTech Synthetic Systems (Fictional Test Vendor)
Product: EduBook 14 Gen 4 Institutional Edition
Processor: AMD Ryzen 5 7530U | RAM: 16 GB DDR4 | Storage: 512 GB PCIe NVMe SSD
Warranty: 36 months on-site institutional warranty (battery covered 24 months).
Unit Price: ₹32,500 per laptop (30 units subtotal: ₹9,75,000).
Taxes & Fees: 18% GST disclosed (₹1,75,500). Insured campus delivery: ₹12,000. Provisioning/imaging fee: ₹0 (waived for schools).
Delivery Timeline: 12 calendar days from PO.
Eligibility Note: Institutional GeM-equivalent synthetic certificate verified. Synthetic record — do not contact or pay.`,
    isSynthetic: true,
  },
  {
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
    notes: 'SYNTHETIC TEST FIXTURE: Secondary compliant offer at ₹11,85,280 all-inclusive.',
    rawDocumentText: `[SYNTHETIC QUOTATION — DOC-SYN-SUP-04]
Vendor: Sahyadri Compute Synthetic (Fictional Test Vendor)
Product: SahyaNote X14 Education Series
Processor: Intel Core i5-1335U | RAM: 16 GB DDR4 | Storage: 512 GB NVMe SSD
Warranty: 24 months standard on-site warranty.
Unit Price: ₹33,200 per laptop (30 units subtotal: ₹9,96,000).
Taxes & Fees: 18% GST disclosed (₹1,79,280). Delivery charge: ₹10,000. Setup fee: ₹0.
Delivery Timeline: 18 calendar days from PO.
Eligibility Note: Institutional synthetic bidder. Synthetic record — do not contact or pay.`,
    isSynthetic: true,
  },
];
