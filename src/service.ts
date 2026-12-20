import {
  addJiraComment,
  createJiraIssue,
  fetchConfluencePage,
  fetchJiraIssue,
  getCurrentUserAccountId,
  linkJiraIssues,
  resolveProjectIssueTypes,
  searchJiraIssues,
  updateJiraIssueDescription,
  type JiraIssueRaw
} from './atlassianClient';
import {
  DEFAULT_CREDIT_POLICY,
  adfToPlainText,
  detectPolicyDrift,
  evaluateFacility,
  formatUsd,
  isActiveExposureStatus,
  parseCreditFieldsFromText,
  parsePolicyFromConfluenceText
} from './creditEngine';
import {
  appendDriftAlert,
  getActivePolicy,
  getAllDecisionRecords,
  getDecisionRecord,
  getDriftAlerts,
  saveActivePolicy,
  saveDecisionRecord
} from './storage';
import { fetchTeamworkGraphExposure } from './twg';
import type {
  ContextSource,
  CreditPolicy,
  DecisionRecord,
  DriftAlert,
  ExposureSummary,
  FacilityInput,
  PeerFacility,
  PortfolioOverview
} from './types';

function issueToFacility(issue: JiraIssueRaw): FacilityInput | null {
  return parseCreditFieldsFromText({
    issueKey: issue.key,
    projectKey: issue.fields.project?.key,
    summary: issue.fields.summary,
    description: issue.fields.description,
    jiraStatus: issue.fields.status?.name,
    reporterAccountId: issue.fields.reporter?.accountId,
    assigneeAccountId: issue.fields.assignee?.accountId,
    isSubtask: Boolean(issue.fields.issuetype?.subtask),
    labels: issue.fields.labels
  });
}

function facilityToPeer(f: FacilityInput): PeerFacility {
  return {
    issueKey: f.issueKey,
    borrowerName: f.borrowerName,
    uboId: f.uboId,
    sector: f.sector,
    facilityUsd: f.requestedFacilityUsd,
    facilityStatus: f.facilityStatus,
    jiraStatus: f.jiraStatus
  };
}

/**
 * Loads live Credit Policy: checks linked Confluence page via Confluence REST v2
 * when configured, falling back cleanly to Forge KVS / defaults.
 */
export async function resolveLiveCreditPolicy(asUser = true): Promise<CreditPolicy> {
  const stored = await getActivePolicy();
  if (stored.confluencePageId) {
    const page = await fetchConfluencePage(stored.confluencePageId, asUser);
    const bodyHtml = page?.body?.storage?.value;
    if (bodyHtml) {
      const parsed = parsePolicyFromConfluenceText(bodyHtml, stored, {
        pageId: page.id,
        pageTitle: page.title
      });
      await saveActivePolicy(parsed);
      return parsed;
    }
  }
  return stored;
}

/**
 * Discovers portfolio facilities using Teamwork Graph (`api.asUser().requestTeamworkGraph`)
 * with automatic fallback to Jira REST v3 enhanced search (`/rest/api/3/search/jql`).
 */
