import { kvs } from '@forge/kvs';
import { DEFAULT_CREDIT_POLICY } from './creditEngine';
import type { CreditPolicy, DecisionRecord, DriftAlert } from './types';

const POLICY_KEY = 'policy:active';
const INDEX_KEY = 'portfolio:index';
const DRIFT_ALERTS_KEY = 'drift:alerts';
const DECISION_PREFIX = 'decision:';

export function decisionKey(issueKey: string): string {
  return `${DECISION_PREFIX}${issueKey.toUpperCase()}`;
}

export async function getActivePolicy(): Promise<CreditPolicy> {
  const stored = await kvs.get<CreditPolicy>(POLICY_KEY);
  if (!stored) {
    return { ...DEFAULT_CREDIT_POLICY };
  }
  return {
    ...DEFAULT_CREDIT_POLICY,
    ...stored
  };
}

export async function saveActivePolicy(policy: CreditPolicy): Promise<CreditPolicy> {
  const normalized: CreditPolicy = {
    ...DEFAULT_CREDIT_POLICY,
    ...policy,
    updatedAt: policy.updatedAt || new Date().toISOString()
  };
  await kvs.set(POLICY_KEY, normalized);
  return normalized;
}

export async function getDecisionRecord(issueKey: string): Promise<DecisionRecord | null> {
  const stored = await kvs.get<DecisionRecord>(decisionKey(issueKey));
  return stored ?? null;
}

export async function saveDecisionRecord(record: DecisionRecord): Promise<DecisionRecord> {
  const normalizedKey = record.issueKey.toUpperCase();
  const next: DecisionRecord = { ...record, issueKey: normalizedKey };
  await kvs.set(decisionKey(normalizedKey), next);
  await registerTrackedIssueKey(normalizedKey);
  return next;
}

export async function getTrackedIssueKeys(): Promise<string[]> {
  const keys = await kvs.get<string[]>(INDEX_KEY);
  return Array.isArray(keys) ? keys : [];
}

export async function registerTrackedIssueKey(issueKey: string): Promise<string[]> {
  const normalized = issueKey.toUpperCase();
  const existing = await getTrackedIssueKeys();
  if (existing.includes(normalized)) {
    return existing;
  }
  const updated = [normalized, ...existing].slice(0, 200);
  await kvs.set(INDEX_KEY, updated);
  return updated;
}

export async function getAllDecisionRecords(): Promise<DecisionRecord[]> {
  const keys = await getTrackedIssueKeys();
  const records = await Promise.all(keys.map((k) => getDecisionRecord(k)));
  return records
    .filter((r): r is DecisionRecord => r !== null)
    .sort((a, b) => (b.evaluatedAt || '').localeCompare(a.evaluatedAt || ''));
}

export async function getDriftAlerts(): Promise<DriftAlert[]> {
  const alerts = await kvs.get<DriftAlert[]>(DRIFT_ALERTS_KEY);
  return Array.isArray(alerts) ? alerts : [];
}

export async function appendDriftAlert(alert: DriftAlert): Promise<DriftAlert[]> {
  const existing = await getDriftAlerts();
  const next = [alert, ...existing].slice(0, 50);
  await kvs.set(DRIFT_ALERTS_KEY, next);
  return next;
}
