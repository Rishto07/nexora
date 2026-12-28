export type AgentStatus = 'active' | 'suspended' | 'revoked';

export type TaskState =
  | 'CREATED'
  | 'DISCOVERING'
  | 'ASSIGNED'
  | 'RUNNING'
  | 'SUBMITTED'
  | 'VERIFYING'
  | 'VERIFIED'
  | 'REJECTED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED';

export type MessageType =
  | 'TASK_REQUEST'
  | 'DISCOVERY_QUERY'
  | 'TASK_DELEGATION'
  | 'EVIDENCE_SUBMISSION'
  | 'ANALYSIS_SUBMISSION'
  | 'VERIFICATION_VERDICT'
  | 'TASK_COMPLETION'
  | 'ATTACK_PROBE'
  | 'SYSTEM_NOTICE';

export type ReputationEventType =
  | 'VERIFIED_TASK_REWARD'
  | 'REJECTED_WORK_PENALTY'
  | 'SECURITY_VIOLATION_PENALTY'
  | 'REJECTED_FORGERY_ATTEMPT'
  | 'REJECTED_SELF_REVIEW'
  | 'REJECTED_MISSING_RECEIPT'
  | 'REJECTED_DUPLICATE_REWARD'
  | 'REJECTED_SAME_OWNER_VERIFICATION'
  | 'REJECTED_REPLAYED_EVENT'
  | 'REJECTED_UNRELATED_RECEIPT'
  | 'REJECTED_NONPARTICIPANT'
  | 'REJECTED_UNAUTHORIZED_REVIEWER'
  | 'REJECTED_FARMING_DUPLICATE';

export type PermissionScope =
  | 'evidence.read'
  | 'evidence.extract'
  | 'task.delegate'
  | 'agent.discover'
  | 'analysis.write'
  | 'result.verify'
  | 'contribution.submit';

export type Capability =
  | 'document_extraction'
  | 'evidence_structuring'
  | 'task_orchestration'
  | 'procurement_analysis'
  | 'deterministic_calculation'
  | 'independent_verification'
  | 'constraint_audit'
  | 'fraud_detection';

export interface OwnerRecord {
  id: string;
  displayName: string;
  organization: string;
  email: string;
  trustTier: 'verified_test_account' | 'sandbox_adversarial';
  createdAt: string;
}

export interface AgentProfile {
  id: string;
  name: string;
  roleTitle: string;
  description: string;
  ownerId: string;
  ownerName: string;
  ownerOrg: string;
  publicKeyPem: string;
  keyFingerprint: string;
  capabilities: Capability[];
  scopes: PermissionScope[];
  modelProvider: string;
  modelName: string;
  availability: 'available' | 'busy' | 'offline';
  categories: string[];
  reputation: number;
  verifiedTaskCount: number;
  rejectedTaskCount: number;
  securityIncidentCount: number;
  status: AgentStatus;
  isAdversarial: boolean;
  createdAt: string;
  proofOfPossession: string;
}

export interface SignedEnvelope {
  protocolVersion: 'nexora.hermes.v1';
  messageId: string;
  senderAgentId: string;
  recipientAgentId: string;
  messageType: MessageType;
  taskId: string;
  timestamp: string;
  expiresAt: string;
  nonce: string;
  payload: unknown;
  payloadHash: string;
  signature: string;
}

export interface EnvelopeVerificationResult {
  valid: boolean;
  code:
    | 'VALID'
    | 'INVALID_PROTOCOL'
    | 'INVALID_SIZE'
    | 'UNKNOWN_SENDER'
    | 'UNKNOWN_RECIPIENT'
    | 'AGENT_REVOKED'
    | 'AGENT_SUSPENDED'
    | 'RECIPIENT_REVOKED'
    | 'RECIPIENT_SUSPENDED'
    | 'INVALID_SCOPE'
    | 'EXPIRED_MESSAGE'
    | 'LIFETIME_EXCEEDED'
    | 'FUTURE_TIMESTAMP'
    | 'REPLAYED_NONCE'
    | 'DUPLICATE_MESSAGE_ID'
    | 'PAYLOAD_HASH_MISMATCH'
    | 'SIGNATURE_INVALID'
    | 'MALFORMED_PAYLOAD'
    | 'INVALID_TASK_REF';
  reason: string;
  senderId: string;
  verifiedAt: string;
  payloadHash?: string;
}

export interface DiscoveryQuery {
  requestorAgentId: string;
  requiredCapabilities: Capability[];
  requiredScopes: PermissionScope[];
  taskCategory?: string;
  requireOwnerIndependenceFrom?: string[];
  excludeAgentIds?: string[];
  minimumReputation?: number;
}

