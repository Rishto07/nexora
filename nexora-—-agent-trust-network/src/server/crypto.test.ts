import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSignedEnvelope,
  generateEd25519Identity,
  sha256Hex,
  signBytes,
  signProofReceipt,
  verifyProofOfPossession,
  verifyProofReceipt,
  verifySignedEnvelope,
} from './crypto';
import type { AgentProfile, ProofReceiptPayload } from '../shared/types';

function makeAgent(name: string, idPair: ReturnType<typeof generateEd25519Identity>): AgentProfile {
  return {
    id: idPair.agentId,
    name,
    roleTitle: 'Test Agent',
    description: '',
    ownerId: 'owner_test',
    ownerName: 'Test Owner',
    ownerOrg: 'Test Org',
    publicKeyPem: idPair.publicKeyPem,
    keyFingerprint: idPair.keyFingerprint,
    capabilities: ['document_extraction'],
    scopes: ['evidence.extract', 'contribution.submit'],
    modelProvider: 'google',
    modelName: 'gemini-helium',
    availability: 'available',
    categories: ['procurement'],
    reputation: 50,
    verifiedTaskCount: 0,
    rejectedTaskCount: 0,
    securityIncidentCount: 0,
    status: 'active',
    isAdversarial: false,
    createdAt: new Date().toISOString(),
    proofOfPossession: idPair.proofOfPossession,
  };
}

test('Ed25519 identity proof of possession verifies', () => {
  const id = generateEd25519Identity();
  assert.equal(
    verifyProofOfPossession(id.publicKeyPem, id.agentId, id.keyFingerprint, id.proofOfPossession),
    true
  );
  assert.equal(
    verifyProofOfPossession(id.publicKeyPem, 'nx_agent_fake', id.keyFingerprint, id.proofOfPossession),
    false
  );
});

test('Hermes envelope accepts valid signed message and blocks impostor, replay, expiry, and revocation', () => {
  const atlasKey = generateEd25519Identity();
  const mimicKey = generateEd25519Identity();
  const atlas = makeAgent('ATLAS', atlasKey);
  const usedNonces = new Set<string>();
  const validTaskIds = new Set(['task_1']);

  const legit = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: atlasKey.privateKeyPem,
    recipientAgentId: 'nx_recipient',
    messageType: 'EVIDENCE_SUBMISSION',
    taskId: 'task_1',
    payload: { ok: true },
  });

  const okRes = verifySignedEnvelope({
    envelope: legit,
    senderAgent: atlas,
    requiredScope: 'evidence.extract',
    hasNonceBeenUsed: (n) => usedNonces.has(n),
    validTaskIds,
  });
  assert.equal(okRes.valid, true);
  usedNonces.add(legit.nonce);

  // Replay
  const replayRes = verifySignedEnvelope({
    envelope: legit,
    senderAgent: atlas,
    hasNonceBeenUsed: (n) => usedNonces.has(n),
    validTaskIds,
  });
  assert.equal(replayRes.valid, false);
  assert.equal(replayRes.code, 'REPLAYED_NONCE');

  // Impostor signs as ATLAS using MIMIC's private key
  const forged = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: mimicKey.privateKeyPem,
    recipientAgentId: 'nx_recipient',
    messageType: 'EVIDENCE_SUBMISSION',
    taskId: 'task_1',
    payload: { ok: false },
  });
  const forgeRes = verifySignedEnvelope({
    envelope: forged,
    senderAgent: atlas,
    hasNonceBeenUsed: (n) => usedNonces.has(n),
    validTaskIds,
  });
  assert.equal(forgeRes.valid, false);
  assert.equal(forgeRes.code, 'SIGNATURE_INVALID');

  // Expired (created 60s ago, expired 10s ago -> valid lifetime window, expired relative to now)
  const expired = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: atlasKey.privateKeyPem,
    recipientAgentId: 'nx_recipient',
    messageType: 'EVIDENCE_SUBMISSION',
    taskId: 'task_1',
    payload: { stale: true },
    timestampOverride: new Date(Date.now() - 60_000).toISOString(),
    expiresAtOverride: new Date(Date.now() - 10_000).toISOString(),
  });
  const expRes = verifySignedEnvelope({
    envelope: expired,
    senderAgent: atlas,
    hasNonceBeenUsed: () => false,
    validTaskIds,
  });
  assert.equal(expRes.valid, false);
  assert.equal(expRes.code, 'EXPIRED_MESSAGE');

  // Revoked
  const revRes = verifySignedEnvelope({
    envelope: createSignedEnvelope({
      senderAgentId: atlas.id,
      senderPrivateKeyPem: atlasKey.privateKeyPem,
      recipientAgentId: 'nx_recipient',
      messageType: 'EVIDENCE_SUBMISSION',
      taskId: 'task_1',
      payload: { revoked: true },
    }),
    senderAgent: { ...atlas, status: 'revoked' },
    hasNonceBeenUsed: () => false,
    validTaskIds,
  });
  assert.equal(revRes.valid, false);
  assert.equal(revRes.code, 'AGENT_REVOKED');
});

