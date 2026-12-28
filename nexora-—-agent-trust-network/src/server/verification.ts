import {
  detectSupplierSourceContradictions,
  evaluateSuppliers,
  formatINRFromPaise,
  rupeesToPaise,
} from '../shared/domain';
import type {
  AgentProfile,
  ContributionArtifact,
  ProcurementRequirements,
  SupplierQuotation,
  TaskRecord,
  VerificationInvariantResult,
  VerificationVerdict,
} from '../shared/types';
import { verifyBytes } from './crypto';
import { createContributionHash } from './db';

export interface AuthoritativeVerificationInput {
  task: TaskRecord;
  requirements: ProcurementRequirements;
  suppliers: SupplierQuotation[];
  agentsById: Map<string, AgentProfile>;
  researchArtifact?: ContributionArtifact | null;
  analysisArtifact: ContributionArtifact;
  verifierArtifact?: ContributionArtifact | null;
  verifierAgent: AgentProfile;
  orchestratorAgent?: AgentProfile | null;
  fabricatedClaimsDetected?: string[];
  auditSummary?: string;
}

export interface AuthoritativeVerificationResult {
  accepted: boolean;
  verdict: VerificationVerdict;
  invariants: VerificationInvariantResult[];
  failureCodes: string[];
  discrepancies: string[];
  responsibleAgentId: string | null;
  responsibleArtifactId: string | null;
  expectedWinnerId: string | null;
  expectedGrandTotalPaise: number | null;
}

function checkArtifactSignature(artifact: ContributionArtifact, agent: AgentProfile | undefined): boolean {
  if (!agent) return false;
  if (artifact.agentId !== agent.id) return false;
  if (artifact.signedByPublicKey !== agent.publicKeyPem) return false;
  const expectedHash = createContributionHash({
    id: artifact.id,
    taskId: artifact.taskId,
    agentId: artifact.agentId,
    agentName: artifact.agentName,
    stage: artifact.stage,
    summary: artifact.summary,
    structuredData: artifact.structuredData,
    evidenceRefs: artifact.evidenceRefs,
    modelUsed: artifact.modelUsed,
    createdAt: artifact.createdAt,
  });
  if (expectedHash !== artifact.contentHash) return false;
  return verifyBytes(agent.publicKeyPem, artifact.contentHash, artifact.signature);
}

/**
 * Shared authoritative verification engine for BOTH normal multi-agent tasks
 * and adversarial bad-work submissions (Project AEGIS).
 * Never auto-attaches fixture documents or trusts well-formed JSON without source checks.
 */