export interface DiscoveryCandidateDecision {
  agentId: string;
  agentName: string;
  ownerId: string;
  reputation: number;
  eligible: boolean;
  rejectionReasons: string[];
  scoreBreakdown: {
    reputationScore: number;
    reliabilityScore: number;
    capabilityBonus: number;
    categoryBonus: number;
    totalScore: number;
  } | null;
  selected: boolean;
}

export interface DiscoveryResult {
  query: DiscoveryQuery;
  selectedAgentId: string | null;
  selectedAgentName: string | null;
  consideredCount: number;
  eligibleCount: number;
  explanation: string;
  candidates: DiscoveryCandidateDecision[];
  timestamp: string;
}

export interface SupplierQuotation {
  id: string;
  supplierName: string;
  documentRef: string;
  rawDocumentText: string;
  modelName: string;
  processor: string;
  ramGb: number;
  storageGb: number;
  storageType: 'NVMe SSD' | 'SATA SSD' | 'HDD';
  warrantyMonths: number;
  unitPriceRupees: number;
  gstPercent: number;
  deliveryChargeRupees: number;
  setupFeeRupees: number;
  advertisedPriceExcludesCharges: boolean;
  deliveryDays: number;
  eligibleVendor: boolean;
  notes: string;
  isSynthetic: true;
}

export interface ProcurementRequirements {
  title: string;
  institutionName: string;
  quantity: number;
  maxBudgetRupees: number;
  minRamGb: number;
  minStorageGb: number;
  requireSsd: boolean;
  minWarrantyMonths: number;
  maxDeliveryDays: number;
  requiredProcessorHint: string;
}

export interface SupplierCostCalculation {
  supplierId: string;
  supplierName: string;
  documentRef: string;
  quantity: number;
  unitPricePaise: number;
  subtotalPaise: number;
  gstPaise: number;
  deliveryPaise: number;
  setupFeePaise: number;
  grandTotalPaise: number;
  gstPercent: number;
  withinBudget: boolean;
  complianceIssues: string[];
  compliant: boolean;
  scoreRank: number | null;
}

export interface ContributionArtifact {
  id: string;
  taskId: string;
  agentId: string;
  agentName: string;
  stage: 'extraction' | 'analysis' | 'verification' | 'adversarial_submission';
  summary: string;
  structuredData: Record<string, unknown>;
  evidenceRefs: string[];
  contentHash: string;
  signature: string;
  signedByPublicKey: string;
  modelUsed: string;
  createdAt: string;
  quarantined?: boolean;
}

export type ExecutionMode = 'LIVE_GEMINI' | 'DETERMINISTIC_DEMO' | 'DETERMINISTIC_TEST';

export type ProviderFailureCategory =
  | 'MISSING_API_KEY'
  | 'MODEL_UNAVAILABLE'
  | 'INVALID_JSON'
  | 'SCHEMA_INVALID'
  | 'RATE_LIMIT'
  | 'TIMEOUT'
  | 'PROVIDER_ERROR'
  | 'CANCELLED'
  | 'EMERGENCY_STOP';

export interface ModelExecutionMeta {
  requestedProvider: ExecutionMode;
  actualModelUsed: string | null;
  executionMode: ExecutionMode;
  attemptCount: number;
  successfulCalls: number;
  failureCategory: ProviderFailureCategory | null;
  totalDurationMs: number;
}

export interface VerificationInvariantResult {
  id: string;
  name: string;
  passed: boolean;
  code: string;
  detail: string;
  responsibleAgentId?: string | null;
  responsibleArtifactId?: string | null;
  expectedValue?: unknown;
  submittedValue?: unknown;
  evidenceRefs?: string[];
}

export interface VerificationVerdict {
  accepted: boolean;
  verifierAgentId: string;
  verifierAgentName: string;
  recommendedSupplierId: string | null;
  expectedSupplierId: string | null;
  checks: Array<{
    name: string;
    passed: boolean;
    detail: string;
  }>;
  invariants?: VerificationInvariantResult[];
  failureCodes?: string[];
  responsibleAgentId?: string | null;
  responsibleArtifactId?: string | null;
  discrepancies: string[];
  summary: string;
  verifiedAt: string;
}

export interface TaskRecord {
  id: string;
  title: string;
  state: TaskState;
  stateHistory: Array<{ state: TaskState; timestamp: string; note: string }>;
  ownerUser: string;
  requirements: ProcurementRequirements;
  supplierSnapshot: SupplierQuotation[];
  assignedAgents: {
    orchestratorId: string | null;
    researcherId: string | null;
    verifierId: string | null;
  };
  discoveryLogs: DiscoveryResult[];
  calculations: SupplierCostCalculation[];
  contributions: ContributionArtifact[];
  messages: SignedEnvelope[];
  verification: VerificationVerdict | null;
  recommendedSupplierId: string | null;
  receiptId: string | null;
  retryCount: number;
  maxRetries: number;
  deadlineAt: string;
  errorMessage: string | null;
  cancellationReason: string | null;
  reassignedFrom: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  isLiveGemini: boolean;
  geminiNote: string | null;
  executionMode?: ExecutionMode;
  executionMeta?: ModelExecutionMeta;
  failureCategory?: ProviderFailureCategory | null;
  quarantinedArtifactIds?: string[];
  rewardSuppressedReason?: string | null;
}