export async function collectPortfolioContext(options?: {
  projectKey?: string;
  asUser?: boolean;
}): Promise<{
  facilities: FacilityInput[];
  peers: PeerFacility[];
  contextSource: ContextSource;
  twgNodeCount: number;
}> {
  const asUser = options?.asUser ?? true;
  let contextSource: ContextSource = 'rest_fallback';
  let twgNodeCount = 0;
  const discoveredIssueKeys = new Set<string>();

  if (asUser) {
    const accountId = await getCurrentUserAccountId();
    const twg = await fetchTeamworkGraphExposure(accountId);
    contextSource = twg.contextSource;
    twgNodeCount = twg.nodeCount;
    for (const item of twg.workItems) {
      if (item.key) {
        discoveredIssueKeys.add(item.key.toUpperCase());
      }
    }
  }

  // Query Jira Enhanced Search for project or credit-labeled issues to hydrate complete structured fields
  const jql = options?.projectKey
    ? `project = "${options.projectKey}" ORDER BY updated DESC`
    : 'labels = "creditpulse" OR text ~ "UBO_ID" ORDER BY updated DESC';

  const jiraIssues = await searchJiraIssues(jql, { maxResults: 50, asUser });
  const issueMap = new Map<string, JiraIssueRaw>();
  for (const issue of jiraIssues) {
    issueMap.set(issue.key.toUpperCase(), issue);
  }

  // Hydrate any TWG-discovered issues not already returned in project search
  const missingTwgKeys = Array.from(discoveredIssueKeys).filter((k) => !issueMap.has(k));
  if (missingTwgKeys.length > 0) {
    const hydrated = await Promise.all(
      missingTwgKeys.slice(0, 15).map((key) => fetchJiraIssue(key, asUser))
    );
    for (const issue of hydrated) {
      if (issue) {
        issueMap.set(issue.key.toUpperCase(), issue);
      }
    }
  }

  const facilities: FacilityInput[] = [];
  for (const issue of issueMap.values()) {
    const parsed = issueToFacility(issue);
    if (parsed) {
      facilities.push(parsed);
    }
  }

  return {
    facilities,
    peers: facilities.map(facilityToPeer),
    contextSource,
    twgNodeCount
  };
}

export async function underwriteFacilityByKey(
  issueKey: string,
  options?: {
    asUser?: boolean;
    triggerSource?: DriftAlert['triggerSource'];
    policyOverride?: CreditPolicy;
  }
): Promise<{
  decision: DecisionRecord | null;
  facility: FacilityInput | null;
  driftAlert: DriftAlert | null;
  error?: string;
}> {
  const asUser = options?.asUser ?? true;
  const issue = await fetchJiraIssue(issueKey, asUser);
  if (!issue) {
    return {
      decision: null,
      facility: null,
      driftAlert: null,
      error: `Jira issue ${issueKey} could not be fetched.`
    };
  }

  const facility = issueToFacility(issue);
  if (!facility) {
    return {
      decision: null,
      facility: null,
      driftAlert: null,
      error: `Issue ${issueKey} does not contain structured CreditPulse underwriting fields (UBO_ID / Requested Facility USD).`
    };
  }

  const policy = options?.policyOverride ?? (await resolveLiveCreditPolicy(asUser));
  const portfolio = await collectPortfolioContext({
    projectKey: facility.projectKey,
    asUser
  });

  const evaluation = evaluateFacility(facility, portfolio.peers, policy, {
    contextSource: portfolio.contextSource,
    twgNodeCount: portfolio.twgNodeCount
  });

  const previous = await getDecisionRecord(facility.issueKey);
  const { record, driftAlert } = options?.triggerSource
    ? detectPolicyDrift(previous, evaluation, options.triggerSource)
    : {
        record: {
          ...evaluation,
          driftStatus:
            previous?.driftStatus === 'POLICY_DRIFT_HOLD' &&
            evaluation.verdict !== 'CLEARED_FOR_APPROVAL'
              ? ('POLICY_DRIFT_HOLD' as const)
              : ('NONE' as const),
          driftReason:
            previous?.driftStatus === 'POLICY_DRIFT_HOLD' &&
            evaluation.verdict !== 'CLEARED_FOR_APPROVAL'
              ? previous.driftReason
              : undefined,
          driftDetectedAt:
            previous?.driftStatus === 'POLICY_DRIFT_HOLD' &&
            evaluation.verdict !== 'CLEARED_FOR_APPROVAL'
              ? previous.driftDetectedAt
              : undefined,
          exceptionIssueKey: previous?.exceptionIssueKey,
          memoPostedAt: previous?.memoPostedAt
        },
        driftAlert: null
      };

  const saved = await saveDecisionRecord(record);
  if (driftAlert) {
    await appendDriftAlert(driftAlert);
  }

  console.info(
    JSON.stringify({
      event: 'CREDITPULSE_UNDERWRITE',
      issueKey: saved.issueKey,
      verdict: saved.verdict,
      driftStatus: saved.driftStatus,
      score: saved.score,
      totalUboExposureUsd: saved.totalUboExposureUsd,
      contextSource: saved.contextSource,
      twgNodeCount: saved.twgNodeCount
    })
  );

  return {
    decision: saved,
    facility,
    driftAlert
  };
}

