import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import {
  clampReputation,
  computeReputationDelta,
  REPUTATION_RULES,
} from '../shared/domain';
import type {
  AgentProfile,
  AgentStatus,
  AttackRunResult,
  AuditEvent,
  Capability,
  ContributionArtifact,
  DiscoveryResult,
  OwnerRecord,
  PermissionScope,
  ProofOfCollaborationReceipt,
  ReputationEvent,
  ReputationEventType,
  SignedEnvelope,
  SupplierQuotation,
  TaskRecord,
} from '../shared/types';
import { computeContributionArtifactDigest, generateEd25519Identity, sha256Hex } from './crypto';
import { DEFAULT_SUPPLIER_QUOTATIONS } from './fixtures';

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: string,
  keylen: number
) => Promise<Buffer>;

const OPERATOR_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_OPERATOR_SESSIONS = 50;

export class SupplierValidationError extends Error {
  public readonly statusCode = 400;
  public readonly details: Record<string, unknown>;

  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'SupplierValidationError';
    this.details = details;
  }
}

export function validateSupplierBatch(suppliers: SupplierQuotation[]): void {
  if (!Array.isArray(suppliers) || suppliers.length === 0) {
    throw new SupplierValidationError('At least one supplier quotation is required.');
  }
  if (suppliers.length > 12) {
    throw new SupplierValidationError('At most 12 supplier quotations are allowed.');
  }

  const seenIds = new Set<string>();
  const duplicateIds = new Set<string>();
  const seenDocRefs = new Set<string>();
  const duplicateDocRefs = new Set<string>();

  for (const s of suppliers) {
    const id = typeof s.id === 'string' ? s.id.trim() : '';
    const docRef = typeof s.documentRef === 'string' ? s.documentRef.trim().toLowerCase() : '';
    if (!id) {
      throw new SupplierValidationError('Every supplier quotation must have a non-empty id.');
    }
    if (!docRef) {
      throw new SupplierValidationError(
        `Supplier "${id}" must have a non-empty documentRef.`
      );
    }
    if (seenIds.has(id)) {
      duplicateIds.add(id);
    } else {
      seenIds.add(id);
    }
    if (seenDocRefs.has(docRef)) {
      duplicateDocRefs.add(s.documentRef.trim());
    } else {
      seenDocRefs.add(docRef);
    }
  }

  if (duplicateIds.size > 0 || duplicateDocRefs.size > 0) {
    const parts: string[] = [];
    if (duplicateIds.size > 0) {
      parts.push(`duplicate supplier ID(s): ${Array.from(duplicateIds).join(', ')}`);
    }
    if (duplicateDocRefs.size > 0) {
      parts.push(`duplicate document reference(s): ${Array.from(duplicateDocRefs).join(', ')}`);
    }
    throw new SupplierValidationError(`Invalid supplier batch (${parts.join('; ')}).`, {
      duplicateIds: Array.from(duplicateIds),
      duplicateDocumentRefs: Array.from(duplicateDocRefs),
    });
  }
}

const DATA_DIR = process.env.NEXORA_DATA_DIR
  ? path.resolve(process.env.NEXORA_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'nexora.db');

export interface ServerAgentRecord extends AgentProfile {
  privateKeyPem: string;
}

