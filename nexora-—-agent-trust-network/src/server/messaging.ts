import type {
  EnvelopeVerificationResult,
  PermissionScope,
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
 * Enforces:
 * - Sender & recipient lookup and status validation (active only)
 * - Server-derived scope mapping per message type
 * - Task existence check
 * - Max lifetime, expiration, and clock-skew enforcement
 * - Ed25519 signature & payload digest verification
 * - Atomic nonce consumption + append-only accepted message insert
 * - Separate message_rejections persistence (never overwrites accepted messages!)
 */
export function acceptSignedMessage(params: {
  envelope: SignedEnvelope;
  validTaskIds?: Set<string>;
  requiredScopeOverride?: PermissionScope;
  nowMs?: number;
}): IngressResult {
  const { envelope, validTaskIds, requiredScopeOverride, nowMs } = params;

  const senderAgent =
    envelope && typeof envelope.senderAgentId === 'string'
      ? nexoraDb.getAgentById(envelope.senderAgentId)
      : null;
  const recipientAgent =
    envelope && typeof envelope.recipientAgentId === 'string'
      ? nexoraDb.getAgentById(envelope.recipientAgentId)
      : null;

  const requiredScope =
    requiredScopeOverride ??
    (envelope ? REQUIRED_SCOPE_BY_MESSAGE_TYPE[envelope.messageType] : undefined);

  const verification = verifySignedEnvelope({
    envelope,
    senderAgent,
    recipientAgent,
    requireKnownRecipient: true,
    requiredScope,
    hasNonceBeenUsed: (n) => nexoraDb.hasNonceBeenUsed(n),
    hasMessageIdBeenUsed: (id) => nexoraDb.hasMessageIdBeenUsed(id),
    validTaskIds,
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
      verifiedAt: new Date(nowMs ?? Date.now()).toISOString(),
    };
    nexoraDb.recordMessage(envelope, false, code, msg);
    return { accepted: false, verification: failVerification };
  }
}
