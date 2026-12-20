import Resolver from '@forge/resolver';
import {
  applySafeCounterTerms,
  checkConnectedExposure,
  draftAndPostCreditMemo,
  getPortfolioOverview,
  routeCommitteeException,
  underwriteFacilityByKey,
  updatePolicyAndCheckDrift
} from './service';
import { seedCommercialBankingPortfolio, seedStressTestFacilities } from './seeder';
import { DEFAULT_CREDIT_POLICY, validatePolicyInput } from './creditEngine';
import { getActivePolicy, getDecisionRecord } from './storage';
import type { CreditPolicy } from './types';

export {
  actionCheckConnectedExposure,
  actionDraftCreditMemo,
  actionRouteCommitteeException,
  actionUnderwriteFacility
} from './actions';
export {
  onConfluencePageUpdated,
  onJiraIssueUpdated,
  workflowValidator
} from './triggers';

const resolver = new Resolver();

function extractProjectKey(context: Record<string, unknown> | undefined): string | undefined {
  const ext = context?.extension as
    | { project?: { key?: string }; issue?: { key?: string } }
    | undefined;
  if (ext?.project?.key) return ext.project.key;
  if (ext?.issue?.key && ext.issue.key.includes('-')) {
    return ext.issue.key.split('-')[0];
  }
  return undefined;
}

function extractIssueKey(
  payload: Record<string, unknown> | undefined,
  context: Record<string, unknown> | undefined
): string | undefined {
  if (typeof payload?.issueKey === 'string' && payload.issueKey.trim()) {
    return payload.issueKey.trim();
  }
  const ext = context?.extension as { issue?: { key?: string } } | undefined;
  return ext?.issue?.key;
}

resolver.define('getIssueUnderwriting', async ({ payload, context }) => {
  const issueKey = extractIssueKey(
    payload as Record<string, unknown>,
    context as Record<string, unknown>
  );
  const projectKey = extractProjectKey(context as Record<string, unknown>);
  if (!issueKey) {
    return { decision: null, projectKey, error: 'No Jira issue key in context.' };
  }

  // Deduplicate simultaneous startup calls between issueContext and issuePanel (15s fresh window)
  const cached = await getDecisionRecord(issueKey);
  if (cached?.evaluatedAt) {
    const ageMs = Date.now() - Date.parse(cached.evaluatedAt);
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 15_000) {
      return { decision: cached, projectKey };
    }
  }

  const live = await underwriteFacilityByKey(issueKey, { asUser: true });
  if (live.decision) {
    return { decision: live.decision, projectKey };
  }

  return {
    decision: cached,
    projectKey,
    error: cached ? undefined : live.error
  };
});

resolver.define('getIssueContextBadge', async ({ payload, context }) => {
  const issueKey = extractIssueKey(
    payload as Record<string, unknown>,
    context as Record<string, unknown>
  );
  if (!issueKey) {
    return { decision: null };
  }
  const cached = await getDecisionRecord(issueKey);
  if (cached) {
    return { decision: cached };
  }
  const live = await underwriteFacilityByKey(issueKey, { asUser: true });
  return { decision: live.decision };
});

resolver.define('reunderwriteIssue', async ({ payload, context }) => {
  const issueKey = extractIssueKey(
    payload as Record<string, unknown>,
    context as Record<string, unknown>
  );
  if (!issueKey) {
    return { decision: null, error: 'Missing issueKey.' };
  }
  return underwriteFacilityByKey(issueKey, { asUser: true });
});

resolver.define('applySafeCounterTerms', async ({ payload, context }) => {
  const issueKey = extractIssueKey(
    payload as Record<string, unknown>,
    context as Record<string, unknown>
  );
  if (!issueKey) {
    return { decision: null, error: 'Missing issueKey.' };
  }
  return applySafeCounterTerms(issueKey, true);
});

resolver.define('routeException', async ({ payload, context }) => {
  const p = (payload || {}) as Record<string, unknown>;
  const issueKey = extractIssueKey(p, context as Record<string, unknown>);
  const rationale =
    typeof p.rationale === 'string' && p.rationale.trim()
      ? p.rationale.trim()
      : 'Escalated from CreditPulse Underwriting War Room for Credit Committee review.';
  if (!issueKey) {
    return { exceptionIssueKey: null, decision: null, error: 'Missing issueKey.' };
  }
  return routeCommitteeException(issueKey, rationale, true);
});