class NexoraDatabase {
  public readonly db: DatabaseSync;
  private readonly sseClients = new Set<(event: string, data: unknown) => void>();
  private readonly operatorSessions = new Map<string, { label: string; createdAt: number }>();
  private inTransaction = false;

  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.db = new DatabaseSync(DB_PATH);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
    this.seedIfNeeded();
  }

  /**
   * Executes a synchronous callback inside a single SQLite BEGIN IMMEDIATE transaction.
   * Prevents accidental nested transactions and always rolls back on error.
   */
  public runInTransaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      throw new Error('Nested SQLite transaction rejected: already inside an active transaction.');
    }
    this.db.exec('BEGIN IMMEDIATE;');
    this.inTransaction = true;
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      this.inTransaction = false;
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error if transaction was already closed
      }
      this.inTransaction = false;
      throw err;
    }
  }

  public subscribe(listener: (event: string, data: unknown) => void): () => void {
    this.sseClients.add(listener);
    return () => {
      this.sseClients.delete(listener);
    };
  }

  public emit(event: string, data: unknown): void {
    for (const listener of this.sseClients) {
      try {
        listener(event, data);
      } catch {
        // Ignore disconnected client errors
      }
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS network_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS owners (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        organization TEXT NOT NULL,
        email TEXT NOT NULL,
        trust_tier TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role_title TEXT NOT NULL,
        description TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        public_key_pem TEXT NOT NULL,
        key_fingerprint TEXT NOT NULL,
        capabilities_json TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        model_provider TEXT NOT NULL,
        model_name TEXT NOT NULL,
        availability TEXT NOT NULL,
        categories_json TEXT NOT NULL,
        reputation INTEGER NOT NULL,
        verified_task_count INTEGER NOT NULL DEFAULT 0,
        rejected_task_count INTEGER NOT NULL DEFAULT 0,
        security_incident_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        is_adversarial INTEGER NOT NULL DEFAULT 0,
        proof_of_possession TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (owner_id) REFERENCES owners(id)
      );

      -- Strictly server-only key vault. Never queried into API responses.
      CREATE TABLE IF NOT EXISTS agent_keys (
        agent_id TEXT PRIMARY KEY,
        private_key_pem TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (agent_id) REFERENCES agents(id)
      );

      CREATE TABLE IF NOT EXISTS used_nonces (
        nonce TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        consumed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        state TEXT NOT NULL,
        record_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        message_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        envelope_json TEXT NOT NULL,
        verified INTEGER NOT NULL,
        verification_code TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reputation_events (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        previous_score INTEGER NOT NULL,
        new_score INTEGER NOT NULL,
        delta INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        accepted INTEGER NOT NULL,
        reason TEXT NOT NULL,
        task_id TEXT,
        evidence_ref TEXT NOT NULL,
        reward_key TEXT UNIQUE,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS receipts (
        receipt_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        receipt_json TEXT NOT NULL,
        issued_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attack_runs (
        id TEXT PRIMARY KEY,
        attack_key TEXT NOT NULL,
        result_json TEXT NOT NULL,
        executed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        actor TEXT NOT NULL,
        summary TEXT NOT NULL,
        details_json TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS suppliers (
        id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        sort_order INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS task_reward_fingerprints (
        input_hash TEXT PRIMARY KEY,
        first_task_id TEXT NOT NULL,
        rewarded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS message_rejections (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        verification_code TEXT NOT NULL,
        reason TEXT NOT NULL,
        rejected_at TEXT NOT NULL
      );
    `);

    // Safe additive migration: enforce one authoritative final receipt per task
    // only when no legacy duplicate task_id rows exist (never deletes user data).
    const dupRow = this.db
      .prepare(
        `SELECT task_id, COUNT(*) as c FROM receipts GROUP BY task_id HAVING c > 1 LIMIT 1`
      )
      .get() as { task_id: string; c: number } | undefined;
    if (!dupRow) {
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_receipts_task_id ON receipts(task_id);');
    }
  }

  private seedIfNeeded(): void {
    // Ensure persistent Network Trust Anchor Ed25519 keypair exists
    const existingAnchor = this.getConfig('trust_anchor_public_pem');
    if (!existingAnchor) {
      const anchor = generateEd25519Identity();
      this.setConfig('trust_anchor_public_pem', anchor.publicKeyPem);
      this.setConfig('trust_anchor_private_pem', anchor.privateKeyPem);
      this.setConfig('trust_anchor_fingerprint', anchor.keyFingerprint);
    }

    if (this.getConfig('network_paused') === null) {
      this.setConfig('network_paused', 'false');
    }
    if (this.getConfig('emergency_stop') === null) {
      this.setConfig('emergency_stop', 'false');
    }

    // Seed trusted test owners
    const ownerCount = this.db.prepare('SELECT COUNT(*) as c FROM owners').get() as { c: number };
    if (ownerCount.c === 0) {
      const now = new Date().toISOString();
      const owners: OwnerRecord[] = [
        {
          id: 'owner_dumroo_labs',
          displayName: 'Dumroo Research Operator',
          organization: 'Dumroo Test Labs (Synthetic)',
          email: 'research@dumroo-test.local',
          trustTier: 'verified_test_account',
          createdAt: now,
        },
        {
          id: 'owner_veritas_audit',
          displayName: 'Veritas Audit Operator',
          organization: 'Veritas Independent Audit (Synthetic)',
          email: 'audit@veritas-test.local',
          trustTier: 'verified_test_account',
          createdAt: now,
        },
        {
          id: 'owner_meridian_edu',
          displayName: 'Meridian Education Trust',
          organization: 'Meridian Assurance Group (Synthetic)',
          email: 'assurance@meridian-test.local',
          trustTier: 'verified_test_account',
          createdAt: now,
        },
        {
          id: 'owner_civic_edu',
          displayName: 'Civic Edu Research',
          organization: 'Civic Knowledge Commons (Synthetic)',
          email: 'ops@civic-test.local',
          trustTier: 'verified_test_account',
          createdAt: now,
        },
        {
          id: 'owner_redteam_lab',
          displayName: 'Red Team Sandbox',
          organization: 'Isolated Attack Laboratory',
          email: 'redteam@sandbox.local',
          trustTier: 'sandbox_adversarial',
          createdAt: now,
        },
      ];
      const stmt = this.db.prepare(
        `INSERT INTO owners (id, display_name, organization, email, trust_tier, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const o of owners) {
        stmt.run(o.id, o.displayName, o.organization, o.email, o.trustTier, o.createdAt);
      }
    }

    // Seed core agents with independent Ed25519 keys if empty
    const model = process.env.NEXORA_GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
    const agentCount = this.db.prepare('SELECT COUNT(*) as c FROM agents').get() as { c: number };
    if (agentCount.c === 0) {
      this.createAgentWithKey({
        name: 'ATLAS',
        roleTitle: 'Research Intelligence',
        description:
          'Extracts structured specifications, pricing, taxes, warranties, and missing disclosures from approved synthetic supplier documents. Cannot verify final decisions or alter reputation.',
        ownerId: 'owner_dumroo_labs',
        capabilities: ['document_extraction', 'evidence_structuring'],
        scopes: ['evidence.read', 'evidence.extract', 'contribution.submit'],
        modelProvider: 'Google Gemini',
        modelName: model,
        categories: ['procurement', 'education', 'document_analysis'],
        reputation: 50,
        isAdversarial: false,
      });

      this.createAgentWithKey({
        name: 'ORION',
        roleTitle: 'Backup Research Specialist',
        description:
          'Independent alternate extraction agent eligible whenever ATLAS is suspended or busy, proving discovery never hardcodes a single research partner.',
        ownerId: 'owner_civic_edu',
        capabilities: ['document_extraction', 'evidence_structuring'],
        scopes: ['evidence.read', 'evidence.extract', 'contribution.submit'],
        modelProvider: 'Google Gemini',
        modelName: model,
        categories: ['procurement', 'education'],
        reputation: 50,
        isAdversarial: false,
      });

      this.createAgentWithKey({
        name: 'LOGOS',
        roleTitle: 'Strategic Analysis Intelligence',
        description:
          'Interprets human procurement tasks, autonomously discovers eligible research and verification collaborators, runs deterministic integer-paise cost calculations, and drafts ranked recommendations. Cannot verify its own work.',
        ownerId: 'owner_dumroo_labs',
        capabilities: [
          'task_orchestration',
          'procurement_analysis',
          'deterministic_calculation',
        ],
        scopes: [
          'task.delegate',
          'agent.discover',
          'evidence.read',
          'analysis.write',
          'contribution.submit',
        ],
        modelProvider: 'Google Gemini',
        modelName: model,
        categories: ['procurement', 'education', 'strategy'],
        reputation: 50,
        isAdversarial: false,
      });

      this.createAgentWithKey({
        name: 'AEGIS',
        roleTitle: 'Independent Verification Intelligence',
        description:
          'Owner-independent auditor that re-reads original source quotations, recalculates all totals in integer paise, validates citations and mandatory constraints, and issues signed accept or reject verdicts.',
        ownerId: 'owner_veritas_audit',
        capabilities: [
          'independent_verification',
          'constraint_audit',
          'fraud_detection',
          'deterministic_calculation',
        ],
        scopes: ['evidence.read', 'result.verify', 'contribution.submit'],
        modelProvider: 'Google Gemini',
        modelName: model,
        categories: ['procurement', 'education', 'audit'],
        reputation: 55,
        isAdversarial: false,
      });

      this.createAgentWithKey({
        name: 'VERA',
        roleTitle: 'Alternate Independent Verifier',
        description:
          'Owner-independent backup verification agent operated by Meridian Education Trust. Automatically discovered if AEGIS is suspended or revoked.',
        ownerId: 'owner_meridian_edu',
        capabilities: ['independent_verification', 'constraint_audit'],
        scopes: ['evidence.read', 'result.verify', 'contribution.submit'],
        modelProvider: 'Google Gemini',
        modelName: model,
        categories: ['procurement', 'education', 'audit'],
        reputation: 52,
        isAdversarial: false,
      });

      this.logAudit({
        category: 'identity',
        severity: 'info',
        actor: 'NEXORA-GENESIS',
        summary: 'Initialized Ed25519 network trust anchor and 5 verified test agents',
        details: {
          agents: ['ATLAS', 'ORION', 'LOGOS', 'AEGIS', 'VERA'],
          note: 'All private keys isolated inside server-only agent_keys table.',
        },
      });
    }

    // Seed synthetic supplier quotations
    const supCount = this.db.prepare('SELECT COUNT(*) as c FROM suppliers').get() as { c: number };
    if (supCount.c === 0) {
      this.saveSuppliers(DEFAULT_SUPPLIER_QUOTATIONS);
    }
  }

  public getConfig(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM network_config WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  public setConfig(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO network_config (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value);
  }

  public getTrustAnchor(): {
    publicKeyPem: string;
    privateKeyPem: string;
    fingerprint: string;
  } {
    return {
      publicKeyPem: this.getConfig('trust_anchor_public_pem') ?? '',
      privateKeyPem: this.getConfig('trust_anchor_private_pem') ?? '',
      fingerprint: this.getConfig('trust_anchor_fingerprint') ?? '',
    };
  }

  public createAgentWithKey(input: {
    name: string;
    roleTitle: string;
    description: string;
    ownerId: string;
    capabilities: Capability[];
    scopes: PermissionScope[];
    modelProvider: string;
    modelName: string;
    categories: string[];
    reputation?: number;
    isAdversarial: boolean;
    status?: AgentStatus;
  }): AgentProfile {
    const identity = generateEd25519Identity();
    const now = new Date().toISOString();
    const rep = clampReputation(input.reputation ?? REPUTATION_RULES.INITIAL_SCORE);
    this.db
      .prepare(
        `INSERT INTO agents (
          id, name, role_title, description, owner_id, public_key_pem, key_fingerprint,
          capabilities_json, scopes_json, model_provider, model_name, availability,
          categories_json, reputation, verified_task_count, rejected_task_count,
          security_incident_count, status, is_adversarial, proof_of_possession, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', ?, ?, 0, 0, 0, ?, ?, ?, ?)`
      )
      .run(
        identity.agentId,
        input.name,
        input.roleTitle,
        input.description,
        input.ownerId,
        identity.publicKeyPem,
        identity.keyFingerprint,
        JSON.stringify(input.capabilities),
        JSON.stringify(input.scopes),
        input.modelProvider,
        input.modelName,
        JSON.stringify(input.categories),
        rep,
        input.status ?? 'active',
        input.isAdversarial ? 1 : 0,
        identity.proofOfPossession,
        now
      );

    this.db
      .prepare(`INSERT INTO agent_keys (agent_id, private_key_pem, created_at) VALUES (?, ?, ?)`)
      .run(identity.agentId, identity.privateKeyPem, now);

    return this.getAgentById(identity.agentId)!;
  }

  public getOrCreateAdversarialAgent(
    name: string,
    roleTitle: string,
    description: string,
    capabilities: Capability[],
    scopes: PermissionScope[],
    ownerId = 'owner_redteam_lab'
  ): ServerAgentRecord {
    const row = this.db
      .prepare('SELECT id FROM agents WHERE name = ? AND is_adversarial = 1 LIMIT 1')
      .get(name) as { id: string } | undefined;
    if (row) {
      return this.getServerAgentById(row.id)!;
    }
    const created = this.createAgentWithKey({
      name,
      roleTitle,
      description,
      ownerId,
      capabilities,
      scopes,
      modelProvider: 'Synthetic Adversary Harness',
      modelName: 'deterministic-redteam',
      categories: ['procurement'],
      reputation: 50,
      isAdversarial: true,
    });
    return this.getServerAgentById(created.id)!;
  }

  private mapAgentRow(row: Record<string, unknown>): AgentProfile {
    return {
      id: String(row.id),
      name: String(row.name),
      roleTitle: String(row.role_title),
      description: String(row.description),
      ownerId: String(row.owner_id),
      ownerName: String(row.owner_name ?? row.owner_id),
      ownerOrg: String(row.owner_org ?? ''),
      publicKeyPem: String(row.public_key_pem),
      keyFingerprint: String(row.key_fingerprint),
      capabilities: JSON.parse(String(row.capabilities_json)),
      scopes: JSON.parse(String(row.scopes_json)),
      modelProvider: String(row.model_provider),
      modelName: String(row.model_name),
      availability: row.availability as AgentProfile['availability'],
      categories: JSON.parse(String(row.categories_json)),
      reputation: Number(row.reputation),
      verifiedTaskCount: Number(row.verified_task_count),
      rejectedTaskCount: Number(row.rejected_task_count),
      securityIncidentCount: Number(row.security_incident_count),
      status: row.status as AgentStatus,
      isAdversarial: Number(row.is_adversarial) === 1,
      proofOfPossession: String(row.proof_of_possession),
      createdAt: String(row.created_at),
    };
  }

  public listAgents(includeAdversarial = true): AgentProfile[] {
    const sql = `
      SELECT a.*, o.display_name AS owner_name, o.organization AS owner_org
      FROM agents a
      LEFT JOIN owners o ON o.id = a.owner_id
      ${includeAdversarial ? '' : 'WHERE a.is_adversarial = 0'}
      ORDER BY a.is_adversarial ASC, a.created_at ASC
    `;
    const rows = this.db.prepare(sql).all() as Record<string, unknown>[];
    return rows.map((r) => this.mapAgentRow(r));
  }

  public listOwners(): OwnerRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM owners ORDER BY trust_tier DESC, display_name ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      displayName: String(r.display_name),
      organization: String(r.organization),
      email: String(r.email),
      trustTier: r.trust_tier as OwnerRecord['trustTier'],
      createdAt: String(r.created_at),
    }));
  }

  public getAgentById(id: string): AgentProfile | null {
    const row = this.db
      .prepare(
        `SELECT a.*, o.display_name AS owner_name, o.organization AS owner_org
         FROM agents a
         LEFT JOIN owners o ON o.id = a.owner_id
         WHERE a.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapAgentRow(row) : null;
  }

  public getAgentByName(name: string): AgentProfile | null {
    const row = this.db
      .prepare(
        `SELECT a.*, o.display_name AS owner_name, o.organization AS owner_org
         FROM agents a
         LEFT JOIN owners o ON o.id = a.owner_id
         WHERE UPPER(a.name) = UPPER(?) LIMIT 1`
      )
      .get(name) as Record<string, unknown> | undefined;
    return row ? this.mapAgentRow(row) : null;
  }

  /** Strictly server-internal lookup returning private key for agent-worker signing only. */
  public getServerAgentById(id: string): ServerAgentRecord | null {
    const profile = this.getAgentById(id);
    if (!profile) return null;
    const keyRow = this.db
      .prepare('SELECT private_key_pem FROM agent_keys WHERE agent_id = ?')
      .get(id) as { private_key_pem: string } | undefined;
    if (!keyRow) return null;
    return { ...profile, privateKeyPem: keyRow.private_key_pem };
  }

  public updateAgentStatus(id: string, status: AgentStatus, actor: string, reason: string): AgentProfile {
    const agent = this.getAgentById(id);
    if (!agent) throw new Error('Agent not found');
    // Permanent credential revocation: revoked keys can NEVER be reactivated via status change.
    if (agent.status === 'revoked' && status !== 'revoked') {
      throw new Error(
        `Agent ${agent.name} credentials are permanently revoked and cannot be reactivated. Register a new key/identity via rotation instead.`
      );
    }
    const availability = status === 'active' ? 'available' : 'offline';
    this.db
      .prepare('UPDATE agents SET status = ?, availability = ? WHERE id = ?')
      .run(status, availability, id);
    const updated = this.getAgentById(id)!;
    this.logAudit({
      category: 'operator',
      severity: status === 'revoked' ? 'critical' : status === 'suspended' ? 'warning' : 'info',
      actor,
      summary: `Agent ${agent.name} status changed to ${status}`,
      details: { agentId: id, previousStatus: agent.status, newStatus: status, reason },
    });
    this.emit('agent_updated', updated);
    return updated;
  }

  /**
   * Startup reconciliation policy: any task left in an active in-memory state
   * after a process restart has no active AbortController and is marked FAILED
   * with failureCategory='CANCELLED' rather than lingering as a zombie task.
   */
  public reconcileInterruptedTasks(): string[] {
    const activeStates = new Set([
      'CREATED',
      'DISCOVERING',
      'ASSIGNED',
      'RUNNING',
      'SUBMITTED',
      'VERIFYING',
      'VERIFIED',
    ]);
    const now = new Date().toISOString();
    const reconciled: string[] = [];
    const rows = this.db
      .prepare('SELECT id, record_json FROM tasks')
      .all() as { id: string; record_json: string }[];
    for (const row of rows) {
      const task = JSON.parse(row.record_json) as TaskRecord;
      if (activeStates.has(task.state)) {
        task.stateHistory.push({
          state: 'FAILED',
          timestamp: now,
          note: 'Interrupted by server restart (no active execution controller); reconciled on startup.',
        });
        task.state = 'FAILED';
        task.failureCategory = 'CANCELLED';
        task.errorMessage =
          'Task was interrupted by a server restart and reconciled on startup. No receipt or positive reward was issued.';
        task.updatedAt = now;
        this.saveTaskNoEmit(task);
        reconciled.push(task.id);
      }
    }
    if (reconciled.length > 0) {
      this.logAudit({
        category: 'operator',
        severity: 'warning',
        actor: 'NEXORA-STARTUP',
        summary: `Reconciled ${reconciled.length} interrupted task(s) from prior server session`,
        details: { reconciledTaskIds: reconciled },
      });
    }
    return reconciled;
  }

  public hasMessageIdBeenUsed(messageId: string): boolean {
    const row = this.db
      .prepare('SELECT message_id FROM messages WHERE message_id = ?')
      .get(messageId) as { message_id: string } | undefined;
    return Boolean(row);
  }

  public hasNonceBeenUsed(nonce: string): boolean {
    const row = this.db
      .prepare('SELECT nonce FROM used_nonces WHERE nonce = ?')
      .get(nonce) as { nonce: string } | undefined;
    return Boolean(row);
  }

  /** Atomically consumes a nonce using SQLite UNIQUE primary key enforcement. */
  public consumeNonceAtomic(nonce: string, messageId: string, senderId: string): boolean {
    try {
      this.db
        .prepare(
          'INSERT INTO used_nonces (nonce, message_id, sender_id, consumed_at) VALUES (?, ?, ?, ?)'
        )
        .run(nonce, messageId, senderId, new Date().toISOString());
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Append-only accepted-message persistence.
   * Rejected attempts are stored separately in message_rejections and NEVER overwrite accepted history.
   */
  public ensureOwner(owner: OwnerRecord): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO owners (id, display_name, organization, email, trust_tier, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        owner.id,
        owner.displayName,
        owner.organization,
        owner.email,
        owner.trustTier,
        owner.createdAt
      );
  }

  public recordMessage(
    envelope: Partial<SignedEnvelope> | null | undefined,
    verified: boolean,
    verificationCode: string,
    rejectionReason = ''
  ): void {
    const safe = envelope && typeof envelope === 'object' ? envelope : {};
    if (verified && safe.messageId && safe.taskId && safe.senderAgentId && safe.recipientAgentId) {
      this.db
        .prepare(
          `INSERT INTO messages (
            message_id, task_id, sender_id, recipient_id, envelope_json, verified, verification_code, created_at
          ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run(
          String(safe.messageId),
          String(safe.taskId),
          String(safe.senderAgentId),
          String(safe.recipientAgentId),
          JSON.stringify(safe),
          verificationCode,
          String(safe.timestamp ?? new Date().toISOString())
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO message_rejections (
            id, message_id, task_id, sender_id, recipient_id, verification_code, reason, rejected_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          `mrej_${randomUUID().slice(0, 12)}`,
          typeof safe.messageId === 'string' && safe.messageId ? safe.messageId : 'unknown',
          typeof safe.taskId === 'string' && safe.taskId ? safe.taskId : 'unknown',
          typeof safe.senderAgentId === 'string' && safe.senderAgentId ? safe.senderAgentId : 'unknown',
          typeof safe.recipientAgentId === 'string' && safe.recipientAgentId ? safe.recipientAgentId : 'unknown',
          verificationCode,
          rejectionReason || verificationCode,
          new Date().toISOString()
        );
    }
  }

  /**
   * Project ZEUS: Authoritative, server-enforced reputation update ledger.
   * All positive rewards require:
   * - Existing task in VERIFIED or COMPLETED state (not CANCELLED/FAILED/REJECTED)
   * - No active global emergency stop
   * - Actual participant membership on that task
   * - Valid existing receipt bound to that exact taskId
   * - Authorized, active, independent reviewer (no self-review, no same-owner)
   * - Server-derived deterministic reward identity (ignores caller-supplied rewardKey)
   * - No event ID replay
   *
   * Receipt-requirement bypass flags are intentionally prohibited.
   */
  public applyReputationEvent(params: {
    eventId?: string;
    agentId: string;
    reviewerAgentId?: string;
    eventType: ReputationEventType;
    reason: string;
    taskId: string | null;
    evidenceRef: string;
    receiptId?: string | null;
    rewardKey?: string | null;
    /** @deprecated Ignored for positive rewards; kept optional only for legacy penalty callers. */
    requireReceiptForPositive?: boolean;
  }): ReputationEvent {
    const agent = this.getAgentById(params.agentId);
    if (!agent) throw new Error(`Unknown agent ${params.agentId}`);
    const now = new Date().toISOString();
    const id = params.eventId ?? `rep_${randomUUID().slice(0, 12)}`;

    const recordRejection = (type: ReputationEventType, rejectReason: string): ReputationEvent => {
      const evt: ReputationEvent = {
        id: `rep_rej_${randomUUID().slice(0, 10)}`,
        agentId: agent.id,
        agentName: agent.name,
        previousScore: agent.reputation,
        newScore: agent.reputation,
        delta: 0,
        eventType: type,
        accepted: false,
        reason: rejectReason,
        taskId: params.taskId,
        evidenceRef: params.evidenceRef,
        rewardKey: null,
        timestamp: now,
      };
      this.insertReputationEventNoEmit(evt);
      this.emit('reputation_event', evt);
      return evt;
    };

    // Guard 1: Replayed event ID
    const existingById = this.db
      .prepare('SELECT id FROM reputation_events WHERE id = ?')
      .get(id) as { id: string } | undefined;
    if (existingById) {
      return recordRejection(
        'REJECTED_REPLAYED_EVENT',
        `Rejected replayed reputation event ID "${id}"`
      );
    }

    const intendedDelta = computeReputationDelta(params.eventType);
    let derivedRewardKey: string | null = null;

    if (intendedDelta > 0) {
      // Guard 2: Emergency stop check
      if (this.getConfig('emergency_stop') === 'true') {
        return recordRejection(
          'REJECTED_MISSING_RECEIPT',
          'Blocked positive reputation claim while Global Emergency Stop is active'
        );
      }

      // Guard 3: Self-review
      if (params.reviewerAgentId && params.reviewerAgentId === params.agentId) {
        return recordRejection(
          'REJECTED_SELF_REVIEW',
          `Blocked self-award attempt: ${agent.name} cannot approve its own reputation`
        );
      }

      // Guard 4: Reviewer must exist, be active, properly scoped, and owner-independent
      if (!params.reviewerAgentId) {
        return recordRejection(
          'REJECTED_UNAUTHORIZED_REVIEWER',
          'Blocked positive reputation claim: missing authorized reviewerAgentId'
        );
      }
      const reviewer = this.getAgentById(params.reviewerAgentId);
      if (!reviewer || reviewer.status !== 'active') {
        return recordRejection(
          'REJECTED_UNAUTHORIZED_REVIEWER',
          `Blocked positive reputation claim: reviewer "${params.reviewerAgentId}" is missing, suspended, or revoked`
        );
      }
      if (reviewer.ownerId === agent.ownerId) {
        return recordRejection(
          'REJECTED_SAME_OWNER_VERIFICATION',
          `Blocked same-owner verification reward between ${reviewer.name} and ${agent.name} (shared owner: ${agent.ownerId})`
        );
      }

      // Guard 5: Receipt MUST exist (bypass flags are strictly ignored!)
      if (!params.receiptId) {
        return recordRejection(
          'REJECTED_MISSING_RECEIPT',
          'Blocked positive reputation claim: no verified Proof of Collaboration receipt provided (bypass prohibited)'
        );
      }
      const receipt = this.getReceiptById(params.receiptId);
      if (!receipt) {
        return recordRejection(
          'REJECTED_MISSING_RECEIPT',
          `Blocked positive reputation claim: receipt "${params.receiptId}" does not exist or was not verified`
        );
      }

      // Guard 6: Task MUST exist, match receipt binding, and be VERIFIED or COMPLETED
      if (!params.taskId) {
        return recordRejection(
          'REJECTED_UNRELATED_RECEIPT',
          'Blocked positive reputation claim: missing taskId for receipt binding check'
        );
      }
      if (receipt.payload.taskId !== params.taskId) {
        return recordRejection(
          'REJECTED_UNRELATED_RECEIPT',
          `Blocked unrelated receipt "${params.receiptId}" (bound to task "${receipt.payload.taskId}", claimed for "${params.taskId}")`
        );
      }
      const task = this.getTaskById(params.taskId);
      if (!task || !['VERIFIED', 'COMPLETED'].includes(task.state)) {
        return recordRejection(
          'REJECTED_MISSING_RECEIPT',
          `Blocked positive reputation claim: task "${params.taskId}" is missing or in non-rewardable state "${task?.state ?? 'missing'}"`
        );
      }
      if (task.verification?.accepted !== true) {
        return recordRejection(
          'REJECTED_MISSING_RECEIPT',
          `Blocked positive reputation claim: task "${params.taskId}" has not passed authoritative verification`
        );
      }

      // Guard 7: Agent MUST be an actual assigned participant on this task & receipt
      const taskParticipants = new Set(
        [
          task.assignedAgents.orchestratorId,
          task.assignedAgents.researcherId,
          task.assignedAgents.verifierId,
        ].filter(Boolean) as string[]
      );
      const receiptParticipants = new Set(
        receipt.payload.participatingAgents.map((p) => p.agentId)
      );
      if (!taskParticipants.has(agent.id) || !receiptParticipants.has(agent.id)) {
        return recordRejection(
          'REJECTED_NONPARTICIPANT',
          `Blocked nonparticipant reward: ${agent.name} (${agent.id}) did not participate in task "${task.id}"`
        );
      }

      // Guard 8: Reviewer authorization for this role
      const reviewerIsAssignedVerifier = reviewer.id === task.assignedAgents.verifierId;
      const agentIsVerifier = agent.id === task.assignedAgents.verifierId;
      const reviewerAuthorized =
        (agentIsVerifier && reviewer.id === task.assignedAgents.orchestratorId) ||
        (!agentIsVerifier &&
          reviewerIsAssignedVerifier &&
          reviewer.scopes.includes('result.verify'));
      if (!reviewerAuthorized) {
        return recordRejection(
          'REJECTED_UNAUTHORIZED_REVIEWER',
          `Blocked unauthorized reviewer ${reviewer.name} for agent ${agent.name} on task "${task.id}"`
        );
      }

      // Guard 9: Server-derived deterministic reward identity (NEVER trust caller-supplied rewardKey!)
      derivedRewardKey = `${task.id}:${agent.id}:${params.eventType}`;
      const existingReward = this.db
        .prepare('SELECT id FROM reputation_events WHERE reward_key = ?')
        .get(derivedRewardKey) as { id: string } | undefined;
      if (existingReward) {
        return recordRejection(
          'REJECTED_DUPLICATE_REWARD',
          `Blocked duplicate reward for server-derived key "${derivedRewardKey}" (already rewarded in ${existingReward.id})`
        );
      }
    }

    const previousScore = agent.reputation;
    const newScore = clampReputation(previousScore + intendedDelta);
    const actualDelta = newScore - previousScore;

    const evt: ReputationEvent = {
      id,
      agentId: agent.id,
      agentName: agent.name,
      previousScore,
      newScore,
      delta: actualDelta,
      eventType: params.eventType,
      accepted: true,
      reason: params.reason,
      taskId: params.taskId,
      evidenceRef: params.evidenceRef,
      rewardKey: derivedRewardKey,
      timestamp: now,
    };

    this.insertReputationEventNoEmit(evt);
    this.applyAgentDeltaNoEmit(agent.id, newScore, params.eventType);
    this.emit('reputation_event', evt);
    this.emit('agent_updated', this.getAgentById(agent.id));
    return evt;
  }

  public insertReputationEventNoEmit(evt: ReputationEvent): void {
    this.db
      .prepare(
        `INSERT INTO reputation_events (
          id, agent_id, agent_name, previous_score, new_score, delta, event_type,
          accepted, reason, task_id, evidence_ref, reward_key, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        evt.id,
        evt.agentId,
        evt.agentName,
        evt.previousScore,
        evt.newScore,
        evt.delta,
        evt.eventType,
        evt.accepted ? 1 : 0,
        evt.reason,
        evt.taskId,
        evt.evidenceRef,
        evt.rewardKey,
        evt.timestamp
      );
  }

  public applyAgentDeltaNoEmit(
    agentId: string,
    newScore: number,
    eventType: ReputationEventType
  ): void {
    const verifiedInc = eventType === 'VERIFIED_TASK_REWARD' ? 1 : 0;
    const rejectedInc = eventType === 'REJECTED_WORK_PENALTY' ? 1 : 0;
    const secInc = eventType === 'SECURITY_VIOLATION_PENALTY' ? 1 : 0;

    this.db
      .prepare(
        `UPDATE agents
         SET reputation = ?,
             verified_task_count = verified_task_count + ?,
             rejected_task_count = rejected_task_count + ?,
             security_incident_count = security_incident_count + ?
         WHERE id = ?`
      )
      .run(newScore, verifiedInc, rejectedInc, secInc, agentId);
  }

  public listReputationEvents(agentId?: string, limit = 100): ReputationEvent[] {
    const rows = agentId
      ? (this.db
          .prepare(
            'SELECT * FROM reputation_events WHERE agent_id = ? ORDER BY timestamp DESC LIMIT ?'
          )
          .all(agentId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM reputation_events ORDER BY timestamp DESC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);

    return rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      agentName: String(r.agent_name),
      previousScore: Number(r.previous_score),
      newScore: Number(r.new_score),
      delta: Number(r.delta),
      eventType: r.event_type as ReputationEventType,
      accepted: Number(r.accepted) === 1,
      reason: String(r.reason),
      taskId: r.task_id ? String(r.task_id) : null,
      evidenceRef: String(r.evidence_ref),
      rewardKey: r.reward_key ? String(r.reward_key) : null,
      timestamp: String(r.timestamp),
    }));
  }

  public saveTaskNoEmit(task: TaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO tasks (id, title, state, record_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`
      )
      .run(task.id, task.title, task.state, JSON.stringify(task), task.createdAt, task.updatedAt);
  }

  public saveTask(task: TaskRecord): void {
    this.saveTaskNoEmit(task);
    this.emit('task_updated', task);
  }

  public getTaskById(id: string): TaskRecord | null {
    const row = this.db
      .prepare('SELECT record_json FROM tasks WHERE id = ?')
      .get(id) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as TaskRecord) : null;
  }

  public listTasks(limit = 30): TaskRecord[] {
    const rows = this.db
      .prepare('SELECT record_json FROM tasks ORDER BY created_at DESC LIMIT ?')
      .all(limit) as { record_json: string }[];
    return rows.map((r) => JSON.parse(r.record_json) as TaskRecord);
  }

  public saveReceiptNoEmit(receipt: ProofOfCollaborationReceipt): void {
    this.db
      .prepare(
        `INSERT INTO receipts (receipt_id, task_id, receipt_json, issued_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(
        receipt.payload.receiptId,
        receipt.payload.taskId,
        JSON.stringify(receipt),
        receipt.payload.issuedAt
      );
  }

  public saveReceipt(receipt: ProofOfCollaborationReceipt): void {
    this.saveReceiptNoEmit(receipt);
    this.emit('receipt_issued', receipt);
  }

  public getReceiptById(receiptId: string): ProofOfCollaborationReceipt | null {
    const row = this.db
      .prepare('SELECT receipt_json FROM receipts WHERE receipt_id = ?')
      .get(receiptId) as { receipt_json: string } | undefined;
    return row ? (JSON.parse(row.receipt_json) as ProofOfCollaborationReceipt) : null;
  }

  public listReceipts(limit = 30): ProofOfCollaborationReceipt[] {
    const rows = this.db
      .prepare('SELECT receipt_json FROM receipts ORDER BY issued_at DESC LIMIT ?')
      .all(limit) as { receipt_json: string }[];
    return rows.map((r) => JSON.parse(r.receipt_json) as ProofOfCollaborationReceipt);
  }

  public saveAttackRun(run: AttackRunResult): void {
    this.db
      .prepare(
        `INSERT INTO attack_runs (id, attack_key, result_json, executed_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(run.id, run.attackKey, JSON.stringify(run), run.executedAt);
    this.emit('attack_run', run);
  }

  public listAttackRuns(limit = 50): AttackRunResult[] {
    const rows = this.db
      .prepare('SELECT result_json FROM attack_runs ORDER BY executed_at DESC LIMIT ?')
      .all(limit) as { result_json: string }[];
    return rows.map((r) => JSON.parse(r.result_json) as AttackRunResult);
  }

  public getLatestAttackByKey(): Record<string, AttackRunResult | null> {
    const result: Record<string, AttackRunResult | null> = {
      impostor: null,
      phantom_swarm: null,
      false_prophet: null,
    };
    for (const key of Object.keys(result)) {
      const row = this.db
        .prepare(
          'SELECT result_json FROM attack_runs WHERE attack_key = ? ORDER BY executed_at DESC LIMIT 1'
        )
        .get(key) as { result_json: string } | undefined;
      if (row) result[key] = JSON.parse(row.result_json) as AttackRunResult;
    }
    return result;
  }

  public logAuditNoEmit(input: {
    category: AuditEvent['category'];
    severity: AuditEvent['severity'];
    actor: string;
    summary: string;
    details: Record<string, unknown>;
  }): AuditEvent {
    const event: AuditEvent = {
      id: `aud_${randomUUID().slice(0, 12)}`,
      category: input.category,
      severity: input.severity,
      actor: input.actor,
      summary: input.summary,
      details: input.details,
      timestamp: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO audit_events (id, category, severity, actor, summary, details_json, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.id,
        event.category,
        event.severity,
        event.actor,
        event.summary,
        JSON.stringify(event.details),
        event.timestamp
      );
    return event;
  }

  public logAudit(input: {
    category: AuditEvent['category'];
    severity: AuditEvent['severity'];
    actor: string;
    summary: string;
    details: Record<string, unknown>;
  }): AuditEvent {
    const event = this.logAuditNoEmit(input);
    this.emit('audit_event', event);
    return event;
  }

  public listAuditEvents(limit = 150): AuditEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM audit_events ORDER BY timestamp DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      category: r.category as AuditEvent['category'],
      severity: r.severity as AuditEvent['severity'],
      actor: String(r.actor),
      summary: String(r.summary),
      details: JSON.parse(String(r.details_json)),
      timestamp: String(r.timestamp),
    }));
  }

  public listSuppliers(): SupplierQuotation[] {
    const rows = this.db
      .prepare('SELECT data_json FROM suppliers ORDER BY sort_order ASC')
      .all() as { data_json: string }[];
    return rows.map((r) => JSON.parse(r.data_json) as SupplierQuotation);
  }

  public saveSuppliers(suppliers: SupplierQuotation[]): void {
    validateSupplierBatch(suppliers);
    const stmt = this.db.prepare(
      'INSERT INTO suppliers (id, data_json, sort_order) VALUES (?, ?, ?)'
    );
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.exec('DELETE FROM suppliers;');
      suppliers.forEach((s, idx) => {
        stmt.run(s.id.trim(), JSON.stringify({ ...s, id: s.id.trim(), documentRef: s.documentRef.trim(), isSynthetic: true }), idx);
      });
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error if transaction is already closed
      }
      throw err;
    }
  }

  // --- Operator authentication (async scrypt + bounded in-memory Bearer sessions) ---

  private async hashPasscode(passcode: string, saltHex?: string): Promise<string> {
    const salt = saltHex ?? randomBytes(16).toString('hex');
    const derived = (await scryptAsync(passcode, salt, 64)).toString('hex');
    return `${salt}:${derived}`;
  }

  private async verifyPasscodeHash(passcode: string, stored: string): Promise<boolean> {
    const [salt, expectedHex] = stored.split(':');
    if (!salt || !expectedHex) return false;
    const derived = await scryptAsync(passcode, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  }

  public isEnvPasscodeConfigured(): boolean {
    return Boolean(process.env.OPERATOR_PASSCODE && process.env.OPERATOR_PASSCODE.trim().length > 0);
  }

  public isLocalCredentialClaimed(): boolean {
    return Boolean(this.getConfig('operator_passcode_hash'));
  }

  public async bootstrapOperator(passcode: string, label: string): Promise<string> {
    if (this.isEnvPasscodeConfigured()) {
      throw new Error('Operator passcode is configured via OPERATOR_PASSCODE environment variable');
    }
    if (passcode.length < 8) {
      throw new Error('Operator passcode must be at least 8 characters.');
    }
    const hash = await this.hashPasscode(passcode);
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      if (this.isLocalCredentialClaimed()) {
        this.db.exec('ROLLBACK;');
        throw new Error('Operator credentials have already been claimed; please sign in');
      }
      this.setConfig('operator_passcode_hash', hash);
      this.setConfig('operator_label', label);
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore if already rolled back
      }
      throw err;
    }
    const token = this.issueOperatorToken(label);
    this.logAudit({
      category: 'operator',
      severity: 'info',
      actor: label,
      summary: 'First-run operator credential claimed and secured with async scrypt',
      details: { method: 'bootstrap' },
    });
    return token;
  }

  public async authenticateOperator(
    passcode: string
  ): Promise<{ token: string; label: string } | null> {
    const envPass = process.env.OPERATOR_PASSCODE?.trim();
    if (envPass) {
      const a = Buffer.from(sha256Hex(passcode), 'utf8');
      const b = Buffer.from(sha256Hex(envPass), 'utf8');
      if (timingSafeEqual(a, b)) {
        const label = 'Configured Operator';
        return { token: this.issueOperatorToken(label), label };
      }
      return null;
    }

    const stored = this.getConfig('operator_passcode_hash');
    if (!stored) return null;
    if (!(await this.verifyPasscodeHash(passcode, stored))) return null;
    const label = this.getConfig('operator_label') ?? 'NEXORA Operator';
    return { token: this.issueOperatorToken(label), label };
  }

  private pruneExpiredSessions(now = Date.now()): void {
    for (const [token, session] of this.operatorSessions.entries()) {
      if (now - session.createdAt > OPERATOR_SESSION_TTL_MS) {
        this.operatorSessions.delete(token);
      }
    }
  }

  private issueOperatorToken(label: string): string {
    const now = Date.now();
    this.pruneExpiredSessions(now);
    while (this.operatorSessions.size >= MAX_OPERATOR_SESSIONS) {
      const oldestKey = this.operatorSessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.operatorSessions.delete(oldestKey);
    }
    const token = randomBytes(32).toString('base64url');
    this.operatorSessions.set(token, { label, createdAt: now });
    return token;
  }

  public validateOperatorToken(authHeader: string | undefined): { label: string } | null {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) return null;
    this.pruneExpiredSessions();
    const session = this.operatorSessions.get(token);
    if (!session) return null;
    return { label: session.label };
  }

  public revokeOperatorToken(authHeader: string | undefined): void {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return;
    const token = authHeader.slice('Bearer '.length).trim();
    this.operatorSessions.delete(token);
  }
}

export const nexoraDb = new NexoraDatabase();

export function createContributionHash(artifact: Omit<ContributionArtifact, 'contentHash' | 'signature' | 'signedByPublicKey'>): string {
  return computeContributionArtifactDigest(artifact);
}

export type { DiscoveryResult };
