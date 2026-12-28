import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { z } from 'zod';
import { canonicalJson } from '../shared/domain';
import type {
  AgentProfile,
  ContributionArtifact,
  EnvelopeVerificationResult,
  MessageType,
  PermissionScope,
  PortableVerificationBundle,
  ProofOfCollaborationReceipt,
  ProofReceiptPayload,
  ReceiptVerificationLevel,
  ReceiptVerificationReport,
  ReputationEvent,
  SignedEnvelope,
} from '../shared/types';

export const HERMES_DOMAIN = 'NEXORA-HERMES-v1|';
export const POP_DOMAIN = 'NEXORA-GENESIS-POP-v1|';
export const RECEIPT_DOMAIN = 'NEXORA-OMEGA-RECEIPT-v1|';
export const MAX_ENVELOPE_BYTES = 128 * 1024;
export const MAX_RECEIPT_BYTES = 256 * 1024;
export const MAX_CLOCK_SKEW_MS = 60 * 1000;
export const DEFAULT_ENVELOPE_TTL_MS = 5 * 60 * 1000;
export const MAX_ENVELOPE_TTL_MS = 10 * 60 * 1000;

export const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

/**
 * Server-owned permission mapping per Hermes message type.
 * Callers cannot downgrade or skip required authorization scopes.
 */
export const REQUIRED_SCOPE_BY_MESSAGE_TYPE: Partial<Record<MessageType, PermissionScope>> = {
  TASK_DELEGATION: 'task.delegate',
  EVIDENCE_SUBMISSION: 'evidence.extract',
  ANALYSIS_SUBMISSION: 'analysis.write',
  VERIFICATION_VERDICT: 'result.verify',
  DISCOVERY_QUERY: 'agent.discover',
};

const sha256Schema = z.string().regex(SHA256_HEX_RE, 'Expected 64-character hex SHA-256 digest');
const base64SigSchema = z.string().min(60).max(512);

const receiptPayloadSchema = z.object({
  protocolVersion: z.literal('nexora.omega.receipt.v1'),
  receiptId: z.string().min(3).max(120),
  taskId: z.string().min(3).max(120),
  taskTitle: z.string().min(1).max(240),
  taskInputHash: sha256Schema,
  participatingAgents: z
    .array(
      z.object({
        agentId: z.string().min(3).max(120),
        name: z.string().min(1).max(120),
        ownerId: z.string().min(1).max(120),
        role: z.string().min(1).max(60),
        keyFingerprint: z.string().min(8).max(120),
        publicKeyPem: z.string().min(32).max(2048),
      })
    )
    .min(1)
    .max(12),
  contributions: z
    .array(
      z.object({
        id: z.string().min(2).max(120),
        stage: z.string().min(2).max(60),
        agentId: z.string().min(3).max(120),
        contentHash: sha256Schema,
        signature: base64SigSchema,
      })
    )
    .min(1)
    .max(24),
  evidenceHashes: z
    .array(
      z.object({
        documentRef: z.string().min(2).max(120),
        sha256: sha256Schema,
      })
    )
    .min(1)
    .max(24),
  verificationOutcome: z.object({
    accepted: z.boolean(),
    verifierAgentId: z.string().min(3).max(120),
    checksPassed: z.number().int().min(0),
    checksTotal: z.number().int().min(1),
    summary: z.string().min(1).max(2000),
  }),
  finalResultHash: sha256Schema,
  recommendedSupplierId: z.string().min(1).max(120).nullable(),
  recommendedGrandTotalPaise: z.number().int().min(0).nullable(),
  reputationEventRefs: z.array(z.string().min(2).max(120)).max(24),
  reputationEventDigests: z
    .array(
      z.object({
        id: z.string().min(2).max(120),
        sha256: sha256Schema,
      })
    )
    .max(24)
    .optional(),
  issuedAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid ISO timestamp'),
  trustAnchorFingerprint: z.string().min(8).max(120),
});

export function computeReputationEventDigest(evt: ReputationEvent): string {
  return sha256Hex(
    canonicalJson({
      id: evt.id,
      agentId: evt.agentId,
      agentName: evt.agentName,
      previousScore: evt.previousScore,
      newScore: evt.newScore,
      delta: evt.delta,
      eventType: evt.eventType,
      accepted: evt.accepted,
      reason: evt.reason,
      taskId: evt.taskId,
      evidenceRef: evt.evidenceRef,
      rewardKey: evt.rewardKey,
      timestamp: evt.timestamp,
    })
  );
}

export function computeContributionArtifactDigest(
  artifact: Omit<ContributionArtifact, 'contentHash' | 'signature' | 'signedByPublicKey'>
): string {
  return sha256Hex(
    JSON.stringify({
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
    })
  );
}

const proofReceiptSchema = z.object({
  payload: receiptPayloadSchema,
  networkSignature: base64SigSchema,
  embeddedTrustAnchorPublicKeyPem: z.string().min(32).max(2048).optional(),
});

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export interface GeneratedKeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
  keyFingerprint: string;
  agentId: string;
  proofOfPossession: string;
}