export async function checkConnectedExposure(params: {
  uboId?: string;
  sector?: string;
  projectKey?: string;
  asUser?: boolean;
}): Promise<ExposureSummary> {
  const asUser = params.asUser ?? true;
  const policy = await resolveLiveCreditPolicy(asUser);
  const portfolio = await collectPortfolioContext({
    projectKey: params.projectKey,
    asUser
  });

  const filterUbo = params.uboId?.trim().toUpperCase();
  const filterSector = params.sector?.trim().toLowerCase();

  const uboMap = new Map<string, PeerFacility[]>();
  const sectorMap = new Map<string, PeerFacility[]>();

  for (const peer of portfolio.peers) {
    if (peer.facilityStatus === 'Closed' || peer.facilityStatus === 'Declined') {
      continue;
    }
    const uKey = peer.uboId.trim().toUpperCase();
    if (!filterUbo || uKey === filterUbo) {
      const list = uboMap.get(uKey) ?? [];
      list.push(peer);
      uboMap.set(uKey, list);
    }

    const sKey = peer.sector.trim();
    if (!filterSector || sKey.toLowerCase() === filterSector) {
      const list = sectorMap.get(sKey) ?? [];
      list.push(peer);
      sectorMap.set(sKey, list);
    }
  }

  const uboConcentrations = Array.from(uboMap.entries())
    .map(([uboId, facilities]) => {
      const totalExposureUsd = facilities.reduce((sum, f) => sum + f.facilityUsd, 0);
      const limitUsd = policy.max_connected_obligor_usd;
      const utilizationPct = limitUsd > 0 ? Math.round((totalExposureUsd / limitUsd) * 1000) / 10 : 0;
      const breachUsd = Math.max(0, totalExposureUsd - limitUsd);
      return {
        uboId,
        totalExposureUsd,
        limitUsd,
        utilizationPct,
        breached: breachUsd > 0,
        breachUsd,
        facilities
      };
    })
    .sort((a, b) => b.totalExposureUsd - a.totalExposureUsd);

  const sectorConcentrations = Array.from(sectorMap.entries())
    .map(([sector, facilities]) => {
      const totalExposureUsd = facilities.reduce((sum, f) => sum + f.facilityUsd, 0);
      const limitUsd = policy.max_sector_exposure_usd;
      const utilizationPct = limitUsd > 0 ? Math.round((totalExposureUsd / limitUsd) * 1000) / 10 : 0;
      const breachUsd = Math.max(0, totalExposureUsd - limitUsd);
      return {
        sector,
        totalExposureUsd,
        limitUsd,
        utilizationPct,
        breached: breachUsd > 0,
        breachUsd,
        facilities
      };
    })
    .sort((a, b) => b.totalExposureUsd - a.totalExposureUsd);

  const totalPortfolioUsd = portfolio.peers
    .filter((p) => p.facilityStatus !== 'Closed' && p.facilityStatus !== 'Declined')
    .reduce((sum, p) => sum + p.facilityUsd, 0);

  return {
    filterUboId: filterUbo,
    filterSector: params.sector,
    projectKey: params.projectKey,
    policy,
    contextSource: portfolio.contextSource,
    twgNodeCount: portfolio.twgNodeCount,
    uboConcentrations,
    sectorConcentrations,
    totalPortfolioUsd
  };
}

