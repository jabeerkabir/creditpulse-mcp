import { formatUsd } from './creditEngine';
import {
  checkConnectedExposure,
  draftAndPostCreditMemo,
  routeCommitteeException,
  underwriteFacilityByKey
} from './service';

export interface RovoActionPayload {
  [key: string]: unknown;
  inputs?: Record<string, unknown>;
  context?: {
    accountId?: string;
    jira?: {
      issueKey?: string;
      projectKey?: string;
    };
    issueKey?: string;
    projectKey?: string;
  };
}

function readStringInput(payload: RovoActionPayload | undefined, key: string): string | undefined {
  if (!payload) return undefined;
  const direct = payload[key];
  if (typeof direct === 'string' && direct.trim().length > 0) {
    return direct.trim();
  }
  const nested = payload.inputs?.[key];
  if (typeof nested === 'string' && nested.trim().length > 0) {
    return nested.trim();
  }
  return undefined;
}

function resolveIssueKey(payload: RovoActionPayload | undefined): string | undefined {
  return (
    readStringInput(payload, 'issueKey') ||
    payload?.context?.jira?.issueKey ||
    payload?.context?.issueKey
  );
}

function resolveProjectKey(payload: RovoActionPayload | undefined): string | undefined {
  return (
    readStringInput(payload, 'projectKey') ||
    payload?.context?.jira?.projectKey ||
    payload?.context?.projectKey
  );
}

/**
 * Rovo Agent + Atlassian MCP Action #1: underwrite-facility (GET)
 */
export async function actionUnderwriteFacility(payload: RovoActionPayload) {
  const issueKey = resolveIssueKey(payload);
  if (!issueKey) {
    return {
      success: false,
      error: 'Missing required input "issueKey" (e.g., CRED-2).'
    };
  }

  const result = await underwriteFacilityByKey(issueKey, { asUser: true });
  if (!result.decision) {
    return {
      success: false,
      issueKey,
      error: result.error || `Unable to underwrite issue ${issueKey}.`
    };
  }

  const d = result.decision;
  return {
    success: true,
    issueKey: d.issueKey,
    borrowerName: d.borrowerName,
    uboId: d.uboId,
    sector: d.sector,
    requestedFacilityUsd: d.requestedFacilityUsd,
    score: d.score,
    verdict: d.verdict,
    driftStatus: d.driftStatus,
    metrics: {
      dscr: d.dscr,
      ltvPct: d.ltvPct,
      existingUboExposureUsd: d.existingUboExposureUsd,
      totalUboExposureUsd: d.totalUboExposureUsd,
      uboLimitUsd: d.policySnapshot.max_connected_obligor_usd,
      totalSectorExposureUsd: d.totalSectorExposureUsd,
      sectorLimitUsd: d.policySnapshot.max_sector_exposure_usd,
      kybAgeDays: d.kybAgeDays
    },
    covenants: d.covenants.map((c) => ({
      control: c.label,
      passed: c.passed,
      actual: c.actualDisplay,
      limit: c.limitDisplay,
      breachUsd: c.breachUsd ?? 0,
      remediation: c.remediation
    })),
    connectedPeers: d.connectedPeers.map((p) => ({
      issueKey: p.issueKey,
      borrowerName: p.borrowerName,
      facilityUsd: p.facilityUsd,
      status: p.facilityStatus
    })),
    counterTerms: d.counterTerms,
    contextSource: d.contextSource,
    twgNodeCount: d.twgNodeCount,
    memoSha256: d.memoSha256,
    evaluatedAt: d.evaluatedAt
  };
}

/**
 * Rovo Agent + Atlassian MCP Action #2: check-connected-exposure (GET)
 */
export async function actionCheckConnectedExposure(payload: RovoActionPayload) {
  const uboId = readStringInput(payload, 'uboId');
  const sector = readStringInput(payload, 'sector');
  const projectKey = resolveProjectKey(payload);

  const summary = await checkConnectedExposure({
    uboId,
    sector,
    projectKey,
    asUser: true
  });

  return {
    success: true,
    contextSource: summary.contextSource,
    twgNodeCount: summary.twgNodeCount,
    totalPortfolioUsd: summary.totalPortfolioUsd,
    policyLimits: {
      maxConnectedObligorUsd: summary.policy.max_connected_obligor_usd,
      maxSectorExposureUsd: summary.policy.max_sector_exposure_usd,
      minDscr: summary.policy.min_dscr,
      maxLtvPct: summary.policy.max_ltv_pct
    },
    uboConcentrations: summary.uboConcentrations.map((u) => ({
      uboId: u.uboId,
      totalExposureUsd: u.totalExposureUsd,
      totalExposureFormatted: formatUsd(u.totalExposureUsd),
      limitUsd: u.limitUsd,
      utilizationPct: u.utilizationPct,
      breached: u.breached,
      breachUsd: u.breachUsd,
      facilities: u.facilities.map((f) => ({
        issueKey: f.issueKey,
        borrowerName: f.borrowerName,
        facilityUsd: f.facilityUsd,
        status: f.facilityStatus
      }))
    })),
    sectorConcentrations: summary.sectorConcentrations.map((s) => ({
      sector: s.sector,
      totalExposureUsd: s.totalExposureUsd,
      limitUsd: s.limitUsd,
      utilizationPct: s.utilizationPct,
      breached: s.breached,
      breachUsd: s.breachUsd
    }))
  };
}

/**
 * Rovo Agent + Atlassian MCP Action #3: draft-credit-memo (CREATE)
 */
export async function actionDraftCreditMemo(payload: RovoActionPayload) {
  const issueKey = resolveIssueKey(payload);
  if (!issueKey) {
    return {
      success: false,
      error: 'Missing required input "issueKey" (e.g., CRED-2).'
    };
  }

  const res = await draftAndPostCreditMemo(issueKey, true);
  if (!res.decision) {
    return {
      success: false,
      issueKey,
      error: res.error || `Unable to draft credit memo for ${issueKey}.`
    };
  }

  return {
    success: true,
    issueKey: res.decision.issueKey,
    verdict: res.decision.verdict,
    score: res.decision.score,
    memoSha256: res.decision.memoSha256,
    commentPostedToJira: res.commentPosted,
    contextSource: res.decision.contextSource,
    creditMemoMarkdown: res.decision.creditMemoMarkdown
  };
}

/**
 * Rovo Agent + Atlassian MCP Action #4: route-committee-exception (CREATE)
 */
export async function actionRouteCommitteeException(payload: RovoActionPayload) {
  const issueKey = resolveIssueKey(payload);
  const rationale =
    readStringInput(payload, 'rationale') ||
    'Escalated via CreditPulse MCP for Credit Committee exception ruling.';

  if (!issueKey) {
    return {
      success: false,
      error: 'Missing required input "issueKey" (e.g., CRED-2).'
    };
  }

  const res = await routeCommitteeException(issueKey, rationale, true);
  if (!res.exceptionIssueKey || !res.decision) {
    return {
      success: false,
      issueKey,
      error: res.error || `Unable to create Credit Committee Exception for ${issueKey}.`
    };
  }

  return {
    success: true,
    parentIssueKey: res.decision.issueKey,
    exceptionIssueKey: res.exceptionIssueKey,
    verdict: res.decision.verdict,
    recommendedCounterTerms: res.decision.counterTerms,
    contextSource: res.decision.contextSource
  };
}
