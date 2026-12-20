import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Code,
  CodeBlock,
  DynamicTable,
  EmptyState,
  ErrorMessage,
  Heading,
  HelperMessage,
  Inline,
  Label,
  LoadingButton,
  Lozenge,
  ProgressBar,
  ProgressTracker,
  SectionMessage,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
  TextArea,
  xcss
} from '@forge/react';
import { callResolver } from './bridge';
import type { DecisionRecord } from '../types';

const cardStyle = xcss({
  backgroundColor: 'elevation.surface.sunken',
  padding: 'space.200',
  borderRadius: 'border.radius.200',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  width: '100%'
});

const metricTileStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  padding: 'space.150',
  borderRadius: 'border.radius.100',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  flexGrow: 1,
  minWidth: '155px'
});

const progressBannerStyle = xcss({
  backgroundColor: 'color.background.information',
  padding: 'space.150',
  borderRadius: 'border.radius.100',
  width: '100%'
});

function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function verdictAppearance(decision: DecisionRecord): 'removed' | 'moved' | 'success' {
  if (decision.driftStatus === 'POLICY_DRIFT_HOLD') return 'removed';
  if (decision.verdict === 'COMMITTEE_BLOCKED') return 'removed';
  if (decision.verdict === 'EXCEPTION_REQUIRED') return 'moved';
  return 'success';
}

function verdictLabel(decision: DecisionRecord): string {
  if (decision.driftStatus === 'POLICY_DRIFT_HOLD') return 'POLICY_DRIFT_HOLD';
  return decision.verdict;
}

const ACTION_PROGRESS_COPY: Record<string, string> = {
  reunderwrite:
    'Querying Teamwork Graph & Jira Enhanced Search -> Running 6-covenant deterministic engine -> Updating Forge KVS...',
  counterTerms:
    'Updating Jira facility sizing & assigning independent Credit Officer -> Re-running full underwriting & unlocking workflow gate...',
  exception:
    'Calculating safe counter-terms -> Creating linked Credit Committee Exception ticket & posting audit trail to Jira...',
  memo: 'Compiling auditor-grade Credit Committee Decision Memo -> Computing SHA-256 digest -> Posting summary comment to Jira...',
  seed: 'Seeding live Credit Policy (Confluence + KVS), Helios Logistics ($2.1M), and Vance Freight ($1.25M) -> Running underwriting...'
};

function buildPipelineStages(decision: DecisionRecord) {
  const dscrPassed = decision.covenants.find((c) => c.key === 'DSCR')?.passed ?? false;
  const ltvPassed = decision.covenants.find((c) => c.key === 'LTV')?.passed ?? false;
  const uboPassed = decision.covenants.find((c) => c.key === 'CONNECTED_OBLIGOR')?.passed ?? false;
  const sectorPassed = decision.covenants.find((c) => c.key === 'SECTOR_EXPOSURE')?.passed ?? false;
  const fourEyesPassed = decision.covenants.find((c) => c.key === 'FOUR_EYES')?.passed ?? false;
  const cleared =
    decision.verdict === 'CLEARED_FOR_APPROVAL' && decision.driftStatus !== 'POLICY_DRIFT_HOLD';

  const ratiosOk = dscrPassed && ltvPassed;
  const concentrationOk = uboPassed && sectorPassed && fourEyesPassed && decision.driftStatus !== 'POLICY_DRIFT_HOLD';

  return [
    {
      id: 'stage-context',
      label: '1. Context Scan',
      percentageComplete: 100,
      status: 'visited' as const
    },
    {
      id: 'stage-ratios',
      label: '2. DSCR & LTV',
      percentageComplete: ratiosOk ? 100 : 50,
      status: (ratiosOk ? 'visited' : 'current') as 'visited' | 'current'
    },
    {
      id: 'stage-governance',
      label: '3. UBO & Four-Eyes',
      percentageComplete: concentrationOk ? 100 : ratiosOk ? 50 : 0,
      status: (concentrationOk ? 'visited' : ratiosOk ? 'current' : 'unvisited') as
        | 'visited'
        | 'current'
        | 'unvisited'
    },
    {
      id: 'stage-clearance',
      label: '4. Committee Gate',
      percentageComplete: cleared ? 100 : 0,
      status: (cleared ? 'visited' : 'unvisited') as 'visited' | 'unvisited'
    }
  ];
}