export async function draftAndPostCreditMemo(
  issueKey: string,
  asUser = true
): Promise<{
  decision: DecisionRecord | null;
  commentPosted: boolean;
  error?: string;
}> {
  const { decision, error } = await underwriteFacilityByKey(issueKey, { asUser });
  if (!decision) {
    return { decision: null, commentPosted: false, error };
  }

  const commentText = [
    `CreditPulse Committee Decision Memo (${decision.verdict} — Score ${decision.score}/100)`,
    `Borrower: ${decision.borrowerName} | UBO: ${decision.uboId} | Sector: ${decision.sector}`,
    `Facility: ${formatUsd(decision.requestedFacilityUsd)} | DSCR: ${decision.dscr.toFixed(2)}x | LTV: ${decision.ltvPct.toFixed(1)}%`,
    `Connected-UBO Exposure: ${formatUsd(decision.totalUboExposureUsd)} / ${formatUsd(decision.policySnapshot.max_connected_obligor_usd)}`,
    `Context Provenance: ${decision.contextSource} (TWG nodes: ${decision.twgNodeCount})`,
    decision.breachedCovenants.length > 0
      ? `Breaches: ${decision.breachedCovenants.join(' | ')}`
      : 'Breaches: None — All covenants passed.',
    `Counter-Terms: ${decision.counterTerms.summary}`,
    `Audit SHA-256: ${decision.memoSha256}`
  ].join('\n');

  const commentPosted = await addJiraComment(decision.issueKey, commentText, asUser);
  const updated = await saveDecisionRecord({
    ...decision,
    memoPostedAt: new Date().toISOString()
  });

  return { decision: updated, commentPosted };
}

export async function routeCommitteeException(
  issueKey: string,
  rationale: string,
  asUser = true
): Promise<{
  exceptionIssueKey: string | null;
  decision: DecisionRecord | null;
  error?: string;
}> {
  const { decision, facility, error } = await underwriteFacilityByKey(issueKey, { asUser });
  if (!decision || !facility || !facility.projectKey) {
    return {
      exceptionIssueKey: null,
      decision: null,
      error: error || `Could not resolve project context for ${issueKey}.`
    };
  }

  const issueTypes = await resolveProjectIssueTypes(facility.projectKey, asUser);
  const summary = `Credit Committee Exception — ${decision.borrowerName} (${decision.issueKey})`;
  const descriptionText = [
    `Parent Facility Ticket: ${decision.issueKey}`,
    `Borrower Entity: ${decision.borrowerName}`,
    `Parent UBO Reference: ${decision.uboId}`,
    `Underwriting Verdict: ${decision.verdict} (Score ${decision.score}/100)`,
    `Escalated Facility Size: ${formatUsd(decision.requestedFacilityUsd)}`,
    `Connected-UBO Total Exposure: ${formatUsd(decision.totalUboExposureUsd)} vs Limit ${formatUsd(decision.policySnapshot.max_connected_obligor_usd)}`,
    '',
    'Breached Covenants:',
    ...(decision.breachedCovenants.length > 0
      ? decision.breachedCovenants.map((b) => `- ${b}`)
      : ['- None (Manual Committee Escalation)']),
    '',
    `Pre-Calculated Safe Counter-Terms: ${decision.counterTerms.summary}`,
    `Max Compliant Ceiling: ${formatUsd(decision.counterTerms.maxCompliantFacilityUsd)}`,
    `Recommended Counter-Offer: ${formatUsd(decision.counterTerms.suggestedFacilityUsd)}`,
    '',
    `Underwriter Rationale: ${rationale || 'Escalated for Credit Committee review and limit exception ruling.'}`,
    `Decision Audit SHA-256: ${decision.memoSha256}`
  ].join('\n');

  let created: { id: string; key: string } | null = null;
  if (issueTypes.subtaskTypeId) {
    created = await createJiraIssue({
      projectKey: facility.projectKey,
      summary,
      descriptionText,
      issueTypeId: issueTypes.subtaskTypeId,
      parentKey: decision.issueKey,
      labels: ['creditpulse-exception'],
      asUser
    });
  }

  if (!created) {
    created = await createJiraIssue({
      projectKey: facility.projectKey,
      summary,
      descriptionText,
      issueTypeId: issueTypes.standardTypeId,
      issueTypeName: issueTypes.standardTypeName,
      labels: ['creditpulse-exception'],
      asUser
    });
    if (created) {
      await linkJiraIssues(decision.issueKey, created.key, asUser);
    }
  }

  if (!created) {
    return {
      exceptionIssueKey: null,
      decision,
      error: 'Failed to create Credit Committee Exception issue in Jira.'
    };
  }

  await addJiraComment(
    decision.issueKey,
    `CreditPulse routed Credit Committee Exception to ${created.key}.\nRecommended Counter-Terms: ${decision.counterTerms.summary}\nRationale: ${rationale}`,
    asUser
  );

  const updated = await saveDecisionRecord({
    ...decision,
    exceptionIssueKey: created.key
  });

  return {
    exceptionIssueKey: created.key,
    decision: updated
  };
}