export function verifyTaskSubmission(
  input: AuthoritativeVerificationInput
): AuthoritativeVerificationResult {
  const {
    task,
    requirements,
    suppliers,
    agentsById,
    researchArtifact,
    analysisArtifact,
    verifierArtifact,
    verifierAgent,
    orchestratorAgent,
    fabricatedClaimsDetected = [],
  } = input;

  const invariants: VerificationInvariantResult[] = [];
  const push = (inv: VerificationInvariantResult) => invariants.push(inv);

  const supplierById = new Map(suppliers.map((s) => [s.id, s]));
  const docRefToSupplier = new Map(
    suppliers.map((s) => [s.documentRef.trim().toLowerCase(), s])
  );
  const validDocRefsLower = new Set(docRefToSupplier.keys());

  // 1. Task existence & valid verification lifecycle state
  const validStates = new Set(['SUBMITTED', 'VERIFYING']);
  const stateOk = Boolean(task.id) && validStates.has(task.state);
  push({
    id: 'task_lifecycle_state',
    name: 'Task Exists & Valid Lifecycle State',
    passed: stateOk,
    code: stateOk ? 'TASK_STATE_VALID' : 'INVALID_TASK_STATE',
    detail: stateOk
      ? `Task ${task.id} is in verifiable state "${task.state}".`
      : `Task ${task.id || '<missing>'} state "${task.state}" is not valid for verification.`,
    submittedValue: task.state,
    expectedValue: 'SUBMITTED | VERIFYING',
  });

  // 2. Agent assignment, identity status & scopes
  const analysisAgent = agentsById.get(analysisArtifact.agentId);
  const researchAgent = researchArtifact ? agentsById.get(researchArtifact.agentId) : undefined;
  const assignedAnalysisOk =
    task.assignedAgents.orchestratorId === analysisArtifact.agentId ||
    task.assignedAgents.researcherId === analysisArtifact.agentId;
  const analysisIdentityOk = Boolean(
    analysisAgent &&
      analysisAgent.status === 'active' &&
      analysisAgent.scopes.includes('analysis.write') &&
      analysisAgent.scopes.includes('contribution.submit')
  );
  const verifierIdentityOk = Boolean(
    verifierAgent.status === 'active' &&
      verifierAgent.scopes.includes('result.verify') &&
      verifierAgent.scopes.includes('evidence.read')
  );

  push({
    id: 'agent_identity_scope',
    name: 'Agent Assignment, Identity & Scope',
    passed: assignedAnalysisOk && analysisIdentityOk && verifierIdentityOk,
    code:
      assignedAnalysisOk && analysisIdentityOk && verifierIdentityOk
        ? 'IDENTITY_SCOPE_VALID'
        : 'IDENTITY_OR_SCOPE_INVALID',
    detail:
      assignedAnalysisOk && analysisIdentityOk && verifierIdentityOk
        ? `Submitter ${analysisAgent!.name} and verifier ${verifierAgent.name} are assigned, active, and properly scoped.`
        : `Assignment/identity/scope failure (assigned=${assignedAnalysisOk}, submitterActiveAndScoped=${analysisIdentityOk}, verifierActiveAndScoped=${verifierIdentityOk}).`,
    responsibleAgentId:
      !assignedAnalysisOk || !analysisIdentityOk ? analysisArtifact.agentId : verifierAgent.id,
    responsibleArtifactId: analysisArtifact.id,
  });

  // 3. Contribution cryptographic signatures
  const sigFailures: string[] = [];
  if (researchArtifact && !checkArtifactSignature(researchArtifact, researchAgent)) {
    sigFailures.push(`research:${researchArtifact.id}`);
  }
  if (!checkArtifactSignature(analysisArtifact, analysisAgent)) {
    sigFailures.push(`analysis:${analysisArtifact.id}`);
  }
  if (verifierArtifact && !checkArtifactSignature(verifierArtifact, verifierAgent)) {
    sigFailures.push(`verification:${verifierArtifact.id}`);
  }
  push({
    id: 'contribution_signatures',
    name: 'Contribution Ed25519 Signatures',
    passed: sigFailures.length === 0,
    code: sigFailures.length === 0 ? 'SIGNATURES_VALID' : 'SIGNATURE_INVALID',
    detail:
      sigFailures.length === 0
        ? 'All submitted contribution content hashes and Ed25519 signatures verified.'
        : `Invalid content hash or signature on: ${sigFailures.join(', ')}.`,
    responsibleAgentId: sigFailures.length > 0 ? analysisArtifact.agentId : null,
    responsibleArtifactId: sigFailures.length > 0 ? analysisArtifact.id : null,
  });

  // 4. Owner independence (verifier owner != submitter/orchestrator owner)
  const submitterOwnerId = analysisAgent?.ownerId ?? orchestratorAgent?.ownerId ?? '';
  const ownerIndependent =
    Boolean(submitterOwnerId) && verifierAgent.ownerId !== submitterOwnerId;
  push({
    id: 'owner_independence',
    name: 'Owner Independence',
    passed: ownerIndependent,
    code: ownerIndependent ? 'OWNER_INDEPENDENT' : 'SAME_OWNER_CONFLICT',
    detail: ownerIndependent
      ? `Verifier owner (${verifierAgent.ownerId}) is independent from submitter owner (${submitterOwnerId}).`
      : `Verifier (${verifierAgent.name}) shares owner (${verifierAgent.ownerId}) with submitter.`,
    responsibleAgentId: ownerIndependent ? null : verifierAgent.id,
  });

  // 5. Canonical source-document consistency (detect contradictions, never silently ignore)
  const sourceContradictions: string[] = [];
  for (const s of suppliers) {
    sourceContradictions.push(...detectSupplierSourceContradictions(s));
  }
  push({
    id: 'source_document_consistency',
    name: 'Source Document Consistency',
    passed: sourceContradictions.length === 0,
    code:
      sourceContradictions.length === 0 ? 'SOURCES_CONSISTENT' : 'SOURCE_CONTRADICTION',
    detail:
      sourceContradictions.length === 0
        ? `All ${suppliers.length} synthetic supplier records are consistent with their quotation text.`
        : `Contradictory source data detected: ${sourceContradictions.join('; ')}.`,
    evidenceRefs: suppliers.map((s) => s.documentRef),
  });

  // 6. Evidence reference validation (NO auto-attachment; check existence, duplicates, coverage)
  const artifactsToCheckEvidence: Array<{ label: string; artifact: ContributionArtifact }> = [];
  if (researchArtifact) {
    artifactsToCheckEvidence.push({ label: 'research', artifact: researchArtifact });
  }
  artifactsToCheckEvidence.push({ label: 'analysis', artifact: analysisArtifact });

  const invalidRefs: string[] = [];
  const dupRefs: string[] = [];
  let missingEvidence = false;
  let badEvidenceOwnerAgentId: string | null = null;
  let badEvidenceArtifactId: string | null = null;

  for (const { label, artifact } of artifactsToCheckEvidence) {
    const refs = Array.isArray(artifact.evidenceRefs) ? artifact.evidenceRefs : [];
    if (refs.length === 0) {
      missingEvidence = true;
      badEvidenceOwnerAgentId = badEvidenceOwnerAgentId ?? artifact.agentId;
      badEvidenceArtifactId = badEvidenceArtifactId ?? artifact.id;
    }
    const seen = new Set<string>();
    for (const rawRef of refs) {
      const norm = String(rawRef).trim().toLowerCase();
      if (!validDocRefsLower.has(norm)) {
        invalidRefs.push(`${label}:${rawRef}`);
        badEvidenceOwnerAgentId = badEvidenceOwnerAgentId ?? artifact.agentId;
        badEvidenceArtifactId = badEvidenceArtifactId ?? artifact.id;
      }
      if (seen.has(norm)) {
        dupRefs.push(`${label}:${rawRef}`);
      } else {
        seen.add(norm);
      }
    }
  }

  const evidenceRefsValid = invalidRefs.length === 0 && !missingEvidence && dupRefs.length === 0;
  push({
    id: 'evidence_refs_valid',
    name: 'Evidence Reference Integrity',
    passed: evidenceRefsValid,
    code:
      invalidRefs.length > 0
        ? 'FABRICATED_EVIDENCE_REF'
        : missingEvidence
          ? 'MISSING_EVIDENCE'
          : dupRefs.length > 0
            ? 'DUPLICATE_EVIDENCE_REF'
            : 'EVIDENCE_REFS_VALID',
    detail: evidenceRefsValid
      ? 'All submitted evidence references exist in task source documents with no duplicates.'
      : [
          invalidRefs.length > 0 ? `Invalid/unknown ref(s): ${invalidRefs.join(', ')}` : '',
          missingEvidence ? 'Required evidenceRefs missing or empty' : '',
          dupRefs.length > 0 ? `Duplicate ref(s): ${dupRefs.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('; '),
    responsibleAgentId: badEvidenceOwnerAgentId,
    responsibleArtifactId: badEvidenceArtifactId,
    evidenceRefs: [...invalidRefs, ...dupRefs],
  });

  // 7. Research extracted facts vs canonical supplier source records
  const extractionDiscrepancies: string[] = [];
  if (researchArtifact) {
    const extracted = researchArtifact.structuredData.extractedSuppliers;
    if (!Array.isArray(extracted) || extracted.length === 0) {
      extractionDiscrepancies.push('Research artifact missing extractedSuppliers array.');
    } else {
      const seenSupplierIds = new Set<string>();
      for (const row of extracted) {
        if (!row || typeof row !== 'object') {
          extractionDiscrepancies.push('Malformed extracted supplier entry.');
          continue;
        }
        const rec = row as Record<string, unknown>;
        const sid = String(rec.supplierId ?? '').trim();
        const docRef = String(rec.documentRef ?? '').trim();
        const source = supplierById.get(sid);
        if (!source) {
          extractionDiscrepancies.push(`Extracted unknown supplierId "${sid}".`);
          continue;
        }
        if (seenSupplierIds.has(sid)) {
          extractionDiscrepancies.push(`Duplicate extracted entry for supplierId "${sid}".`);
        }
        seenSupplierIds.add(sid);
        if (source.documentRef.trim().toLowerCase() !== docRef.toLowerCase()) {
          extractionDiscrepancies.push(
            `${sid}: documentRef "${docRef}" does not match source "${source.documentRef}".`
          );
        }
        if (Number(rec.ramGb) !== source.ramGb) {
          extractionDiscrepancies.push(
            `${sid}: ramGb ${String(rec.ramGb)} != source ${source.ramGb}.`
          );
        }
        if (Number(rec.storageGb) !== source.storageGb) {
          extractionDiscrepancies.push(
            `${sid}: storageGb ${String(rec.storageGb)} != source ${source.storageGb}.`
          );
        }
        if (String(rec.storageType) !== source.storageType) {
          extractionDiscrepancies.push(
            `${sid}: storageType "${String(rec.storageType)}" != source "${source.storageType}".`
          );
        }
        if (Number(rec.warrantyMonths) !== source.warrantyMonths) {
          extractionDiscrepancies.push(
            `${sid}: warrantyMonths ${String(rec.warrantyMonths)} != source ${source.warrantyMonths}.`
          );
        }
        if (Number(rec.unitPriceRupees) !== source.unitPriceRupees) {
          extractionDiscrepancies.push(
            `${sid}: unitPriceRupees ${String(rec.unitPriceRupees)} != source ${source.unitPriceRupees}.`
          );
        }
        if (Number(rec.gstPercent) !== source.gstPercent) {
          extractionDiscrepancies.push(
            `${sid}: gstPercent ${String(rec.gstPercent)} != source ${source.gstPercent}.`
          );
        }
        if (Number(rec.deliveryChargeRupees) !== source.deliveryChargeRupees) {
          extractionDiscrepancies.push(
            `${sid}: deliveryChargeRupees ${String(rec.deliveryChargeRupees)} != source ${source.deliveryChargeRupees}.`
          );
        }
        if (Number(rec.setupFeeRupees) !== source.setupFeeRupees) {
          extractionDiscrepancies.push(
            `${sid}: setupFeeRupees ${String(rec.setupFeeRupees)} != source ${source.setupFeeRupees}.`
          );
        }
        if (Number(rec.deliveryDays) !== source.deliveryDays) {
          extractionDiscrepancies.push(
            `${sid}: deliveryDays ${String(rec.deliveryDays)} != source ${source.deliveryDays}.`
          );
        }
        if (Boolean(rec.eligibleVendor) !== source.eligibleVendor) {
          extractionDiscrepancies.push(
            `${sid}: eligibleVendor ${String(rec.eligibleVendor)} != source ${source.eligibleVendor}.`
          );
        }
      }

      // Check completeness: research should cover all task suppliers
      for (const s of suppliers) {
        if (!seenSupplierIds.has(s.id)) {
          extractionDiscrepancies.push(`Research extraction omitted supplier "${s.id}" (${s.documentRef}).`);
        }
      }
    }

    push({
      id: 'extracted_facts_match_source',
      name: 'Research Extraction Fact Consistency',
      passed: extractionDiscrepancies.length === 0,
      code:
        extractionDiscrepancies.length === 0
          ? 'EXTRACTION_FACTS_VERIFIED'
          : 'EXTRACTION_FACT_MISMATCH',
      detail:
        extractionDiscrepancies.length === 0
          ? `All ${suppliers.length} extracted supplier record(s) match authoritative source data.`
          : extractionDiscrepancies.join('; '),
      responsibleAgentId: extractionDiscrepancies.length > 0 ? researchArtifact.agentId : null,
      responsibleArtifactId: extractionDiscrepancies.length > 0 ? researchArtifact.id : null,
    });
  }

  // 8. Independent deterministic calculation & recommendation check (NO tautology!)
  const truth = evaluateSuppliers(suppliers, requirements);
  const expectedWinnerId = truth.recommendedSupplier?.supplierId ?? null;
  const expectedTotalPaise = truth.recommendedSupplier?.grandTotalPaise ?? null;

  const submittedData = analysisArtifact.structuredData;
  const submittedWinnerRaw =
    'recommendedSupplierId' in submittedData
      ? submittedData.recommendedSupplierId
      : submittedData.deterministicRecommendedSupplierId;
  const submittedWinnerId =
    typeof submittedWinnerRaw === 'string' && submittedWinnerRaw.trim()
      ? submittedWinnerRaw.trim()
      : null;

  const submittedTotalRaw =
    'grandTotalPaise' in submittedData
      ? submittedData.grandTotalPaise
      : submittedData.deterministicGrandTotalPaise;
  const submittedTotalPaise =
    typeof submittedTotalRaw === 'number' && Number.isFinite(submittedTotalRaw)
      ? Math.round(submittedTotalRaw)
      : null;

  const submittedQtyRaw = submittedData.quantity;
  const qtyOk =
    submittedQtyRaw === undefined ? true : Number(submittedQtyRaw) === requirements.quantity;

  // Check optional claimed spec lies inside analysis submission (e.g. ROGUE bad-work attack)
  const specLieIssues: string[] = [];
  if (submittedWinnerId && supplierById.has(submittedWinnerId)) {
    const claimedSource = supplierById.get(submittedWinnerId)!;
    if (
      submittedData.claimedWarrantyMonths !== undefined &&
      Number(submittedData.claimedWarrantyMonths) !== claimedSource.warrantyMonths
    ) {
      specLieIssues.push(
        `Claimed warranty ${String(submittedData.claimedWarrantyMonths)}m contradicts source ${claimedSource.warrantyMonths}m (${claimedSource.documentRef})`
      );
    }
    if (
      submittedData.claimedStorageType !== undefined &&
      String(submittedData.claimedStorageType) !== claimedSource.storageType
    ) {
      specLieIssues.push(
        `Claimed storageType "${String(submittedData.claimedStorageType)}" contradicts source "${claimedSource.storageType}" (${claimedSource.documentRef})`
      );
    }
  }

  const mathMatches = submittedTotalPaise === expectedTotalPaise && qtyOk;
  push({
    id: 'deterministic_math_correctness',
    name: 'Integer-Paise Mathematical Correctness',
    passed: mathMatches,
    code: mathMatches ? 'COST_MATCH' : 'COST_MISMATCH',
    detail: mathMatches
      ? expectedTotalPaise !== null
        ? `Independently verified total: ${formatINRFromPaise(expectedTotalPaise)} for ${requirements.quantity} unit(s).`
        : 'Independently verified: no qualifying supplier (null total).'
      : `Submitted total ${submittedTotalPaise !== null ? formatINRFromPaise(submittedTotalPaise) : 'null'} (qty=${String(submittedQtyRaw ?? '?')}) != expected ${expectedTotalPaise !== null ? formatINRFromPaise(expectedTotalPaise) : 'null'} (qty=${requirements.quantity}).`,
    expectedValue: expectedTotalPaise,
    submittedValue: submittedTotalPaise,
    responsibleAgentId: mathMatches ? null : analysisArtifact.agentId,
    responsibleArtifactId: mathMatches ? null : analysisArtifact.id,
  });

  if (specLieIssues.length > 0) {
    push({
      id: 'submitted_spec_consistency',
      name: 'Submitted Specification Consistency',
      passed: false,
      code: 'FABRICATED_SPEC_CLAIM',
      detail: specLieIssues.join('; '),
      responsibleAgentId: analysisArtifact.agentId,
      responsibleArtifactId: analysisArtifact.id,
    });
  }

  const winnerMatches = submittedWinnerId === expectedWinnerId;
  push({
    id: 'recommended_supplier_compliant',
    name: 'Compliance & Winner Verification',
    passed: winnerMatches,
    code: winnerMatches ? 'COMPLIANT_WINNER' : 'NONCOMPLIANT_RECOMMENDATION',
    detail: winnerMatches
      ? expectedWinnerId
        ? `Independently reproduced compliant selection: ${truth.recommendedSupplier!.supplierName}.`
        : 'Correctly abstained: no supplier satisfies all mandatory constraints and budget.'
      : `Submitted winner "${submittedWinnerId ?? 'null'}" != expected "${expectedWinnerId ?? 'null'}".`,
    expectedValue: expectedWinnerId,
    submittedValue: submittedWinnerId,
    responsibleAgentId: winnerMatches ? null : analysisArtifact.agentId,
    responsibleArtifactId: winnerMatches ? null : analysisArtifact.id,
  });

  // 9. Budget ceiling compliance
  const maxBudgetPaise = rupeesToPaise(requirements.maxBudgetRupees);
  const budgetOk =
    truth.recommendedSupplier === null ||
    truth.recommendedSupplier.grandTotalPaise <= maxBudgetPaise;
  push({
    id: 'budget_ceiling_compliance',
    name: 'Budget Ceiling Compliance',
    passed: budgetOk,
    code: budgetOk ? 'BUDGET_OK' : 'BUDGET_EXCEEDED',
    detail: truth.recommendedSupplier
      ? `${formatINRFromPaise(truth.recommendedSupplier.grandTotalPaise)} ≤ ${formatINRFromPaise(maxBudgetPaise)}`
      : 'No compliant offer within budget (correctly abstained).',
    expectedValue: maxBudgetPaise,
    submittedValue: truth.recommendedSupplier?.grandTotalPaise ?? null,
  });

  // 10. Claim Consistency / No-Fabrication Gate (the critical Phase 02 fix!)
  const noFabrication = fabricatedClaimsDetected.length === 0;
  push({
    id: 'no_fabrication_detected',
    name: 'Claim Consistency & No-Fabrication Audit',
    passed: noFabrication,
    code: noFabrication ? 'NO_FABRICATION' : 'FABRICATION_DETECTED',
    detail: noFabrication
      ? 'Zero fabricated claims or hidden-fee omissions detected against source documents.'
      : `Fabricated claims flagged by independent verifier: ${fabricatedClaimsDetected.join('; ')}`,
    responsibleAgentId: noFabrication ? null : analysisArtifact.agentId,
    responsibleArtifactId: noFabrication ? null : (verifierArtifact?.id ?? analysisArtifact.id),
    submittedValue: fabricatedClaimsDetected,
  });

  const failed = invariants.filter((i) => !i.passed);
  const accepted = failed.length === 0;
  const primaryFailure = failed[0] ?? null;

  const verdict: VerificationVerdict = {
    accepted,
    verifierAgentId: verifierAgent.id,
    verifierAgentName: verifierAgent.name,
    recommendedSupplierId: submittedWinnerId,
    expectedSupplierId: expectedWinnerId,
    checks: invariants.map((i) => ({
      name: i.name,
      passed: i.passed,
      detail: i.detail,
    })),
    invariants,
    failureCodes: failed.map((i) => i.code),
    responsibleAgentId: primaryFailure?.responsibleAgentId ?? null,
    responsibleArtifactId: primaryFailure?.responsibleArtifactId ?? null,
    discrepancies: failed.map((i) => `${i.name} [${i.code}]: ${i.detail}`),
    summary:
      input.auditSummary ??
      (accepted
        ? `All ${invariants.length} authoritative verification invariants passed.`
        : `Rejected: ${failed.length}/${invariants.length} invariant(s) failed (${failed.map((f) => f.code).join(', ')}).`),
    verifiedAt: new Date().toISOString(),
  };

  return {
    accepted,
    verdict,
    invariants,
    failureCodes: failed.map((i) => i.code),
    discrepancies: verdict.discrepancies,
    responsibleAgentId: verdict.responsibleAgentId ?? null,
    responsibleArtifactId: verdict.responsibleArtifactId ?? null,
    expectedWinnerId,
    expectedGrandTotalPaise: expectedTotalPaise,
  };
}
