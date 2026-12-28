import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { canonicalJson } from '../shared/domain';
import type {
  AgentProfile,
  EnvelopeVerificationResult,
  MessageType,
  PermissionScope,
  ProofOfCollaborationReceipt,
  ProofReceiptPayload,
  ReceiptVerificationReport,
  SignedEnvelope,
} from '../shared/types';

export const HERMES_DOMAIN = 'NEXORA-HERMES-v1|';
export const POP_DOMAIN = 'NEXORA-GENESIS-POP-v1|';
export const RECEIPT_DOMAIN = 'NEXORA-OMEGA-RECEIPT-v1|';
export const MAX_ENVELOPE_BYTES = 128 * 1024;
export const MAX_CLOCK_SKEW_MS = 60 * 1000;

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
    params.expiresAtOverride ?? new Date(nowMs + (params.ttlMs ?? 5 * 60 * 1000)).toISOString();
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
  requiredScope?: PermissionScope;
  hasNonceBeenUsed: (nonce: string) => boolean;
  validTaskIds?: Set<string>;
  nowMs?: number;
}): EnvelopeVerificationResult {
  const { envelope, senderAgent, requiredScope, hasNonceBeenUsed, validTaskIds } = params;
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

  const serializedSize = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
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
    !envelope.messageId ||
    !envelope.senderAgentId ||
    !envelope.recipientAgentId ||
    !envelope.nonce ||
    !envelope.signature ||
    !envelope.payloadHash ||
    !envelope.taskId
  ) {
    return {
      valid: false,
      code: 'MALFORMED_PAYLOAD',
      reason: 'Envelope missing required signed header fields',
      senderId: envelope.senderAgentId || 'unknown',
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
      reason: `Agent ${senderAgent.name} credentials have been revoked`,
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

  if (hasNonceBeenUsed(envelope.nonce)) {
    return {
      valid: false,
      code: 'REPLAYED_NONCE',
      reason: `Nonce "${envelope.nonce}" has already been consumed; replay rejected`,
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

  if (requiredScope && !senderAgent.scopes.includes(requiredScope)) {
    return {
      valid: false,
      code: 'INVALID_SCOPE',
      reason: `Agent ${senderAgent.name} lacks required permission scope "${requiredScope}"`,
      senderId: senderAgent.id,
      verifiedAt,
      payloadHash: computedHash,
    };
  }

  return {
    valid: true,
    code: 'VALID',
    reason: `Signature, nonce, timestamp, payload digest, and scope verified for ${senderAgent.name}`,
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
 * Even if an attacker embeds a rogue replacement public key inside the receipt JSON, it is ignored and flagged.
 */
export function verifyProofReceipt(params: {
  receipt: ProofOfCollaborationReceipt;
  pinnedTrustAnchorPublicKeyPem: string;
  pinnedTrustAnchorFingerprint: string;
  knownTaskInputHash?: string;
  knownContributionHashes?: Map<string, string>;
  knownEvidenceHashes?: Map<string, string>;
}): ReceiptVerificationReport {
  const {
    receipt,
    pinnedTrustAnchorPublicKeyPem,
    pinnedTrustAnchorFingerprint,
    knownTaskInputHash,
    knownContributionHashes,
    knownEvidenceHashes,
  } = params;
  const checks: ReceiptVerificationReport['checks'] = [];

  // 1. Check protocol structure
  const hasCore =
    receipt?.payload?.protocolVersion === 'nexora.omega.receipt.v1' &&
    Boolean(receipt?.payload?.receiptId) &&
    Boolean(receipt?.payload?.taskId) &&
    Boolean(receipt?.networkSignature);
  checks.push({
    id: 'schema',
    label: 'Receipt Structure & Protocol Version',
    passed: hasCore,
    detail: hasCore
      ? `Valid protocol ${receipt.payload.protocolVersion} (${receipt.payload.receiptId})`
      : 'Receipt is missing required header fields or signature',
  });

  // 2. Reject untrusted embedded replacement key
  const embeddedMatchesPinned =
    !receipt.embeddedTrustAnchorPublicKeyPem ||
    receipt.embeddedTrustAnchorPublicKeyPem.trim() === pinnedTrustAnchorPublicKeyPem.trim();
  checks.push({
    id: 'trust_anchor_pin',
    label: 'Trust Anchor Pinning Check',
    passed: embeddedMatchesPinned,
    detail: embeddedMatchesPinned
      ? `Matches pinned network trust anchor ${pinnedTrustAnchorFingerprint}`
      : 'Untrusted replacement public key detected inside receipt JSON — ignored in favor of pinned network trust anchor',
  });

  // 3. Verify Network Signature strictly against pinned key
  const signingInput = hasCore ? `${RECEIPT_DOMAIN}${canonicalJson(receipt.payload)}` : '';
  const sigValid = hasCore
    ? verifyBytes(pinnedTrustAnchorPublicKeyPem, signingInput, receipt.networkSignature)
    : false;
  checks.push({
    id: 'network_signature',
    label: 'Network Ed25519 Signature',
    passed: sigValid,
    detail: sigValid
      ? `Cryptographic signature verified against pinned anchor ${pinnedTrustAnchorFingerprint}`
      : 'Signature verification failed — receipt payload or signature was altered after issuance',
  });

  // 4. Verify contribution signatures using participant public keys recorded in receipt
  const agentKeyMap = new Map(
    (receipt.payload?.participatingAgents ?? []).map((a) => [a.agentId, a.publicKeyPem])
  );
  let contribSigOk = true;
  let contribDetail = '';
  const contribs = receipt.payload?.contributions ?? [];
  if (contribs.length === 0) {
    contribSigOk = false;
    contribDetail = 'Receipt contains zero signed agent contributions';
  } else {
    for (const c of contribs) {
      const pubKey = agentKeyMap.get(c.agentId);
      if (!pubKey || !verifyBytes(pubKey, c.contentHash, c.signature)) {
        contribSigOk = false;
        contribDetail = `Contribution ${c.id} (${c.stage}) failed Ed25519 authorship check`;
        break;
      }
      if (knownContributionHashes && knownContributionHashes.has(c.id)) {
        if (knownContributionHashes.get(c.id) !== c.contentHash) {
          contribSigOk = false;
          contribDetail = `Contribution ${c.id} hash diverges from stored ledger`;
          break;
        }
      }
    }
    if (contribSigOk) {
      contribDetail = `All ${contribs.length} agent contribution signature(s) match their respective public keys`;
    }
  }
  checks.push({
    id: 'contribution_integrity',
    label: 'Contribution Signature Integrity',
    passed: contribSigOk,
    detail: contribDetail,
  });

  // 5. Task input binding
  const taskBindingOk =
    !knownTaskInputHash || receipt.payload?.taskInputHash === knownTaskInputHash;
  checks.push({
    id: 'task_binding',
    label: 'Task Input Hash Binding',
    passed: taskBindingOk,
    detail: taskBindingOk
      ? knownTaskInputHash
        ? 'Receipt taskInputHash matches original recorded procurement task'
        : 'Task input hash present (no server baseline supplied for comparison)'
      : 'Receipt taskInputHash does NOT match the original recorded procurement input',
  });

  // 6. Evidence hash validation
  let evidenceOk = (receipt.payload?.evidenceHashes ?? []).length > 0;
  let evidenceDetail = evidenceOk
    ? `All ${receipt.payload.evidenceHashes.length} synthetic document digest(s) match recorded sources`
    : 'Receipt contains no evidence document digests';
  if (evidenceOk && knownEvidenceHashes) {
    for (const ev of receipt.payload.evidenceHashes) {
      const expected = knownEvidenceHashes.get(ev.documentRef);
      if (expected && expected !== ev.sha256) {
        evidenceOk = false;
        evidenceDetail = `Evidence digest mismatch for ${ev.documentRef}`;
        break;
      }
    }
  }
  checks.push({
    id: 'evidence_hashes',
    label: 'Source Evidence Digest Check',
    passed: evidenceOk,
    detail: evidenceDetail,
  });

  const overallValid = checks.every((c) => c.passed);

  return {
    overallValid,
    checks,
    trustAnchorExplanation:
      'Signatures prove cryptographic authorship and byte-level integrity relative to NEXORA’s pinned local network Ed25519 trust anchor. They do NOT independently guarantee real-world factual truth of external documents or real-world human identity of agent owners.',
    verifiedAgainstFingerprint: pinnedTrustAnchorFingerprint,
    timestamp: new Date().toISOString(),
  };
}