export function deriveAgentIdFromPublicKey(publicKeyPem: string): {
  agentId: string;
  keyFingerprint: string;
} {
  const hash = sha256Hex(publicKeyPem.trim());
  return {
    agentId: `nx_agent_${hash.slice(0, 16)}`,
    keyFingerprint: `ed25519:${hash.slice(0, 12)}:${hash.slice(12, 24)}`,
  };
}

export function generateEd25519Identity(): GeneratedKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const { agentId, keyFingerprint } = deriveAgentIdFromPublicKey(publicKeyPem);
  const proofOfPossession = signBytes(
    privateKeyPem,
    `${POP_DOMAIN}${agentId}|${keyFingerprint}`
  );
  return {
    publicKeyPem,
    privateKeyPem,
    keyFingerprint,
    agentId,
    proofOfPossession,
  };
}

export function signBytes(privateKeyPem: string, canonicalMessage: string): string {
  const privKey = createPrivateKey(privateKeyPem);
  return cryptoSign(null, Buffer.from(canonicalMessage, 'utf8'), privKey).toString('base64');
}

export function verifyBytes(
  publicKeyPem: string,
  canonicalMessage: string,
  signatureBase64: string
): boolean {
  try {
    const pubKey = createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(signatureBase64, 'base64');
    return cryptoVerify(null, Buffer.from(canonicalMessage, 'utf8'), pubKey, sigBuf);
  } catch {
    return false;
  }
}

export function verifyProofOfPossession(
  publicKeyPem: string,
  agentId: string,
  keyFingerprint: string,
  proofBase64: string
): boolean {
  return verifyBytes(publicKeyPem, `${POP_DOMAIN}${agentId}|${keyFingerprint}`, proofBase64);
}

export function envelopeSigningInput(envelope: Omit<SignedEnvelope, 'signature'>): string {
  return (
    HERMES_DOMAIN +
    canonicalJson({
      protocolVersion: envelope.protocolVersion,
      messageId: envelope.messageId,
      senderAgentId: envelope.senderAgentId,
      recipientAgentId: envelope.recipientAgentId,
      messageType: envelope.messageType,
      taskId: envelope.taskId,
      timestamp: envelope.timestamp,
      expiresAt: envelope.expiresAt,
      nonce: envelope.nonce,
      payloadHash: envelope.payloadHash,
    })
  );
}

export function createSignedEnvelope(params: {
  senderAgentId: string;
  senderPrivateKeyPem: string;
  recipientAgentId: string;
  messageType: MessageType;
  taskId: string;
  payload: unknown;
  ttlMs?: number;
  timestampOverride?: string;
  expiresAtOverride?: string;
  nonceOverride?: string;
}): SignedEnvelope {
  const nowMs = Date.now();
  const timestamp = params.timestampOverride ?? new Date(nowMs).toISOString();
  const expiresAt =
    params.expiresAtOverride ?? new Date(nowMs + (params.ttlMs ?? DEFAULT_ENVELOPE_TTL_MS)).toISOString();
  const nonce = params.nonceOverride ?? randomUUID();
  const payloadHash = sha256Hex(canonicalJson(params.payload));

  const base: Omit<SignedEnvelope, 'signature'> = {
    protocolVersion: 'nexora.hermes.v1',
    messageId: `msg_${randomUUID().slice(0, 12)}`,
    senderAgentId: params.senderAgentId,
    recipientAgentId: params.recipientAgentId,
    messageType: params.messageType,
    taskId: params.taskId,
    timestamp,
    expiresAt,
    nonce,
    payload: params.payload,
    payloadHash,
  };

  const signature = signBytes(params.senderPrivateKeyPem, envelopeSigningInput(base));
  return { ...base, signature };
}