resolver.define('generateCreditMemo', async ({ payload, context }) => {
  const issueKey = extractIssueKey(
    payload as Record<string, unknown>,
    context as Record<string, unknown>
  );
  if (!issueKey) {
    return { decision: null, commentPosted: false, error: 'Missing issueKey.' };
  }
  return draftAndPostCreditMemo(issueKey, true);
});

resolver.define('seedPortfolio', async ({ payload, context }) => {
  const p = (payload || {}) as Record<string, unknown>;
  const projectKey =
    (typeof p.projectKey === 'string' && p.projectKey.trim()) ||
    extractProjectKey(context as Record<string, unknown>);
  if (!projectKey) {
    return {
      success: false,
      message: 'Could not determine active Jira project key from context.'
    };
  }
  return seedCommercialBankingPortfolio(projectKey);
});

resolver.define('seedStressTest', async ({ payload, context }) => {
  const p = (payload || {}) as Record<string, unknown>;
  const projectKey =
    (typeof p.projectKey === 'string' && p.projectKey.trim()) ||
    extractProjectKey(context as Record<string, unknown>);
  if (!projectKey) {
    return {
      success: false,
      message: 'Could not determine active Jira project key from context.'
    };
  }
  return seedStressTestFacilities(projectKey);
});

resolver.define('getPortfolioOverview', async ({ payload, context }) => {
  const p = (payload || {}) as Record<string, unknown>;
  const projectKey =
    (typeof p.projectKey === 'string' && p.projectKey.trim()) ||
    extractProjectKey(context as Record<string, unknown>);
  return getPortfolioOverview(projectKey, true);
});

resolver.define('getPolicy', async () => {
  return getActivePolicy();
});

resolver.define('updatePolicy', async ({ payload }) => {
  const raw = (payload || {}) as {
    min_dscr?: number | string;
    max_ltv_pct?: number | string;
    max_connected_obligor_usd?: number | string;
    max_sector_exposure_usd?: number | string;
    kyb_max_age_days?: number | string;
    four_eyes_required?: boolean;
  };
  const validation = validatePolicyInput({
    min_dscr: raw.min_dscr ?? DEFAULT_CREDIT_POLICY.min_dscr,
    max_ltv_pct: raw.max_ltv_pct ?? DEFAULT_CREDIT_POLICY.max_ltv_pct,
    max_connected_obligor_usd:
      raw.max_connected_obligor_usd ?? DEFAULT_CREDIT_POLICY.max_connected_obligor_usd,
    max_sector_exposure_usd:
      raw.max_sector_exposure_usd ?? DEFAULT_CREDIT_POLICY.max_sector_exposure_usd,
    kyb_max_age_days: raw.kyb_max_age_days ?? DEFAULT_CREDIT_POLICY.kyb_max_age_days,
    four_eyes_required: raw.four_eyes_required ?? DEFAULT_CREDIT_POLICY.four_eyes_required
  });
  if (!validation.valid || !validation.sanitized) {
    return {
      success: false,
      validationErrors: validation.errors,
      evaluatedCount: 0,
      driftAlerts: []
    };
  }
  const result = await updatePolicyAndCheckDrift(validation.sanitized, true);
  return { success: true, ...result };
});

resolver.define('resetPolicy', async () => {
  const result = await updatePolicyAndCheckDrift(
    {
      min_dscr: DEFAULT_CREDIT_POLICY.min_dscr,
      max_ltv_pct: DEFAULT_CREDIT_POLICY.max_ltv_pct,
      max_connected_obligor_usd: DEFAULT_CREDIT_POLICY.max_connected_obligor_usd,
      max_sector_exposure_usd: DEFAULT_CREDIT_POLICY.max_sector_exposure_usd,
      kyb_max_age_days: DEFAULT_CREDIT_POLICY.kyb_max_age_days,
      four_eyes_required: DEFAULT_CREDIT_POLICY.four_eyes_required
    },
    true
  );
  return { success: true, ...result };
});

resolver.define('checkExposure', async ({ payload, context }) => {
  const p = (payload || {}) as Record<string, unknown>;
  const projectKey =
    (typeof p.projectKey === 'string' && p.projectKey.trim()) ||
    extractProjectKey(context as Record<string, unknown>);
  return checkConnectedExposure({
    uboId: typeof p.uboId === 'string' ? p.uboId : undefined,
    sector: typeof p.sector === 'string' ? p.sector : undefined,
    projectKey,
    asUser: true
  });
});

export const handler = resolver.getDefinitions();