const IssuePanelApp = () => {
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [decision, setDecision] = useState<DecisionRecord | null>(null);
  const [projectKey, setProjectKey] = useState<string | undefined>(undefined);
  const [rationale, setRationale] = useState(
    'Borrower exhibits strong standalone DSCR (1.38x) and strategic logistics relationship; requesting Credit Committee review of proposed counter-terms.'
  );
  const [rationaleError, setRationaleError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    appearance: 'information' | 'success' | 'warning' | 'error';
    title: string;
    body: string;
  } | null>(null);

  const loadUnderwriting = useCallback(async () => {
    setLoading(true);
    try {
      const res = await callResolver<{
        decision: DecisionRecord | null;
        projectKey?: string;
        error?: string;
      }>('getIssueUnderwriting');
      setDecision(res?.decision ?? null);
      setProjectKey(res?.projectKey);
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Underwriting Load Failed',
        body: (err as Error).message || 'Could not load CreditPulse evaluation. Click Re-Underwrite to retry.'
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUnderwriting();
  }, [loadUnderwriting]);

  const handleReUnderwrite = async () => {
    setBusyAction('reunderwrite');
    setBanner(null);
    try {
      const res = await callResolver<{ decision: DecisionRecord | null; error?: string }>(
        'reunderwriteIssue'
      );
      if (res?.decision) {
        setDecision(res.decision);
        setBanner({
          appearance: res.decision.verdict === 'CLEARED_FOR_APPROVAL' ? 'success' : 'warning',
          title: 'Live Underwriting Refreshed',
          body: `Verdict: ${res.decision.verdict} (${res.decision.score}/100) via ${res.decision.contextSource}.`
        });
      } else {
        setBanner({
          appearance: 'warning',
          title: 'No Structured Credit Fields Detected',
          body: res?.error || 'Add UBO_ID and Requested Facility USD fields or run the 1-Click Seeder.'
        });
      }
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Re-Underwrite Error',
        body: (err as Error).message
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyCounterTerms = async () => {
    setBusyAction('counterTerms');
    setBanner(null);
    try {
      const res = await callResolver<{
        decision: DecisionRecord | null;
        appliedFacilityUsd?: number;
        appliedApproverId?: string;
        error?: string;
      }>('applySafeCounterTerms');
      if (res?.decision) {
        setDecision(res.decision);
        setBanner({
          appearance: res.decision.verdict === 'CLEARED_FOR_APPROVAL' ? 'success' : 'information',
          title: 'Safe Counter-Terms Applied Live',
          body: `Updated facility to ${formatUsd(res.appliedFacilityUsd || res.decision.requestedFacilityUsd)} + independent approver (${res.appliedApproverId}). Verdict is now ${res.decision.verdict} (${res.decision.score}/100).`
        });
      } else {
        setBanner({
          appearance: 'error',
          title: 'Counter-Terms Failed',
          body: res?.error || 'Could not update Jira ticket.'
        });
      }
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Counter-Terms Error',
        body: (err as Error).message
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRouteException = async () => {
    if (!rationale.trim() || rationale.trim().length < 10) {
      setRationaleError('Please provide at least 10 characters of underwriting rationale for audit compliance.');
      return;
    }
    setRationaleError(null);
    setBusyAction('exception');
    setBanner(null);
    try {
      const res = await callResolver<{
        exceptionIssueKey: string | null;
        decision: DecisionRecord | null;
        error?: string;
      }>('routeException', { rationale: rationale.trim() });
      if (res?.decision) setDecision(res.decision);
      if (res?.exceptionIssueKey) {
        setBanner({
          appearance: 'success',
          title: `Credit Committee Exception Created (${res.exceptionIssueKey})`,
          body: `Linked exception issue ${res.exceptionIssueKey} created with pre-calculated compliant counter-terms and SHA-256 provenance.`
        });
      } else {
        setBanner({
          appearance: 'error',
          title: 'Exception Routing Failed',
          body: res?.error || 'Could not create linked exception ticket.'
        });
      }
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Exception Routing Error',
        body: (err as Error).message
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateMemo = async () => {
    setBusyAction('memo');
    setBanner(null);
    try {
      const res = await callResolver<{
        decision: DecisionRecord | null;
        commentPosted: boolean;
        error?: string;
      }>('generateCreditMemo');
      if (res?.decision) {
        setDecision(res.decision);
        setBanner({
          appearance: 'success',
          title: 'SHA-256 Credit Committee Memo Generated',
          body: `Stored in Forge KVS (SHA-256: ${res.decision.memoSha256.slice(0, 16)}...) and ${res.commentPosted ? 'posted structured summary comment to Jira.' : 'saved to Forge KVS.'}`
        });
      } else {
        setBanner({
          appearance: 'error',
          title: 'Memo Generation Failed',
          body: res?.error || 'Could not draft credit memo.'
        });
      }
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Memo Error',
        body: (err as Error).message
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSeedDemo = async () => {
    setBusyAction('seed');
    setBanner(null);
    try {
      const res = await callResolver<{
        success: boolean;
        facility1Key?: string;
        facility2Key?: string;
        message: string;
      }>('seedPortfolio', { projectKey });
      setBanner({
        appearance: res?.success ? 'success' : 'error',
        title: res?.success ? 'Commercial Banking Portfolio Seeded' : 'Seeding Failed',
        body: res?.message || 'Completed demo seed.'
      });
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Seeder Error',
        body: (err as Error).message
      });
    } finally {
      setBusyAction(null);
    }
  };

  if (loading) {
    return (
      <Box xcss={cardStyle}>
        <Stack space="space.150">
          <Heading as="h4">CreditPulse Underwriting Engine</Heading>
          <Text>
            Scanning Teamwork Graph edges, Jira active facilities, and Confluence Credit Risk Policy...
          </Text>
          <ProgressBar isIndeterminate ariaLabel="Loading CreditPulse underwriting" />
        </Stack>
      </Box>
    );
  }

  if (!decision) {
    return (
      <Stack space="space.200">
        {busyAction && (
          <Box xcss={progressBannerStyle}>
            <Stack space="space.100">
              <Text>
                <Strong>Processing:</Strong> {ACTION_PROGRESS_COPY[busyAction]}
              </Text>
              <ProgressBar isIndeterminate ariaLabel="CreditPulse operation in progress" />
            </Stack>
          </Box>
        )}
        {banner && (
          <SectionMessage appearance={banner.appearance} title={banner.title}>
            <Text>{banner.body}</Text>
          </SectionMessage>
        )}
        <Box xcss={cardStyle}>
          <EmptyState
            header="No Commercial Credit Fields Detected on This Issue"
            description="Add structured credit fields (Borrower Name, UBO_ID, Requested Facility USD, NOI, Annual Debt Service, Collateral Value) or click below to seed a live 2-deal Commercial Banking Demo Portfolio with a hidden $3.35M Connected-UBO breach."
            primaryAction={
              <LoadingButton
                appearance="primary"
                isLoading={busyAction === 'seed'}
                isDisabled={busyAction !== null}
                onClick={handleSeedDemo}
              >
                Seed Commercial Banking Portfolio
              </LoadingButton>
            }
            secondaryAction={
              <LoadingButton
                isLoading={busyAction === 'reunderwrite'}
                isDisabled={busyAction !== null}
                onClick={handleReUnderwrite}
              >
                Re-Scan This Issue
              </LoadingButton>
            }
          />
        </Box>
      </Stack>
    );
  }

  const head = {
    cells: [
      { key: 'control', content: 'Covenant Control' },
      { key: 'status', content: 'Status' },
      { key: 'actual', content: 'Actual' },
      { key: 'limit', content: 'Policy Limit' },
      { key: 'remediation', content: 'Remediation Math' }
    ]
  };

  const rows = decision.covenants.map((cov) => ({
    key: cov.key,
    cells: [
      { key: 'control', content: <Strong>{cov.label}</Strong> },
      {
        key: 'status',
        content: (
          <Lozenge
            appearance={cov.passed ? 'success' : cov.severity === 'HARD' ? 'removed' : 'moved'}
            isBold
          >
            {cov.passed ? 'PASS' : 'BREACH'}
          </Lozenge>
        )
      },
      { key: 'actual', content: cov.actualDisplay },
      { key: 'limit', content: cov.limitDisplay },
      { key: 'remediation', content: cov.remediation }
    ]
  }));

  const safeOffer = decision.counterTerms.suggestedFacilityUsd;
  const uboUtil =
    decision.policySnapshot.max_connected_obligor_usd > 0
      ? Math.min(
          1,
          decision.totalUboExposureUsd / decision.policySnapshot.max_connected_obligor_usd
        )
      : 1;
  const sectorUtil =
    decision.policySnapshot.max_sector_exposure_usd > 0
      ? Math.min(1, decision.totalSectorExposureUsd / decision.policySnapshot.max_sector_exposure_usd)
      : 1;

  return (
    <Stack space="space.200">
      {busyAction && (
        <Box xcss={progressBannerStyle}>
          <Stack space="space.100">
            <Text>
              <Strong>Working:</Strong> {ACTION_PROGRESS_COPY[busyAction]}
            </Text>
            <ProgressBar isIndeterminate ariaLabel="CreditPulse action in progress" />
          </Stack>
        </Box>
      )}

      {banner && (
        <SectionMessage appearance={banner.appearance} title={banner.title}>
          <Text>{banner.body}</Text>
        </SectionMessage>
      )}

      {decision.driftStatus === 'POLICY_DRIFT_HOLD' && (
        <SectionMessage appearance="error" title="POLICY DRIFT HOLD ACTIVE">
          <Text>
            {decision.driftReason ||
              'A policy threshold or connected-obligor facility changed after initial clearance. Approval workflow transitions are physically blocked.'}
          </Text>
        </SectionMessage>
      )}

      {/* Header & Underwriting Pipeline Progress Tracker */}
      <Box xcss={cardStyle}>
        <Stack space="space.200">
          <Inline space="space.150" alignBlock="center" spread="space-between" shouldWrap>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Heading as="h3">{decision.borrowerName}</Heading>
              <Lozenge appearance={verdictAppearance(decision)} isBold>
                {verdictLabel(decision)}
              </Lozenge>
              <Badge appearance={decision.score === 100 ? 'added' : 'important'}>
                {decision.score}
              </Badge>
            </Inline>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge
                appearance={decision.contextSource === 'teamwork_graph' ? 'inprogress' : 'default'}
              >
                {decision.contextSource === 'teamwork_graph'
                  ? `Teamwork Graph (${decision.twgNodeCount} nodes)`
                  : 'Context: REST Fallback'}
              </Lozenge>
              <Lozenge appearance="default">
                Policy: {decision.policySnapshot.source.toUpperCase()}
              </Lozenge>
            </Inline>
          </Inline>

          <ProgressTracker
            items={buildPipelineStages(decision)}
            animated
            spacing="compact"
            label="Underwriting Pipeline Progress"
          />

          {/* Responsive Metric Tiles with Live Utilization Progress Bars */}
          <Inline space="space.150" shouldWrap>
            <Box xcss={metricTileStyle}>
              <Stack space="space.075">
                <Text>CreditPulse Score</Text>
                <Heading as="h4">{decision.score} / 100</Heading>
                <ProgressBar
                  value={Math.max(0, Math.min(1, decision.score / 100))}
                  appearance={decision.score === 100 ? 'success' : 'default'}
                  ariaLabel="Underwriting score progress"
                />
              </Stack>
            </Box>

            <Box xcss={metricTileStyle}>
              <Stack space="space.075">
                <Text>Requested Facility</Text>
                <Heading as="h4">{formatUsd(decision.requestedFacilityUsd)}</Heading>
                <Text>
                  DSCR {decision.dscr.toFixed(2)}x | LTV {decision.ltvPct.toFixed(1)}%
                </Text>
              </Stack>
            </Box>

            <Box xcss={metricTileStyle}>
              <Stack space="space.075">
                <Text>Connected-UBO ({decision.uboId})</Text>
                <Heading as="h4">
                  {formatUsd(decision.totalUboExposureUsd)} /{' '}
                  {formatUsd(decision.policySnapshot.max_connected_obligor_usd)}
                </Heading>
                <ProgressBar
                  value={uboUtil}
                  appearance={
                    decision.totalUboExposureUsd <=
                    decision.policySnapshot.max_connected_obligor_usd
                      ? 'success'
                      : 'default'
                  }
                  ariaLabel="Connected UBO cap utilization"
                />
              </Stack>
            </Box>

            <Box xcss={metricTileStyle}>
              <Stack space="space.075">
                <Text>Sector ({decision.sector})</Text>
                <Heading as="h4">
                  {formatUsd(decision.totalSectorExposureUsd)} /{' '}
                  {formatUsd(decision.policySnapshot.max_sector_exposure_usd)}
                </Heading>
                <ProgressBar
                  value={sectorUtil}
                  appearance={
                    decision.totalSectorExposureUsd <=
                    decision.policySnapshot.max_sector_exposure_usd
                      ? 'success'
                      : 'default'
                  }
                  ariaLabel="Sector exposure cap utilization"
                />
              </Stack>
            </Box>
          </Inline>

          <Text>
            <Strong>Counter-Terms Guidance:</Strong> {decision.counterTerms.summary}
          </Text>

          {decision.connectedPeers.length > 0 && (
            <Stack space="space.050">
              <Text>
                <Strong>Linked Active UBO Exposure Detected:</Strong>
              </Text>
              <TagGroup>
                {decision.connectedPeers.map((p) => (
                  <Tag
                    key={p.issueKey}
                    text={`${p.issueKey}: ${p.borrowerName} (${formatUsd(p.facilityUsd)})`}
                    color="redLight"
                  />
                ))}
              </TagGroup>
            </Stack>
          )}

          {/* Responsive Action Bar (wraps cleanly on narrow/mobile screens) */}
          <Inline space="space.100" shouldWrap>
            {decision.verdict !== 'CLEARED_FOR_APPROVAL' && (
              <LoadingButton
                appearance="primary"
                isLoading={busyAction === 'counterTerms'}
                isDisabled={busyAction !== null}
                onClick={handleApplyCounterTerms}
              >
                Apply Safe Counter-Terms ({formatUsd(safeOffer)} + Independent Approver)
              </LoadingButton>
            )}
            <LoadingButton
              appearance={decision.verdict === 'CLEARED_FOR_APPROVAL' ? 'primary' : 'default'}
              isLoading={busyAction === 'reunderwrite'}
              isDisabled={busyAction !== null}
              onClick={handleReUnderwrite}
            >
              Re-Underwrite
            </LoadingButton>
            <LoadingButton
              isLoading={busyAction === 'memo'}
              isDisabled={busyAction !== null}
              onClick={handleGenerateMemo}
            >
              Generate & Post Credit Memo
            </LoadingButton>
          </Inline>
        </Stack>
      </Box>

      {/* Responsive Tabbed War Room */}
      <Tabs id="creditpulse-issue-tabs">
        <TabList>
          <Tab>Covenant Matrix ({decision.covenants.filter((c) => !c.passed).length} Breaches)</Tab>
          <Tab>Signed Credit Memo (SHA-256)</Tab>
          <Tab>Committee Escalation</Tab>
        </TabList>

        <TabPanel>
          <Box xcss={cardStyle}>
            <Stack space="space.150">
              <DynamicTable head={head} rows={rows} />
              <Text>
                <Strong>Audit Decision SHA-256:</Strong> <Code>{decision.memoSha256}</Code>
              </Text>
              <Text>
                <Strong>Last Evaluated (UTC):</Strong> {decision.evaluatedAt}
                {decision.exceptionIssueKey
                  ? ` | Linked Exception: ${decision.exceptionIssueKey}`
                  : ''}
              </Text>
            </Stack>
          </Box>
        </TabPanel>

        <TabPanel>
          <Box xcss={cardStyle}>
            <Stack space="space.150">
              <Inline spread="space-between" alignBlock="center" shouldWrap>
                <Heading as="h4">Auditor-Ready Credit Committee Decision Memo</Heading>
                <LoadingButton
                  appearance="primary"
                  isLoading={busyAction === 'memo'}
                  isDisabled={busyAction !== null}
                  onClick={handleGenerateMemo}
                >
                  Post Memo to Jira Comments
                </LoadingButton>
              </Inline>
              <CodeBlock
                text={decision.creditMemoMarkdown}
                language="markdown"
                shouldWrapLongLines
              />
            </Stack>
          </Box>
        </TabPanel>

        <TabPanel>
          <Box xcss={cardStyle}>
            <Stack space="space.150">
              <Heading as="h4">Route Formal Credit Committee Exception</Heading>
              <Text>
                Creates a linked Jira subtask/issue pre-populated with exact counter-terms (
                <Strong>{formatUsd(decision.counterTerms.suggestedFacilityUsd)}</Strong> safe
                offer / <Strong>{formatUsd(decision.counterTerms.maxCompliantFacilityUsd)}</Strong>{' '}
                hard cap) and SHA-256 audit digest.
              </Text>
              <Stack space="space.050">
                <Label labelFor="exception-rationale">Underwriter Escalation Rationale</Label>
                <TextArea
                  id="exception-rationale"
                  minimumRows={3}
                  value={rationale}
                  isInvalid={Boolean(rationaleError)}
                  onChange={(e) => {
                    setRationale(e.target.value);
                    if (rationaleError) setRationaleError(null);
                  }}
                />
                {rationaleError ? (
                  <ErrorMessage>{rationaleError}</ErrorMessage>
                ) : (
                  <HelperMessage>
                    Document compensating strengths or collateral enhancements for Credit Committee review.
                  </HelperMessage>
                )}
              </Stack>
              <Inline space="space.100" shouldWrap>
                <LoadingButton
                  appearance="warning"
                  isLoading={busyAction === 'exception'}
                  isDisabled={busyAction !== null}
                  onClick={handleRouteException}
                >
                  Route Credit Committee Exception
                </LoadingButton>
              </Inline>
            </Stack>
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanelApp />
  </React.StrictMode>
);