export function verifySignedEnvelope(params: {
  envelope: SignedEnvelope;
  senderAgent: AgentProfile | null;
  recipientAgent?: AgentProfile | null;
  requireKnownRecipient?: boolean;
  requiredScope?: PermissionScope;
  hasNonceBeenUsed: (nonce: string) => boolean;
  hasMessageIdBeenUsed?: (messageId: string) => boolean;
  validTaskIds?: Set<string>;
  nowMs?: number;
}): EnvelopeVerificationResult {
  const {
    envelope,
    senderAgent,
    recipientAgent,
    requireKnownRecipient = false,
    requiredScope,
    hasNonceBeenUsed,
    hasMessageIdBeenUsed,
    validTaskIds,
  } = params;
  const nowMs = params.nowMs ?? Date.now();
  const verifiedAt = new Date(nowMs).toISOString();

  if (!envelope || typeof envelope !== 'object') {
    return {
      valid: false,
      code: 'MALFORMED_PAYLOAD',
      reason: 'Envelope must be a JSON object',
      senderId: 'unknown',
      verifiedAt,
    };
  }

  let serializedSize = 0;
  try {
    serializedSize = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
  } catch {
    return {
      valid: false,
      code: 'MALFORMED_PAYLOAD',
      reason: 'Envelope payload cannot be serialized as JSON',
      senderId: typeof envelope.senderAgentId === 'string' ? envelope.senderAgentId : 'unknown',
      verifiedAt,
    };
  }
  if (serializedSize > MAX_ENVELOPE_BYTES) {
    return {
      valid: false,
      code: 'INVALID_SIZE',
      reason: `Envelope size ${serializedSize} bytes exceeds limit ${MAX_ENVELOPE_BYTES} bytes`,
      senderId: envelope.senderAgentId || 'unknown',
      verifiedAt,
    };
  }

  if (envelope.protocolVersion !== 'nexora.hermes.v1') {
    return {
      valid: false,
      code: 'INVALID_PROTOCOL',
      reason: `Unsupported protocol version: ${String(envelope.protocolVersion)}`,
      senderId: envelope.senderAgentId || 'unknown',
      verifiedAt,
    };
  }

  if (
    typeof envelope.messageId !== 'string' || !envelope.messageId.trim() ||
    typeof envelope.senderAgentId !== 'string' || !envelope.senderAgentId.trim() ||
    typeof envelope.recipientAgentId !== 'string' || !envelope.recipientAgentId.trim() ||
    typeof envelope.nonce !== 'string' || envelope.nonce.length < 8 || envelope.nonce.length > 128 ||
    typeof envelope.signature !== 'string' || !envelope.signature.trim() ||
    typeof envelope.payloadHash !== 'string' || !SHA256_HEX_RE.test(envelope.payloadHash) ||
    typeof envelope.taskId !== 'string' || !envelope.taskId.trim()
  ) {
    return {
      valid: false,
      code: 'MALFORMED_PAYLOAD',
      reason: 'Envelope missing or malformed required signed header fields',
      senderId: typeof envelope.senderAgentId === 'string' ? envelope.senderAgentId : 'unknown',
      verifiedAt,
    };
  }

  if (validTaskIds && !validTaskIds.has(envelope.taskId)) {
    return {
      valid: false,
      code: 'INVALID_TASK_REF',
      reason: `Task reference "${envelope.taskId}" is not recognized`,
      senderId: envelope.senderAgentId,
      verifiedAt,
    };
  }

  if (!senderAgent) {
    return {
      valid: false,
      code: 'UNKNOWN_SENDER',
      reason: `Claimed sender "${envelope.senderAgentId}" is not registered`,
      senderId: envelope.senderAgentId,
      verifiedAt,
    };
  }

  if (senderAgent.status === 'revoked') {
    return {
      valid: false,
      code: 'AGENT_REVOKED',
      reason: `Agent ${senderAgent.name} credentials have been permanently revoked`,
      senderId: senderAgent.id,
      verifiedAt,
    };
  }

  if (senderAgent.status === 'suspended') {
    return {
      valid: false,
      code: 'AGENT_SUSPENDED',
      reason: `Agent ${senderAgent.name} is currently suspended`,
      senderId: senderAgent.id,
      verifiedAt,
    };
  }

  if (requireKnownRecipient && !recipientAgent) {
    return {
      valid: false,
      code: 'UNKNOWN_RECIPIENT',
      reason: `Recipient "${envelope.recipientAgentId}" is not registered in the network`,
      senderId: senderAgent.id,
      verifiedAt,
    };
  }

  if (recipientAgent) {
    if (recipientAgent.status === 'revoked') {
      return {
        valid: false,
        code: 'RECIPIENT_REVOKED',
        reason: `Recipient ${recipientAgent.name} credentials have been permanently revoked`,
        senderId: senderAgent.id,
        verifiedAt,
      };
    }
    if (recipientAgent.status === 'suspended') {
      return {
        valid: false,
        code: 'RECIPIENT_SUSPENDED',
        reason: `Recipient ${recipientAgent.name} is currently suspended`,
        senderId: senderAgent.id,
        verifiedAt,
      };
    }
  }

  const tsMs = Date.parse(envelope.timestamp);
  const expMs = Date.parse(envelope.expiresAt);
  if (Number.isNaN(tsMs) || Number.isNaN(expMs)) {
    return {
      valid: false,
      code: 'MALFORMED_PAYLOAD',
      reason: 'Invalid timestamp or expiresAt format',
      senderId: senderAgent.id,
      verifiedAt,
    };
  }
  if (expMs <= tsMs) {
    return {
      valid: false,
      code: 'MALFORMED_PAYLOAD',
      reason: 'Envelope expiresAt must be strictly after timestamp',
      senderId: senderAgent.id,
      verifiedAt,
    };
  }
  if (expMs - tsMs > MAX_ENVELOPE_TTL_MS) {
    return {
      valid: false,
      code: 'LIFETIME_EXCEEDED',
      reason: `Envelope lifetime ${Math.round((expMs - tsMs) / 1000)}s exceeds maximum permitted ${MAX_ENVELOPE_TTL_MS / 1000}s`,
      senderId: senderAgent.id,
      verifiedAt,
    };
  }
  if (tsMs > nowMs + MAX_CLOCK_SKEW_MS) {
    return {
      valid: false,
      code: 'FUTURE_TIMESTAMP',
      reason: 'Envelope timestamp is beyond allowed clock skew window',
      senderId: senderAgent.id,
      verifiedAt,
    };
  }
  if (expMs < nowMs) {
    return {
      valid: false,
      code: 'EXPIRED_MESSAGE',
      reason: `Message expired at ${envelope.expiresAt} (current time ${verifiedAt})`,
      senderId: senderAgent.id,
      verifiedAt,
    };
  }

  if (hasMessageIdBeenUsed && hasMessageIdBeenUsed(envelope.messageId)) {
    return {
      valid: false,
      code: 'DUPLICATE_MESSAGE_ID',
      reason: `Message ID "${envelope.messageId}" has already been accepted; overwrite rejected`,
      senderId: senderAgent.id,
      verifiedAt,
    };
  }

  if (hasNonceBeenUsed(envelope.nonce)) {
    return {
      valid: false,
      code: 'REPLAYED_NONCE',
      reason: `Nonce "${envelope.nonce}" has already been consumed; replay rejected`,
      senderId: senderAgent.id,
      verifiedAt,
    };
  }

  // Validate sender public key is Ed25519
  try {
    const pubKey = createPublicKey(senderAgent.publicKeyPem);
    if (pubKey.asymmetricKeyType !== 'ed25519') {
      return {
        valid: false,
        code: 'SIGNATURE_INVALID',
        reason: `Registered public key for ${senderAgent.name} is not Ed25519`,
        senderId: senderAgent.id,
        verifiedAt,
      };
    }
  } catch {
    return {
      valid: false,
      code: 'SIGNATURE_INVALID',
      reason: `Registered public key for ${senderAgent.name} failed to parse`,
      senderId: senderAgent.id,
      verifiedAt,
    };
  }

  const computedHash = sha256Hex(canonicalJson(envelope.payload));
  if (computedHash !== envelope.payloadHash) {
    return {
      valid: false,
      code: 'PAYLOAD_HASH_MISMATCH',
      reason: 'Payload hash mismatch indicates message body tampering',
      senderId: senderAgent.id,
      verifiedAt,
      payloadHash: computedHash,
    };
  }

  const { signature, ...unsigned } = envelope;
  const sigValid = verifyBytes(
    senderAgent.publicKeyPem,
    envelopeSigningInput(unsigned),
    signature
  );
  if (!sigValid) {
    return {
      valid: false,
      code: 'SIGNATURE_INVALID',
      reason: `Ed25519 signature verification failed against ${senderAgent.name}'s registered public key`,
      senderId: senderAgent.id,
      verifiedAt,
      payloadHash: computedHash,
    };
  }

  const derivedScope = requiredScope ?? REQUIRED_SCOPE_BY_MESSAGE_TYPE[envelope.messageType];
  if (derivedScope && !senderAgent.scopes.includes(derivedScope)) {
    return {
      valid: false,
      code: 'INVALID_SCOPE',
      reason: `Agent ${senderAgent.name} lacks required permission scope "${derivedScope}"`,
      senderId: senderAgent.id,
      verifiedAt,
      payloadHash: computedHash,
    };
  }

  return {
    valid: true,
    code: 'VALID',
    reason: `Signature, nonce, lifetime, recipient, payload digest, and scope verified for ${senderAgent.name}`,
    senderId: senderAgent.id,
    verifiedAt,
    payloadHash: computedHash,
  };
}

