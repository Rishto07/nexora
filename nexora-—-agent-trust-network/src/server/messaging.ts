import type {
  EnvelopeVerificationResult,
  SignedEnvelope,
} from '../shared/types';
import { REQUIRED_SCOPE_BY_MESSAGE_TYPE, verifySignedEnvelope } from './crypto';
import { nexoraDb } from './db';

export interface IngressResult {
  accepted: boolean;
  verification: EnvelopeVerificationResult;
}

/**
 * Shared authoritative Hermes message ingress (Project HERMES).
 * Used identically by legitimate multi-agent collaboration and adversarial Impostor probes.
 *
 * Security invariants:
 * - Handles null / non-object envelopes safely without throwing
 * - Derives required scopes strictly from server-owned REQUIRED_SCOPE_BY_MESSAGE_TYPE
 *   (caller-supplied scope overrides are prohibited)
 * - Always validates task existence against SQLite when validTaskIds is omitted
 * - Rejects CANCELLED / FAILED tasks for protected task-action messages
 * - Enforces sender & recipient existence and active status
 * - Atomically consumes nonce and appends accepted messages (rejections stored separately)
 */
export function acceptSignedMessage(params: {
  envelope: SignedEnvelope;
  validTaskIds?: Set<string>;
  nowMs?: number;
}): IngressResult {
  const { envelope, validTaskIds, nowMs } = params;
  const verifiedAt = new Date(nowMs ?? Date.now()).toISOString();

  // Guard null / non-object envelope safely BEFORE touching properties
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    const verification: EnvelopeVerificationResult = {
      valid: false,
      code: 'MALFORMED_PAYLOAD',
      reason: 'Envelope must be a non-null JSON object',
      senderId: 'unknown',
      verifiedAt,
    };
    nexoraDb.recordMessage(
      {
        protocolVersion: 'nexora.hermes.v1',
        messageId: 'unknown',
        senderAgentId: 'unknown',
        recipientAgentId: 'unknown',
        messageType: 'ATTACK_PROBE',
        taskId: 'unknown',
        timestamp: verifiedAt,
        expiresAt: verifiedAt,
        nonce: '',
        payload: null,
        payloadHash: '',
        signature: '',
      },
      false,
      verification.code,
      verification.reason
    );
    return { accepted: false, verification };
  }

  // Authoritative SQLite task lookup (validTaskIds cannot bypass DB existence checks
  // except for explicitly flagged synthetic attack-lab probe IDs prefixed with atk_).
  let effectiveValidTaskIds: Set<string>;
  if (typeof envelope.taskId !== 'string' || !envelope.taskId.trim()) {
    const verification: EnvelopeVerificationResult = {
      valid: false,
      code: 'INVALID_TASK_REF',
      reason: 'Missing or empty taskId in envelope',
      senderId: typeof envelope.senderAgentId === 'string' ? envelope.senderAgentId : 'unknown',
      verifiedAt,
    };
    nexoraDb.recordMessage(envelope, false, verification.code, verification.reason);
    return { accepted: false, verification };
  }

  const dbTask = nexoraDb.getTaskById(envelope.taskId);
  if (dbTask) {
    if (dbTask.state === 'CANCELLED' || dbTask.state === 'FAILED') {
      const verification: EnvelopeVerificationResult = {
        valid: false,
        code: 'INVALID_TASK_REF',
        reason: `Task "${envelope.taskId}" is in terminal state "${dbTask.state}" and cannot accept messages`,
        senderId: typeof envelope.senderAgentId === 'string' ? envelope.senderAgentId : 'unknown',
        verifiedAt,
      };
      nexoraDb.recordMessage(envelope, false, verification.code, verification.reason);
      return { accepted: false, verification };
    }
    effectiveValidTaskIds = new Set([dbTask.id]);
  } else if (
    validTaskIds?.has(envelope.taskId) &&
    envelope.messageType === 'ATTACK_PROBE' &&
    /^(atk_|p04_|rev_)/.test(envelope.taskId)
  ) {
    // Strictly constrained to isolated synthetic ATTACK_PROBE harness IDs
    effectiveValidTaskIds = new Set([envelope.taskId]);
  } else {
    const verification: EnvelopeVerificationResult = {
      valid: false,
      code: 'INVALID_TASK_REF',
      reason: `Task "${envelope.taskId}" does not exist in authoritative ledger`,
      senderId: typeof envelope.senderAgentId === 'string' ? envelope.senderAgentId : 'unknown',
      verifiedAt,
    };
    nexoraDb.recordMessage(envelope, false, verification.code, verification.reason);
    return { accepted: false, verification };
  }

  const senderAgent =
    typeof envelope.senderAgentId === 'string'
      ? nexoraDb.getAgentById(envelope.senderAgentId)
      : null;
  const recipientAgent =
    typeof envelope.recipientAgentId === 'string'
      ? nexoraDb.getAgentById(envelope.recipientAgentId)
      : null;

  // Strictly server-derived permission scope (no caller override!)
  const requiredScope = REQUIRED_SCOPE_BY_MESSAGE_TYPE[envelope.messageType];

  const verification = verifySignedEnvelope({
    envelope,
    senderAgent,
    recipientAgent,
    requireKnownRecipient: true,
    requiredScope,
    hasNonceBeenUsed: (n) => nexoraDb.hasNonceBeenUsed(n),
    hasMessageIdBeenUsed: (id) => nexoraDb.hasMessageIdBeenUsed(id),
    validTaskIds: effectiveValidTaskIds,
    nowMs,
  });

  if (!verification.valid) {
    nexoraDb.recordMessage(envelope, false, verification.code, verification.reason);
    return { accepted: false, verification };
  }

  // Atomically consume nonce and append accepted message (never overwrites!)
  try {
    nexoraDb.runInTransaction(() => {
      const consumed = nexoraDb.consumeNonceAtomic(
        envelope.nonce,
        envelope.messageId,
        envelope.senderAgentId
      );
      if (!consumed) {
        throw new Error(`REPLAYED_NONCE: Nonce "${envelope.nonce}" already consumed`);
      }
      nexoraDb.recordMessage(envelope, true, 'VALID');
    });
    return { accepted: true, verification };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = msg.includes('REPLAYED_NONCE')
      ? 'REPLAYED_NONCE'
      : msg.includes('UNIQUE')
        ? 'DUPLICATE_MESSAGE_ID'
        : 'MALFORMED_PAYLOAD';
    const failVerification: EnvelopeVerificationResult = {
      valid: false,
      code,
      reason: msg,
      senderId: envelope.senderAgentId,
      verifiedAt,
    };
    nexoraDb.recordMessage(envelope, false, code, msg);
    return { accepted: false, verification: failVerification };
  }
}