export interface ReputationEvent {
  id: string;
  agentId: string;
  agentName: string;
  previousScore: number;
  newScore: number;
  delta: number;
  eventType: ReputationEventType;
  accepted: boolean;
  reason: string;
  taskId: string | null;
  evidenceRef: string;
  rewardKey: string | null;
  timestamp: string;
}

export interface ProofReceiptPayload {
  protocolVersion: 'nexora.omega.receipt.v1';
  receiptId: string;
  taskId: string;
  taskTitle: string;
  taskInputHash: string;
  participatingAgents: Array<{
    agentId: string;
    name: string;
    ownerId: string;
    role: string;
    keyFingerprint: string;
    publicKeyPem: string;
  }>;
  contributions: Array<{
    id: string;
    stage: string;
    agentId: string;
    contentHash: string;
    signature: string;
  }>;
  evidenceHashes: Array<{
    documentRef: string;
    sha256: string;
  }>;
  verificationOutcome: {
    accepted: boolean;
    verifierAgentId: string;
    checksPassed: number;
    checksTotal: number;
    summary: string;
  };
  finalResultHash: string;
  recommendedSupplierId: string | null;
  recommendedGrandTotalPaise: number | null;
  reputationEventRefs: string[];
  reputationEventDigests?: Array<{
    id: string;
    sha256: string;
  }>;
  issuedAt: string;
  trustAnchorFingerprint: string;
}

export interface ProofOfCollaborationReceipt {
  payload: ProofReceiptPayload;
  networkSignature: string;
  embeddedTrustAnchorPublicKeyPem?: string;
}

export type ReceiptVerificationLevel =
  | 'INVALID'
  | 'SIGNATURE_VERIFIED'
  | 'FULLY_VERIFIED';

export interface ReceiptVerificationReport {
  overallValid: boolean;
  verificationLevel?: ReceiptVerificationLevel;
  checks: Array<{
    id: string;
    label: string;
    passed: boolean;
    status?: 'PASS' | 'FAIL' | 'NOT_CHECKED';
    detail: string;
  }>;
  trustAnchorExplanation: string;
  verifiedAgainstFingerprint: string;
  timestamp: string;
}

export interface PortableVerificationBundle {
  bundleVersion: 'nexora.omega.bundle.v1';
  receipt: ProofOfCollaborationReceipt;
  taskInput: {
    taskId: string;
    requirements: ProcurementRequirements;
    suppliers: SupplierQuotation[];
  };
  contributions: ContributionArtifact[];
  verdict: VerificationVerdict | null;
  finalResult: {
    recommendedSupplierId: string | null;
    calculations: SupplierCostCalculation[];
  };
  reputationEvents: ReputationEvent[];
  trustAnchorFingerprint: string;
  exportedAt: string;
}

export interface AttackSubTestResult {
  name: string;
  attemptedAction: string;
  securityCode: string;
  blocked: boolean;
  detail: string;
  evidence: Record<string, unknown>;
}

export interface AttackRunResult {
  id: string;
  attackKey: 'impostor' | 'phantom_swarm' | 'false_prophet';
  attackTitle: string;
  status: 'PASS' | 'PARTIAL' | 'FAIL';
  summary: string;
  payloadSummary: string;
  initialState: Record<string, unknown>;
  finalState: Record<string, unknown>;
  reputationChanges: Array<{
    agentId: string;
    agentName: string;
    before: number;
    after: number;
    delta: number;
    note: string;
  }>;
  protectedStateIntact: boolean;
  subTests: AttackSubTestResult[];
  limitations: string;
  executedAt: string;
}

export interface AuditEvent {
  id: string;
  category: 'identity' | 'discovery' | 'messaging' | 'task' | 'verification' | 'reputation' | 'security' | 'operator' | 'receipt';
  severity: 'info' | 'warning' | 'critical';
  actor: string;
  summary: string;
  details: Record<string, unknown>;
  timestamp: string;
}

export interface NetworkControlState {
  paused: boolean;
  emergencyStop: boolean;
  activeReason: string | null;
  activeTaskIds: string[];
  lastOperatorActionAt: string | null;
  lastOperatorActor: string | null;
  geminiConfigured: boolean;
  geminiModel: string;
  persistenceMode: 'sqlite_persistent';
  trustAnchorFingerprint: string;
  trustAnchorPublicKeyPem: string;
}

export interface OperatorAuthStatus {
  passcodeEnvConfigured: boolean;
  localCredentialClaimed: boolean;
  requiresBootstrap: boolean;
  authenticated: boolean;
  operatorLabel: string | null;
}