/**
 * 1-Click Safe Counter-Terms Remediation:
 * Updates a blocked Jira credit ticket to compliant facility sizing (e.g., $850,000 for Vance Freight)
 * and assigns an independent Credit Approver Account ID, then immediately re-underwrites to CLEARED_FOR_APPROVAL (100/100).
 */
export async function applySafeCounterTerms(
  issueKey: string,
  asUser = true
): Promise<{
  decision: DecisionRecord | null;
  appliedFacilityUsd?: number;
  appliedApproverId?: string;
  error?: string;
}> {
  const currentIssue = await fetchJiraIssue(issueKey, asUser);
  if (!currentIssue) {
    return { decision: null, error: `Issue ${issueKey} not found.` };
  }

  const { decision, facility, error } = await underwriteFacilityByKey(issueKey, { asUser });
  if (!decision || !facility) {
    return { decision: null, error };
  }

  const safeFacilityUsd = decision.counterTerms.suggestedFacilityUsd;
  const independentApprover =
    facility.originatorAccountId === 'credit-officer-independent-02'
      ? 'credit-officer-independent-03'
      : 'credit-officer-independent-02';

  const existingText = adfToPlainText(currentIssue.fields.description);
  let updatedText = existingText;

  if (/Requested\s+Facility(?:\s+USD)?\s*[:\-]/i.test(updatedText)) {
    updatedText = updatedText.replace(
      /(Requested\s+Facility(?:\s+USD)?\s*[:\-]\s*)([^\n]+)/i,
      `$1${formatUsd(safeFacilityUsd)}`
    );
  } else {
    updatedText += `\nRequested Facility USD: ${formatUsd(safeFacilityUsd)}`;
  }

  if (/Credit\s+Approver(?:\s+Account)?\s*ID\s*[:\-]/i.test(updatedText)) {
    updatedText = updatedText.replace(
      /(Credit\s+Approver(?:\s+Account)?\s*ID\s*[:\-]\s*)([^\n]+)/i,
      `$1${independentApprover}`
    );
  } else {
    updatedText += `\nCredit Approver Account ID: ${independentApprover}`;
  }

  const existingLabels = Array.isArray(currentIssue.fields.labels)
    ? currentIssue.fields.labels.filter((l) => l !== 'creditpulse-blocked')
    : [];
  const nextLabels = Array.from(new Set([...existingLabels, 'creditpulse', 'creditpulse-cleared']));

  const savedToJira = await updateJiraIssueDescription(issueKey, updatedText, {
    labels: nextLabels,
    asUser
  });

  if (!savedToJira) {
    return { decision, error: 'Failed to update Jira issue with safe counter-terms.' };
  }

  await addJiraComment(
    issueKey,
    `CreditPulse Applied Safe Counter-Terms:\n- Adjusted Requested Facility USD -> ${formatUsd(safeFacilityUsd)}\n- Assigned Independent Credit Approver -> ${independentApprover}\nRe-underwriting now...`,
    asUser
  );

  const reEval = await underwriteFacilityByKey(issueKey, { asUser });
  return {
    decision: reEval.decision,
    appliedFacilityUsd: safeFacilityUsd,
    appliedApproverId: independentApprover,
    error: reEval.error
  };
}

/**
 * Re-underwrites all tracked open facilities whenever policy thresholds or linked deals change.
 * Any previously cleared facility that now breaches flips to POLICY_DRIFT_HOLD with a drift alert.
 */
