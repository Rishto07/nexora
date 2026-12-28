import type {
  AgentProfile,
  AttackRunResult,
  AuditEvent,
  DiscoveryResult,
  NetworkControlState,
  OperatorAuthStatus,
  OwnerRecord,
  ProcurementRequirements,
  ProofOfCollaborationReceipt,
  ReceiptVerificationReport,
  ReputationEvent,
  SupplierCostCalculation,
  SupplierQuotation,
  TaskRecord,
} from '../shared/types';

export interface AppStatePayload {
  network: NetworkControlState;
  operator: OperatorAuthStatus;
  owners: OwnerRecord[];
  agents: AgentProfile[];
  suppliers: SupplierQuotation[];
  defaultRequirements: ProcurementRequirements;
  tasks: TaskRecord[];
  receipts: ProofOfCollaborationReceipt[];
  reputationEvents: ReputationEvent[];
  attackRuns: AttackRunResult[];
  latestAttacks: Record<string, AttackRunResult | null>;
  auditEvents: AuditEvent[];
}

export function createApiClient(getOperatorToken: () => string | null) {
  async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
    const token = getOperatorToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) ?? {}),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(url, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`
      );
    }
    return data as T;
  }

  return {
    getState: () => request<AppStatePayload>('/api/state'),
    bootstrapOperator: (passcode: string, label: string) =>
      request<{ token: string; label: string }>('/api/auth/operator/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ passcode, label }),
      }),
    loginOperator: (passcode: string) =>
      request<{ token: string; label: string }>('/api/auth/operator/login', {
        method: 'POST',
        body: JSON.stringify({ passcode }),
      }),
    logoutOperator: () =>
      request<{ ok: boolean }>('/api/auth/operator/logout', { method: 'POST' }),
    updateAgentStatus: (id: string, status: 'active' | 'suspended' | 'revoked', reason: string) =>
      request<{ agent: AgentProfile; network: NetworkControlState }>(
        `/api/agents/${encodeURIComponent(id)}/status`,
        { method: 'POST', body: JSON.stringify({ status, reason }) }
      ),
    queryDiscovery: (body: {
      requestorAgentId: string;
      requiredCapabilities: string[];
      requiredScopes: string[];
      taskCategory?: string;
      requireOwnerIndependenceFrom?: string[];
      minimumReputation?: number;
    }) =>
      request<DiscoveryResult>('/api/discovery/query', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    calculateProcurement: (
      requirements: ProcurementRequirements,
      suppliers: SupplierQuotation[]
    ) =>
      request<{
        calculations: SupplierCostCalculation[];
        recommendedSupplier: SupplierCostCalculation | null;
      }>('/api/procurement/calculate', {
        method: 'POST',
        body: JSON.stringify({ requirements, suppliers }),
      }),
    saveSuppliers: (suppliers: SupplierQuotation[]) =>
      request<{ suppliers: SupplierQuotation[] }>('/api/suppliers', {
        method: 'PUT',
        body: JSON.stringify({ suppliers }),
      }),
    resetSuppliers: () =>
      request<{
        suppliers: SupplierQuotation[];
        defaultRequirements: ProcurementRequirements;
      }>('/api/suppliers/reset', { method: 'POST' }),
    runTask: (
      requirements: ProcurementRequirements,
      suppliers: SupplierQuotation[],
      executionMode?: 'LIVE_GEMINI' | 'DETERMINISTIC_DEMO'
    ) =>
      request<{ task: TaskRecord }>('/api/tasks/run', {
        method: 'POST',
        body: JSON.stringify({ requirements, suppliers, executionMode }),
      }),
    cancelTask: (id: string, reason: string) =>
      request<{ cancelled: boolean; task: TaskRecord | null; network: NetworkControlState }>(
        `/api/tasks/${encodeURIComponent(id)}/cancel`,
        { method: 'POST', body: JSON.stringify({ reason }) }
      ),
    verifyReceipt: (receipt: ProofOfCollaborationReceipt) =>
      request<ReceiptVerificationReport>('/api/receipts/verify', {
        method: 'POST',
        body: JSON.stringify({ receipt }),
      }),
    runAttack: (key: 'impostor' | 'phantom_swarm' | 'false_prophet' | 'all') =>
      request<{
        result?: AttackRunResult;
        results?: AttackRunResult[];
        agents: AgentProfile[];
        reputationEvents: ReputationEvent[];
        latest: Record<string, AttackRunResult | null>;
      }>(`/api/attacks/${key}/run`, { method: 'POST' }),
    emergencyStop: (reason: string) =>
      request<{ network: NetworkControlState; cancelledTaskIds: string[] }>(
        '/api/operator/emergency-stop',
        { method: 'POST', body: JSON.stringify({ reason }) }
      ),
    pauseNetwork: (reason: string) =>
      request<{ network: NetworkControlState }>('/api/operator/pause', {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }),
    resumeNetwork: () =>
      request<{ network: NetworkControlState }>('/api/operator/resume', { method: 'POST' }),
  };
}
