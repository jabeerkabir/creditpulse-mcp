import { fetchConfluencePage } from './atlassianClient';
import { evaluateWorkflowGate, parsePolicyFromConfluenceText } from './creditEngine';
import {
  reevaluateTrackedFacilitiesForDrift,
  underwriteFacilityByKey
} from './service';
import { getActivePolicy, getDecisionRecord, saveActivePolicy } from './storage';
import type { WorkflowValidatorResult } from './types';

export interface WorkflowValidatorEvent {
  issue?: {
    id?: string;
    key?: string;
  };
  transition?: {
    from?: { name?: string };
    to?: { name?: string };
  };
}

/**
 * jira:workflowValidator handler.
 * Reads latest underwriting decision from Forge KVS (or evaluates on demand),
 * physically blocking approval transitions whenever verdict === COMMITTEE_BLOCKED
 * or driftStatus === POLICY_DRIFT_HOLD.
 */
export async function workflowValidator(
  event: WorkflowValidatorEvent
): Promise<WorkflowValidatorResult> {
  const issueKey = event?.issue?.key;
  if (!issueKey) {
    return { result: true };
  }

  let record = await getDecisionRecord(issueKey);
  if (!record) {
    const evaluated = await underwriteFacilityByKey(issueKey, { asUser: false });
    record = evaluated.decision;
  }

  return evaluateWorkflowGate(record);
}

export interface JiraIssueUpdatedEvent {
  issue?: {
    id?: string;
    key?: string;
    fields?: {
      project?: { key?: string };
      labels?: string[];
    };
  };
}

/**
 * avi:jira:updated:issue trigger.
 * Re-underwrites modified credit tickets and checks peer facilities sharing the same
 * UBO/sector for POLICY_DRIFT_HOLD regressions.
 */
export async function onJiraIssueUpdated(event: JiraIssueUpdatedEvent): Promise<{
  processed: boolean;
  issueKey?: string;
  driftAlertsCount: number;
}> {
  const issueKey = event?.issue?.key;
  if (!issueKey) {
    return { processed: false, driftAlertsCount: 0 };
  }

  const primary = await underwriteFacilityByKey(issueKey, {
    asUser: false,
    triggerSource: 'jira_issue_updated'
  });

  if (!primary.decision) {
    return { processed: false, issueKey, driftAlertsCount: 0 };
  }

  const peerSweep = await reevaluateTrackedFacilitiesForDrift({
    triggerSource: 'jira_issue_updated',
    asUser: false
  });

  return {
    processed: true,
    issueKey,
    driftAlertsCount: (primary.driftAlert ? 1 : 0) + peerSweep.driftAlerts.length
  };
}

export interface ConfluencePageUpdatedEvent {
  content?: {
    id?: string | number;
    title?: string;
  };
}

/**
 * avi:confluence:updated:page trigger.
 * Parses updated Credit Policy limits from Confluence via REST v2, persists them to Forge KVS,
 * and immediately flags any previously cleared open facilities that now breach the tightened caps.
 */
export async function onConfluencePageUpdated(
  event: ConfluencePageUpdatedEvent
): Promise<{
  processed: boolean;
  pageId?: string;
  evaluatedCount: number;
  driftAlertsCount: number;
}> {
  const pageId = event?.content?.id ? String(event.content.id) : undefined;
  const pageTitle = event?.content?.title || '';
  if (!pageId) {
    return { processed: false, evaluatedCount: 0, driftAlertsCount: 0 };
  }

  const currentPolicy = await getActivePolicy();
  const isTrackedPolicyPage =
    (currentPolicy.confluencePageId && currentPolicy.confluencePageId === pageId) ||
    /creditpulse|credit\s+risk\s+policy/i.test(pageTitle);

  if (!isTrackedPolicyPage) {
    return { processed: false, pageId, evaluatedCount: 0, driftAlertsCount: 0 };
  }

  const page = await fetchConfluencePage(pageId, false);
  const bodyHtml = page?.body?.storage?.value;
  if (!bodyHtml) {
    return { processed: false, pageId, evaluatedCount: 0, driftAlertsCount: 0 };
  }

  const nextPolicy = parsePolicyFromConfluenceText(bodyHtml, currentPolicy, {
    pageId,
    pageTitle: page.title || pageTitle
  });
  await saveActivePolicy(nextPolicy);

  const sweep = await reevaluateTrackedFacilitiesForDrift({
    triggerSource: 'confluence_policy_updated',
    policyOverride: nextPolicy,
    asUser: false
  });

  return {
    processed: true,
    pageId,
    evaluatedCount: sweep.evaluatedCount,
    driftAlertsCount: sweep.driftAlerts.length
  };
}
