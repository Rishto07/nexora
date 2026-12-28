import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../src/shared/domain';
import type { PortableVerificationBundle } from '../src/shared/types';
import { sha256Hex, verifyProofReceipt } from '../src/server/crypto';

function main(): void {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error(
      'Usage: npm run verify:receipt -- <bundle-or-receipt-json-path> <trusted-public-key-pem-path>'
    );
    process.exit(2);
  }

  const bundlePath = path.resolve(args[0]);
  const keyPath = path.resolve(args[1]);

  if (!fs.existsSync(bundlePath)) {
    console.error(`Error: bundle file not found: ${bundlePath}`);
    process.exit(2);
  }
  if (!fs.existsSync(keyPath)) {
    console.error(`Error: trusted public key file not found: ${keyPath}`);
    process.exit(2);
  }

  const trustedPem = fs.readFileSync(keyPath, 'utf8').trim();
  const keyHash = sha256Hex(trustedPem);
  const trustedFingerprint = `ed25519:${keyHash.slice(0, 12)}:${keyHash.slice(12, 24)}`;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  } catch (err) {
    console.error(`Error: invalid JSON in ${bundlePath}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const isBundle =
    parsed &&
    typeof parsed === 'object' &&
    (parsed as { bundleVersion?: string }).bundleVersion === 'nexora.omega.bundle.v1';

  const bundle = isBundle ? (parsed as PortableVerificationBundle) : null;
  const receipt = bundle ? bundle.receipt : parsed;

  const knownTaskInputHash = bundle
    ? sha256Hex(
        canonicalJson({
          requirements: bundle.taskInput.requirements,
          suppliers: bundle.taskInput.suppliers,
        })
      )
    : undefined;

  const knownContributionHashes = bundle
    ? new Map(bundle.contributions.map((c) => [c.id, c.contentHash]))
    : undefined;

  const knownEvidenceHashes = bundle
    ? new Map(bundle.taskInput.suppliers.map((s) => [s.documentRef, sha256Hex(s.rawDocumentText)]))
    : undefined;

  const knownFinalResultHash =
    bundle && bundle.verdict
      ? sha256Hex(
          canonicalJson({
            recommendedSupplierId: bundle.finalResult.recommendedSupplierId,
            calculations: bundle.finalResult.calculations,
            verdict: bundle.verdict,
          })
        )
      : undefined;

  const knownReputationEventIds = bundle
    ? new Set(bundle.reputationEvents.filter((e) => e.accepted).map((e) => e.id))
    : undefined;

  const report = verifyProofReceipt({
    receipt,
    pinnedTrustAnchorPublicKeyPem: trustedPem,
    pinnedTrustAnchorFingerprint: trustedFingerprint,
    knownTaskInputHash,
    knownContributionHashes,
    knownEvidenceHashes,
    knownFinalResultHash,
    knownReputationEventIds,
    suppliedTaskId: bundle?.taskInput?.taskId,
    suppliedContributions: bundle?.contributions,
    suppliedReputationEvents: bundle?.reputationEvents,
  });

  console.log(JSON.stringify(report, null, 2));
  process.exit(report.overallValid ? 0 : 1);
}

main();