export function signProofReceipt(
  payload: ProofReceiptPayload,
  trustAnchorPrivateKeyPem: string,
  trustAnchorPublicKeyPem: string
): ProofOfCollaborationReceipt {
  const signingInput = `${RECEIPT_DOMAIN}${canonicalJson(payload)}`;
  const networkSignature = signBytes(trustAnchorPrivateKeyPem, signingInput);
  return {
    payload,
    networkSignature,
    embeddedTrustAnchorPublicKeyPem: trustAnchorPublicKeyPem,
  };
}

/**
 * Verifies a Proof of Collaboration receipt STRICTLY against the pinned server Trust Anchor public key.
 * Distinguishes INVALID, SIGNATURE_VERIFIED (no baseline), and FULLY_VERIFIED.
 * Never throws on malformed receipt input; never turns NOT_CHECKED into PASS.
 */
export function verifyProofReceipt(params: {
  receipt: unknown;
  pinnedTrustAnchorPublicKeyPem: string;
  pinnedTrustAnchorFingerprint: string;
  knownTaskInputHash?: string;
  knownContributionHashes?: Map<string, string>;
  knownEvidenceHashes?: Map<string, string>;
  knownFinalResultHash?: string;
  knownReputationEventIds?: Set<string>;
  knownReputationEventDigests?: Map<string, string>;
  suppliedTaskId?: string;
  suppliedContributions?: ContributionArtifact[];
  suppliedReputationEvents?: ReputationEvent[];
}): ReceiptVerificationReport {
  const {
    receipt: rawReceipt,
    pinnedTrustAnchorPublicKeyPem,
    pinnedTrustAnchorFingerprint,
    knownTaskInputHash,
    knownContributionHashes,
    knownEvidenceHashes,
    knownFinalResultHash,
    knownReputationEventIds,
    knownReputationEventDigests,
    suppliedTaskId,
    suppliedContributions,
    suppliedReputationEvents,
  } = params;
  const checks: ReceiptVerificationReport['checks'] = [];
  const timestamp = new Date().toISOString();

  // 0. Size & strict runtime schema check (never throws 500!)
  let serializedSize = 0;
  try {
    serializedSize = Buffer.byteLength(JSON.stringify(rawReceipt), 'utf8');
  } catch {
    return {
      overallValid: false,
      verificationLevel: 'INVALID',
      checks: [
        {
          id: 'schema',
          label: 'Receipt Structure & Protocol Version',
          passed: false,
          status: 'FAIL',
          detail: 'Receipt JSON cannot be serialized',
        },
      ],
      trustAnchorExplanation:
        'Malformed receipt rejected before cryptographic verification.',
      verifiedAgainstFingerprint: pinnedTrustAnchorFingerprint,
      timestamp,
    };
  }

  if (serializedSize > MAX_RECEIPT_BYTES) {
    return {
      overallValid: false,
      verificationLevel: 'INVALID',
      checks: [
        {
          id: 'schema',
          label: 'Receipt Structure & Protocol Version',
          passed: false,
          status: 'FAIL',
          detail: `Receipt size ${serializedSize} bytes exceeds limit ${MAX_RECEIPT_BYTES} bytes`,
        },
      ],
      trustAnchorExplanation: 'Oversized receipt rejected.',
      verifiedAgainstFingerprint: pinnedTrustAnchorFingerprint,
      timestamp,
    };
  }

  const parsed = proofReceiptSchema.safeParse(rawReceipt);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    return {
      overallValid: false,
      verificationLevel: 'INVALID',
      checks: [
        {
          id: 'schema',
          label: 'Receipt Structure & Protocol Version',
          passed: false,
          status: 'FAIL',
          detail: `Malformed receipt schema: ${issueSummary}`,
        },
      ],
      trustAnchorExplanation:
        'Malformed receipt rejected by strict runtime validation before cryptographic checks.',
      verifiedAgainstFingerprint: pinnedTrustAnchorFingerprint,
      timestamp,
    };
  }

  const receipt = parsed.data as ProofOfCollaborationReceipt;
  checks.push({
    id: 'schema',
    label: 'Receipt Structure & Protocol Version',
    passed: true,
    status: 'PASS',
    detail: `Valid protocol ${receipt.payload.protocolVersion} (${receipt.payload.receiptId})`,
  });

  // Check duplicate participant, contribution, and evidence identifiers
  const participantIds = new Set<string>();
  let dupParticipant = false;
  for (const p of receipt.payload.participatingAgents) {
    if (participantIds.has(p.agentId)) dupParticipant = true;
    participantIds.add(p.agentId);
  }
  const contribIds = new Set<string>();
  let dupContrib = false;
  for (const c of receipt.payload.contributions) {
    if (contribIds.has(c.id)) dupContrib = true;
    contribIds.add(c.id);
  }
  const evRefs = new Set<string>();
  let dupEv = false;
  for (const e of receipt.payload.evidenceHashes) {
    if (evRefs.has(e.documentRef)) dupEv = true;
    evRefs.add(e.documentRef);
  }
  const uniqueIdsOk = !dupParticipant && !dupContrib && !dupEv;
  checks.push({
    id: 'unique_references',
    label: 'Unique Reference Set Integrity',
    passed: uniqueIdsOk,
    status: uniqueIdsOk ? 'PASS' : 'FAIL',
    detail: uniqueIdsOk
      ? 'No duplicate participant, contribution, or evidence identifiers'
      : `Duplicate identifiers detected (participant=${dupParticipant}, contribution=${dupContrib}, evidence=${dupEv})`,
  });

  // 2. Trust anchor pinning check
  const embeddedMatchesPinned =
    !receipt.embeddedTrustAnchorPublicKeyPem ||
    receipt.embeddedTrustAnchorPublicKeyPem.trim() === pinnedTrustAnchorPublicKeyPem.trim();
  const fpMatches = receipt.payload.trustAnchorFingerprint === pinnedTrustAnchorFingerprint;
  const anchorOk = embeddedMatchesPinned && fpMatches;
  checks.push({
    id: 'trust_anchor_pin',
    label: 'Trust Anchor Pinning Check',
    passed: anchorOk,
    status: anchorOk ? 'PASS' : 'FAIL',
    detail: anchorOk
      ? `Matches pinned network trust anchor ${pinnedTrustAnchorFingerprint}`
      : 'Embedded public key or trustAnchorFingerprint does not match pinned trust anchor',
  });

  // 3. Verify Network Signature strictly against pinned key
  const signingInput = `${RECEIPT_DOMAIN}${canonicalJson(receipt.payload)}`;
  const sigValid = verifyBytes(
    pinnedTrustAnchorPublicKeyPem,
    signingInput,
    receipt.networkSignature
  );
  checks.push({
    id: 'network_signature',
    label: 'Network Ed25519 Signature',
    passed: sigValid,
    status: sigValid ? 'PASS' : 'FAIL',
    detail: sigValid
      ? `Cryptographic signature verified against pinned anchor ${pinnedTrustAnchorFingerprint}`
      : 'Signature verification failed — receipt payload or signature was altered after issuance',
  });

  // 4. Verify contribution signatures, exact set equality, and canonical content recomputation
  const agentKeyMap = new Map(
    receipt.payload.participatingAgents.map((a) => [a.agentId, a.publicKeyPem])
  );
  let contribStatus: 'PASS' | 'FAIL' = 'PASS';
  let contribDetail = `All ${receipt.payload.contributions.length} agent contribution signature(s) match their respective public keys`;
  for (const c of receipt.payload.contributions) {
    const pubKey = agentKeyMap.get(c.agentId);
    if (!pubKey || !verifyBytes(pubKey, c.contentHash, c.signature)) {
      contribStatus = 'FAIL';
      contribDetail = `Contribution ${c.id} (${c.stage}) failed Ed25519 authorship check`;
      break;
    }
    if (knownContributionHashes) {
      const expected = knownContributionHashes.get(c.id);
      if (!expected) {
        contribStatus = 'FAIL';
        contribDetail = `Contribution ${c.id} does not exist in authoritative baseline`;
        break;
      }
      if (expected !== c.contentHash) {
        contribStatus = 'FAIL';
        contribDetail = `Contribution ${c.id} hash diverges from stored ledger`;
        break;
      }
    }
  }
  if (contribStatus === 'PASS' && suppliedContributions) {
    const receiptContribById = new Map(receipt.payload.contributions.map((c) => [c.id, c]));
    const seenSuppliedContribIds = new Set<string>();
    if (suppliedContributions.length !== receipt.payload.contributions.length) {
      contribStatus = 'FAIL';
      contribDetail = `Contribution set size mismatch (receipt=${receipt.payload.contributions.length}, bundle=${suppliedContributions.length})`;
    } else {
      for (const art of suppliedContributions) {
        if (!art || typeof art !== 'object' || typeof art.id !== 'string') {
          contribStatus = 'FAIL';
          contribDetail = 'Malformed contribution artifact in bundle';
          break;
        }
        if (seenSuppliedContribIds.has(art.id)) {
          contribStatus = 'FAIL';
          contribDetail = `Duplicate contribution "${art.id}" in exported bundle`;
          break;
        }
        seenSuppliedContribIds.add(art.id);
        const expected = receiptContribById.get(art.id);
        if (!expected) {
          contribStatus = 'FAIL';
          contribDetail = `Bundle contains extra contribution "${art.id}" not signed in receipt`;
          break;
        }
        if (art.taskId !== receipt.payload.taskId) {
          contribStatus = 'FAIL';
          contribDetail = `Contribution "${art.id}" taskId "${art.taskId}" does not match receipt taskId "${receipt.payload.taskId}"`;
          break;
        }
        if (art.agentId !== expected.agentId) {
          contribStatus = 'FAIL';
          contribDetail = `Contribution "${art.id}" agentId mismatch`;
          break;
        }
        const expectedPubKey = agentKeyMap.get(expected.agentId);
        if (!expectedPubKey || art.signedByPublicKey !== expectedPubKey) {
          contribStatus = 'FAIL';
          contribDetail = `Contribution "${art.id}" signedByPublicKey does not match signed participant public key`;
          break;
        }
        if (art.signature !== expected.signature) {
          contribStatus = 'FAIL';
          contribDetail = `Contribution "${art.id}" signature does not match signed receipt entry`;
          break;
        }
        if (!verifyBytes(expectedPubKey, expected.contentHash, art.signature)) {
          contribStatus = 'FAIL';
          contribDetail = `Contribution "${art.id}" exported Ed25519 signature verification failed`;
          break;
        }
        const recomputed = computeContributionArtifactDigest(art);
        if (recomputed !== art.contentHash || recomputed !== expected.contentHash) {
          contribStatus = 'FAIL';
          contribDetail = `Contribution "${art.id}" recomputed content digest does not match signed receipt hash (content tampered!)`;
          break;
        }
      }
      if (contribStatus === 'PASS' && seenSuppliedContribIds.size !== receiptContribById.size) {
        contribStatus = 'FAIL';
        contribDetail = 'Missing contribution artifact(s) in exported bundle';
      }
    }
  }
  checks.push({
    id: 'contribution_integrity',
    label: 'Contribution Signature & Content Integrity',
    passed: contribStatus === 'PASS',
    status: contribStatus,
    detail: contribDetail,
  });

  // 5. Task input binding (when suppliedTaskId is provided, it MUST be a non-empty string matching receipt.payload.taskId)
  const taskIdProvidedAndMissing =
    suppliedTaskId !== undefined &&
    (typeof suppliedTaskId !== 'string' || !suppliedTaskId.trim());
  const taskIdMatches =
    suppliedTaskId === undefined ||
    (typeof suppliedTaskId === 'string' && suppliedTaskId === receipt.payload.taskId);
  const taskBindingStatus: 'PASS' | 'FAIL' | 'NOT_CHECKED' = taskIdProvidedAndMissing || !taskIdMatches
    ? 'FAIL'
    : !knownTaskInputHash
      ? 'NOT_CHECKED'
      : receipt.payload.taskInputHash === knownTaskInputHash
        ? 'PASS'
        : 'FAIL';
  checks.push({
    id: 'task_binding',
    label: 'Task Input Hash & ID Binding',
    passed: taskBindingStatus !== 'FAIL',
    status: taskBindingStatus,
    detail: taskIdProvidedAndMissing
      ? 'Exported bundle is missing mandatory taskInput.taskId'
      : !taskIdMatches
        ? `Exported taskId "${String(suppliedTaskId)}" does NOT match signed receipt taskId "${receipt.payload.taskId}"`
        : taskBindingStatus === 'PASS'
          ? 'Receipt taskId and taskInputHash match original recorded procurement task'
          : taskBindingStatus === 'FAIL'
            ? 'Receipt taskInputHash does NOT match the original recorded procurement input'
            : 'No server/bundle baseline supplied — task input binding NOT_CHECKED',
  });

  // 6. Full evidence reference set equality & digest recomputation
  let evStatus: 'PASS' | 'FAIL' | 'NOT_CHECKED' = 'NOT_CHECKED';
  let evDetail = 'No baseline evidence map supplied — evidence digests NOT_CHECKED';
  if (knownEvidenceHashes) {
    evStatus = 'PASS';
    evDetail = `All ${receipt.payload.evidenceHashes.length} document reference(s) and SHA-256 digests match baseline`;
    for (const ev of receipt.payload.evidenceHashes) {
      if (!knownEvidenceHashes.has(ev.documentRef)) {
        evStatus = 'FAIL';
        evDetail = `Unknown evidence reference "${ev.documentRef}" not in authoritative baseline`;
        break;
      }
      if (knownEvidenceHashes.get(ev.documentRef) !== ev.sha256) {
        evStatus = 'FAIL';
        evDetail = `Evidence digest mismatch for ${ev.documentRef}`;
        break;
      }
    }
    if (evStatus === 'PASS') {
      for (const expectedRef of knownEvidenceHashes.keys()) {
        if (!evRefs.has(expectedRef)) {
          evStatus = 'FAIL';
          evDetail = `Missing mandatory evidence reference "${expectedRef}" from baseline`;
          break;
        }
      }
    }
  }
  checks.push({
    id: 'evidence_hashes',
    label: 'Source Evidence Digest & Set Check',
    passed: evStatus !== 'FAIL',
    status: evStatus,
    detail: evDetail,
  });

  // 7. Final-result digest recomputation
  const finalStatus: 'PASS' | 'FAIL' | 'NOT_CHECKED' = !knownFinalResultHash
    ? 'NOT_CHECKED'
    : receipt.payload.finalResultHash === knownFinalResultHash
      ? 'PASS'
      : 'FAIL';
  checks.push({
    id: 'final_result_hash',
    label: 'Final Result Digest Check',
    passed: finalStatus !== 'FAIL',
    status: finalStatus,
    detail:
      finalStatus === 'PASS'
        ? 'Recomputed finalResultHash matches committed result'
        : finalStatus === 'FAIL'
          ? 'Recomputed finalResultHash does NOT match receipt'
          : 'No baseline final result supplied — finalResultHash NOT_CHECKED',
  });

  // 8. Reputation event references & full content-digest binding
  let repStatus: 'PASS' | 'FAIL' | 'NOT_CHECKED' = 'NOT_CHECKED';
  let repDetail = 'No baseline reputation ledger supplied — reputationEventRefs NOT_CHECKED';
  const signedRepDigests = receipt.payload.reputationEventDigests;
  if (suppliedReputationEvents) {
    if (suppliedReputationEvents.length !== receipt.payload.reputationEventRefs.length) {
      repStatus = 'FAIL';
      repDetail = `Reputation event count mismatch (receipt=${receipt.payload.reputationEventRefs.length}, bundle=${suppliedReputationEvents.length})`;
    } else if (!signedRepDigests && receipt.payload.reputationEventRefs.length > 0) {
      // Legacy v1 receipt without signed reputationEventDigests cannot be FULLY_VERIFIED
      repStatus = 'NOT_CHECKED';
      repDetail = 'Legacy receipt lacks signed reputationEventDigests; cannot authenticate full reputation event contents';
    } else {
      const expectedDigestMap = new Map((signedRepDigests ?? []).map((d) => [d.id, d.sha256]));
      const refSet = new Set(receipt.payload.reputationEventRefs);
      const seenRepIds = new Set<string>();
      repStatus = 'PASS';
      repDetail = `All ${suppliedReputationEvents.length} unique reputation event(s) match signed digests, taskId, and participants`;
      for (const evt of suppliedReputationEvents) {
        if (!evt || typeof evt !== 'object' || typeof evt.id !== 'string') {
          repStatus = 'FAIL';
          repDetail = 'Malformed reputation event in exported bundle';
          break;
        }
        if (seenRepIds.has(evt.id)) {
          repStatus = 'FAIL';
          repDetail = `Duplicate reputation event "${evt.id}" in exported bundle`;
          break;
        }
        seenRepIds.add(evt.id);
        if (!refSet.has(evt.id)) {
          repStatus = 'FAIL';
          repDetail = `Exported reputation event "${evt.id}" is not referenced in signed receipt`;
          break;
        }
        if (evt.taskId !== receipt.payload.taskId) {
          repStatus = 'FAIL';
          repDetail = `Reputation event "${evt.id}" taskId "${evt.taskId}" does not match receipt taskId "${receipt.payload.taskId}"`;
          break;
        }
        if (!participantIds.has(evt.agentId)) {
          repStatus = 'FAIL';
          repDetail = `Reputation event "${evt.id}" references nonparticipant agent "${evt.agentId}"`;
          break;
        }
        const expectedDigest = expectedDigestMap.get(evt.id);
        const actualDigest = computeReputationEventDigest(evt);
        if (!expectedDigest || actualDigest !== expectedDigest) {
          repStatus = 'FAIL';
          repDetail = `Reputation event "${evt.id}" canonical digest mismatch (event fields such as delta/score were tampered!)`;
          break;
        }
      }
      if (repStatus === 'PASS' && seenRepIds.size !== refSet.size) {
        repStatus = 'FAIL';
        repDetail = `Reputation event set mismatch (expected ${refSet.size} unique events, received ${seenRepIds.size})`;
      }
    }
  } else if (knownReputationEventIds) {
    const missing = receipt.payload.reputationEventRefs.filter(
      (id) => !knownReputationEventIds.has(id)
    );
    if (missing.length > 0) {
      repStatus = 'FAIL';
      repDetail = `Unknown/uncommitted reputationEventRefs: ${missing.join(', ')}`;
    } else if (signedRepDigests && knownReputationEventDigests) {
      const mismatch = signedRepDigests.find(
        (d) => knownReputationEventDigests.get(d.id) !== d.sha256
      );
      if (mismatch) {
        repStatus = 'FAIL';
        repDetail = `Reputation event "${mismatch.id}" digest mismatch against committed ledger`;
      } else {
        repStatus = 'PASS';
        repDetail = `All ${receipt.payload.reputationEventRefs.length} reputation event reference(s) and digests match committed ledger`;
      }
    } else if (receipt.payload.reputationEventRefs.length > 0 && !signedRepDigests) {
      repStatus = 'NOT_CHECKED';
      repDetail = 'Legacy receipt lacks signed reputationEventDigests; reference existence checked only';
    } else {
      repStatus = 'PASS';
      repDetail = 'Zero reputation events referenced (verified)';
    }
  }
  checks.push({
    id: 'reputation_event_refs',
    label: 'Reputation Event Digest & Binding Check',
    passed: repStatus !== 'FAIL',
    status: repStatus,
    detail: repDetail,
  });

  const anyFailed = checks.some((c) => c.status === 'FAIL');
  const anyUnchecked = checks.some((c) => c.status === 'NOT_CHECKED');
  const verificationLevel: ReceiptVerificationLevel = anyFailed
    ? 'INVALID'
    : anyUnchecked
      ? 'SIGNATURE_VERIFIED'
      : 'FULLY_VERIFIED';

  return {
    overallValid: !anyFailed,
    verificationLevel,
    checks,
    trustAnchorExplanation:
      'Signatures prove cryptographic authorship and byte-level integrity relative to NEXORA’s pinned local network Ed25519 trust anchor. They do NOT independently guarantee real-world factual truth of external documents or real-world human identity of agent owners.',
    verifiedAgainstFingerprint: pinnedTrustAnchorFingerprint,
    timestamp,
  };
}
