import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { canonicalJson } from '../src/shared/domain';
import type { PortableVerificationBundle } from '../src/shared/types';
import { sha256Hex, verifyProofReceipt } from '../src/server/crypto';

// Strict schema for portable verification bundles so missing/malformed fields ALWAYS fail closed!
const bundleSchema = z.object({
  bundleVersion: z.literal('nexora.omega.bundle.v1'),
  receipt: z.record(z.string(), z.unknown()),
  taskInput: z.object({
    taskId: z.string().min(1).max(120),
    requirements: z.record(z.string(), z.unknown()),
    suppliers: z.array(z.record(z.string(), z.unknown())).min(1).max(12),
  }),
  contributions: z.array(z.record(z.string(), z.unknown())).min(1).max(24),
  verdict: z.record(z.string(), z.unknown()).nullable(),
  finalResult: z.object({
    recommendedSupplierId: z.string().min(1).max(120).nullable(),
    calculations: z.array(z.record(z.string(), z.unknown())),
  }),
  reputationEvents: z.array(z.record(z.string(), z.unknown())).max(24),
  trustAnchorFingerprint: z.string().min(8).max(120),
  exportedAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid ISO timestamp'),
});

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

  const looksLikeBundle =
    Boolean(parsed) &&
    typeof parsed === 'object' &&
    ('bundleVersion' in (parsed as Record<string, unknown>) ||
      'taskInput' in (parsed as Record<string, unknown>) ||
      'receipt' in (parsed as Record<string, unknown>));

  if (looksLikeBundle) {
    const check = bundleSchema.safeParse(parsed);
    if (!check.success) {
      const details = check.error.issues
        .slice(0, 4)
        .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
        .join('; ');
      console.log(
        JSON.stringify(
          {
            overallValid: false,
            verificationLevel: 'INVALID',
            checks: [
              {
                id: 'bundle_schema',
                label: 'Portable Verification Bundle Schema',
                passed: false,
                status: 'FAIL',
                detail: `Malformed or incomplete bundle: ${details}`,
              },
            ],
            trustAnchorExplanation:
              'Incomplete or malformed verification bundle rejected before cryptographic verification.',
            verifiedAgainstFingerprint: trustedFingerprint,
            timestamp: new Date().toISOString(),
          },
          null,
          2
        )
      );
      process.exit(1);
    }
  }

  const bundle = looksLikeBundle ? (parsed as PortableVerificationBundle) : null;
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
    suppliedTaskId: bundle?.taskInput.taskId,
    suppliedContributions: bundle?.contributions,
    suppliedReputationEvents: bundle?.reputationEvents,
  });

  console.log(JSON.stringify(report, null, 2));
  process.exit(report.overallValid ? 0 : 1);
}

main();