test('Proof of Collaboration receipt rejects tampered payload and fake embedded trust anchor key', () => {
  const anchor = generateEd25519Identity();
  const fakeAnchor = generateEd25519Identity();
  const agent = generateEd25519Identity();
  const contentHash = sha256Hex('contribution-data');
  const contribSig = signBytes(agent.privateKeyPem, contentHash);

  const payload: ProofReceiptPayload = {
    protocolVersion: 'nexora.omega.receipt.v1',
    receiptId: 'rcpt_test_1',
    taskId: 'task_test_1',
    taskTitle: 'Procurement Demo',
    taskInputHash: sha256Hex('input'),
    participatingAgents: [
      {
        agentId: agent.agentId,
        name: 'ATLAS',
        ownerId: 'owner_1',
        role: 'extraction',
        keyFingerprint: agent.keyFingerprint,
        publicKeyPem: agent.publicKeyPem,
      },
    ],
    contributions: [
      {
        id: 'c_1',
        stage: 'extraction',
        agentId: agent.agentId,
        contentHash,
        signature: contribSig,
      },
    ],
    evidenceHashes: [{ documentRef: 'DOC-1', sha256: sha256Hex('doc1') }],
    verificationOutcome: {
      accepted: true,
      verifierAgentId: agent.agentId,
      checksPassed: 4,
      checksTotal: 4,
      summary: 'All checks passed',
    },
    finalResultHash: sha256Hex('result'),
    recommendedSupplierId: 'sup_valid',
    recommendedGrandTotalPaise: 116250000,
    reputationEventRefs: ['rep_1'],
    issuedAt: new Date().toISOString(),
    trustAnchorFingerprint: anchor.keyFingerprint,
  };

  const receipt = signProofReceipt(payload, anchor.privateKeyPem, anchor.publicKeyPem);
  const validReport = verifyProofReceipt({
    receipt,
    pinnedTrustAnchorPublicKeyPem: anchor.publicKeyPem,
    pinnedTrustAnchorFingerprint: anchor.keyFingerprint,
  });
  assert.equal(validReport.overallValid, true);

  // Tamper amount
  const tampered = structuredClone(receipt);
  tampered.payload.recommendedGrandTotalPaise = 999999;
  const tamperedReport = verifyProofReceipt({
    receipt: tampered,
    pinnedTrustAnchorPublicKeyPem: anchor.publicKeyPem,
    pinnedTrustAnchorFingerprint: anchor.keyFingerprint,
  });
  assert.equal(tamperedReport.overallValid, false);

  // Re-sign with fake trust anchor key and embed it in receipt
  const forgedReceipt = signProofReceipt(
    tampered.payload,
    fakeAnchor.privateKeyPem,
    fakeAnchor.publicKeyPem
  );
  const forgedReport = verifyProofReceipt({
    receipt: forgedReceipt,
    pinnedTrustAnchorPublicKeyPem: anchor.publicKeyPem,
    pinnedTrustAnchorFingerprint: anchor.keyFingerprint,
  });
  assert.equal(forgedReport.overallValid, false);
  assert.equal(forgedReport.checks.find((c) => c.id === 'trust_anchor_pin')?.passed, false);
  assert.equal(forgedReport.checks.find((c) => c.id === 'network_signature')?.passed, false);
});