export async function reevaluateTrackedFacilitiesForDrift(params: {
  triggerSource: DriftAlert['triggerSource'];
  policyOverride?: CreditPolicy;
  asUser?: boolean;
}): Promise<{
  evaluatedCount: number;
  driftAlerts: DriftAlert[];
}> {
  const existingDecisions = await getAllDecisionRecords();
  const driftAlerts: DriftAlert[] = [];
  let evaluatedCount = 0;

  for (const prev of existingDecisions) {
    const res = await underwriteFacilityByKey(prev.issueKey, {
      asUser: params.asUser ?? false,
      triggerSource: params.triggerSource,
      policyOverride: params.policyOverride
    });
    if (res.decision) {
      evaluatedCount++;
    }
    if (res.driftAlert) {
      driftAlerts.push(res.driftAlert);
    }
  }

  return { evaluatedCount, driftAlerts };
}

export async function updatePolicyAndCheckDrift(
  updates: Partial<CreditPolicy>,
  asUser = true
): Promise<{
  policy: CreditPolicy;
  evaluatedCount: number;
  driftAlerts: DriftAlert[];
}> {
  const current = await getActivePolicy();
  const nextPolicy: CreditPolicy = {
    ...DEFAULT_CREDIT_POLICY,
    ...current,
    ...updates,
    source: 'kvs',
    updatedAt: new Date().toISOString()
  };

  await saveActivePolicy(nextPolicy);
  const { evaluatedCount, driftAlerts } = await reevaluateTrackedFacilitiesForDrift({
    triggerSource: 'policy_editor',
    policyOverride: nextPolicy,
    asUser
  });

  return { policy: nextPolicy, evaluatedCount, driftAlerts };
}

export async function getPortfolioOverview(
  projectKey?: string,
  asUser = true
): Promise<PortfolioOverview> {
  const policy = await resolveLiveCreditPolicy(asUser);
  const exposure = await checkConnectedExposure({ projectKey, asUser });

  // Ensure only live primary facilities from Jira are included (filters out exception subtasks or deleted issues)
  const storedDecisions = await getAllDecisionRecords();
  const discoveredKeys = new Set<string>();
  for (const group of exposure.uboConcentrations) {
    for (const f of group.facilities) {
      discoveredKeys.add(f.issueKey.toUpperCase());
    }
  }

  const decisionMap = new Map<string, DecisionRecord>();
  for (const d of storedDecisions) {
    const keyUpper = d.issueKey.toUpperCase();
    const matchesProject =
      !projectKey || !d.projectKey || d.projectKey.toUpperCase() === projectKey.toUpperCase();
    const isLivePrimary = discoveredKeys.size === 0 || discoveredKeys.has(keyUpper);
    if (matchesProject && isLivePrimary) {
      decisionMap.set(keyUpper, d);
    }
  }

  for (const key of discoveredKeys) {
    if (!decisionMap.has(key)) {
      const res = await underwriteFacilityByKey(key, { asUser, policyOverride: policy });
      if (res.decision) {
        decisionMap.set(key, res.decision);
      }
    }
  }

  const decisions = Array.from(decisionMap.values()).sort((a, b) =>
    (b.evaluatedAt || '').localeCompare(a.evaluatedAt || '')
  );

  const driftAlerts = await getDriftAlerts();

  const totalPipelineUsd = decisions.reduce((sum, d) => sum + d.requestedFacilityUsd, 0);
  const blockedCount = decisions.filter((d) => d.verdict === 'COMMITTEE_BLOCKED').length;
  const exceptionCount = decisions.filter((d) => d.verdict === 'EXCEPTION_REQUIRED').length;
  const clearedCount = decisions.filter(
    (d) => d.verdict === 'CLEARED_FOR_APPROVAL' && d.driftStatus !== 'POLICY_DRIFT_HOLD'
  ).length;
  const driftHoldCount = decisions.filter((d) => d.driftStatus === 'POLICY_DRIFT_HOLD').length;

  return {
    projectKey,
    policy,
    kpis: {
      totalPipelineUsd,
      totalFacilities: decisions.length,
      blockedCount,
      exceptionCount,
      clearedCount,
      driftHoldCount
    },
    decisions,
    uboConcentrations: exposure.uboConcentrations,
    sectorConcentrations: exposure.sectorConcentrations,
    driftAlerts,
    contextSource: exposure.contextSource,
    twgNodeCount: exposure.twgNodeCount
  };
}

export { isActiveExposureStatus };
