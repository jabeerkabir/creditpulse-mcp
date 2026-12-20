import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  BarChart,
  Box,
  Code,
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
  SectionMessage,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  Toggle,
  xcss
} from '@forge/react';
import { callResolver } from './bridge';
import type { CreditPolicy, DriftAlert, PortfolioOverview } from '../types';

const pageStyle = xcss({
  padding: 'space.200',
  width: '100%'
});

const sectionCardStyle = xcss({
  backgroundColor: 'elevation.surface.sunken',
  padding: 'space.200',
  borderRadius: 'border.radius.200',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  width: '100%'
});

const kpiTileStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  padding: 'space.200',
  borderRadius: 'border.radius.200',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  flexGrow: 1,
  minWidth: '150px'
});

const fieldBoxStyle = xcss({
  flexGrow: 1,
  minWidth: '190px'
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

const PORTFOLIO_BUSY_COPY: Record<string, string> = {
  refresh: 'Syncing Teamwork Graph edges, Jira facilities, and Confluence Credit Risk Policy...',
  seed: 'Seeding live Credit Policy (Confluence + KVS), Helios Logistics ($2.1M), and Vance Freight ($1.25M)...',
  stress:
    'Seeding edge-case stress facilities: Meridian MedTech (240d Stale KYB) & Apex Cold-Chain (DSCR + Sector Cap)...',
  policy:
    'Validating thresholds -> Persisting to Forge KVS -> Sweeping all open facilities for POLICY_DRIFT_HOLD...',
  reset:
    'Restoring standard bank policy defaults ($3M UBO cap, $5M sector cap, 1.25x DSCR, 75% LTV) & re-underwriting...'
};

type PolicyErrors = Partial<
  Record<
    | 'min_dscr'
    | 'max_ltv_pct'
    | 'max_connected_obligor_usd'
    | 'max_sector_exposure_usd'
    | 'kyb_max_age_days',
    string
  >
>;

function validatePolicyClient(values: {
  minDscr: string;
  maxLtv: string;
  maxUbo: string;
  maxSector: string;
  kybDays: string;
}): PolicyErrors {
  const errors: PolicyErrors = {};
  const dscr = Number(values.minDscr.trim());
  const ltv = Number(values.maxLtv.trim());
  const ubo = Number(values.maxUbo.replace(/[$,\s]/g, ''));
  const sector = Number(values.maxSector.replace(/[$,\s]/g, ''));
  const kyb = Number(values.kybDays.trim());

  if (!Number.isFinite(dscr) || dscr <= 0 || dscr > 20) {
    errors.min_dscr = 'Enter a valid ratio between 0.01 and 20.00 (e.g., 1.25).';
  }
  if (!Number.isFinite(ltv) || ltv <= 0 || ltv > 100) {
    errors.max_ltv_pct = 'Enter a percentage between 1 and 100 (e.g., 75).';
  }
  if (!Number.isFinite(ubo) || ubo < 10_000) {
    errors.max_connected_obligor_usd = 'Must be at least $10,000 (e.g., 3000000).';
  }
  if (!Number.isFinite(sector) || sector < 10_000) {
    errors.max_sector_exposure_usd = 'Must be at least $10,000 (e.g., 5000000).';
  } else if (Number.isFinite(ubo) && sector < ubo) {
    errors.max_sector_exposure_usd = 'Sector cap cannot be lower than Connected-Obligor cap.';
  }
  if (!Number.isFinite(kyb) || !Number.isInteger(kyb) || kyb < 1 || kyb > 3650) {
    errors.kyb_max_age_days = 'Enter whole days between 1 and 3,650 (e.g., 180).';
  }
  return errors;
}

const ProjectPageApp = () => {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [overview, setOverview] = useState<PortfolioOverview | null>(null);
  const [policyErrors, setPolicyErrors] = useState<PolicyErrors>({});
  const [banner, setBanner] = useState<{
    appearance: 'information' | 'success' | 'warning' | 'error';
    title: string;
    body: string;
  } | null>(null);

  const [minDscr, setMinDscr] = useState('1.25');
  const [maxLtv, setMaxLtv] = useState('75');
  const [maxUbo, setMaxUbo] = useState('3000000');
  const [maxSector, setMaxSector] = useState('5000000');
  const [kybDays, setKybDays] = useState('180');
  const [fourEyes, setFourEyes] = useState(true);

  const syncPolicyForm = (policy: CreditPolicy) => {
    setMinDscr(String(policy.min_dscr));
    setMaxLtv(String(policy.max_ltv_pct));
    setMaxUbo(String(policy.max_connected_obligor_usd));
    setMaxSector(String(policy.max_sector_exposure_usd));
    setKybDays(String(policy.kyb_max_age_days));
    setFourEyes(Boolean(policy.four_eyes_required));
    setPolicyErrors({});
  };

  const loadPortfolio = useCallback(async (showBusy = false) => {
    if (showBusy) {
      setBusy('refresh');
    } else {
      setLoading(true);
    }
    try {
      const data = await callResolver<PortfolioOverview>('getPortfolioOverview');
      setOverview(data);
      if (data?.policy) {
        syncPolicyForm(data.policy);
      }
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Portfolio Load Error',
        body: (err as Error).message || 'Could not load CreditPulse portfolio. Click Refresh to retry.'
      });
    } finally {
      setLoading(false);
      if (showBusy) setBusy(null);
    }
  }, []);

  useEffect(() => {
    void loadPortfolio(false);
  }, [loadPortfolio]);

  const handleSeed = async () => {
    setBusy('seed');
    setBanner(null);
    try {
      const res = await callResolver<{
        success: boolean;
        facility1Key?: string;
        facility2Key?: string;
        message: string;
      }>('seedPortfolio');
      setBanner({
        appearance: res?.success ? 'success' : 'error',
        title: res?.success ? 'Commercial Banking Portfolio Seeded' : 'Seed Failed',
        body: res?.message || 'Demo seeding complete.'
      });
      await loadPortfolio(false);
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Seeder Error',
        body: (err as Error).message
      });
    } finally {
      setBusy(null);
    }
  };

  const handleSeedStress = async () => {
    setBusy('stress');
    setBanner(null);
    try {
      const res = await callResolver<{
        success: boolean;
        staleKybKey?: string;
        sectorStressKey?: string;
        message: string;
      }>('seedStressTest');
      setBanner({
        appearance: res?.success ? 'success' : 'error',
        title: res?.success ? 'Edge-Case Stress Facilities Seeded' : 'Stress Seed Failed',
        body: res?.message || 'Stress test seeding complete.'
      });
      await loadPortfolio(false);
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Stress Seeder Error',
        body: (err as Error).message
      });
    } finally {
      setBusy(null);
    }
  };

  const handleSavePolicy = async () => {
    const errs = validatePolicyClient({ minDscr, maxLtv, maxUbo, maxSector, kybDays });
    if (Object.keys(errs).length > 0) {
      setPolicyErrors(errs);
      setBanner({
        appearance: 'error',
        title: 'Invalid Policy Thresholds',
        body: 'Please correct the highlighted policy fields before saving.'
      });
      return;
    }

    setPolicyErrors({});
    setBusy('policy');
    setBanner(null);
    try {
      const res = await callResolver<{
        success: boolean;
        policy?: CreditPolicy;
        validationErrors?: PolicyErrors;
        evaluatedCount: number;
        driftAlerts: DriftAlert[];
      }>('updatePolicy', {
        min_dscr: minDscr,
        max_ltv_pct: maxLtv,
        max_connected_obligor_usd: maxUbo,
        max_sector_exposure_usd: maxSector,
        kyb_max_age_days: kybDays,
        four_eyes_required: fourEyes
      });

      if (!res?.success && res?.validationErrors) {
        setPolicyErrors(res.validationErrors);
        setBanner({
          appearance: 'error',
          title: 'Policy Rejected by Validation Guardrails',
          body: 'One or more thresholds failed banking validation checks.'
        });
        return;
      }

      setBanner({
        appearance: res.driftAlerts.length > 0 ? 'warning' : 'success',
        title:
          res.driftAlerts.length > 0
            ? `Policy Saved — ${res.driftAlerts.length} Policy Drift Hold(s) Triggered!`
            : 'Live Credit Policy Updated',
        body:
          res.driftAlerts.length > 0
            ? `Re-underwrote ${res.evaluatedCount} tracked facilities. Newly breached deals flipped to POLICY_DRIFT_HOLD.`
            : `Saved updated credit limits to Forge KVS and re-verified ${res.evaluatedCount} tracked facilities.`
      });
      await loadPortfolio(false);
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Policy Save Failed',
        body: (err as Error).message
      });
    } finally {
      setBusy(null);
    }
  };

  const handleResetPolicy = async () => {
    setBusy('reset');
    setBanner(null);
    try {
      const res = await callResolver<{
        success: boolean;
        evaluatedCount: number;
        driftAlerts: DriftAlert[];
      }>('resetPolicy');
      setBanner({
        appearance: 'success',
        title: 'Bank Credit Policy Restored to Defaults',
        body: `Restored standard limits (1.25x DSCR, 75% LTV, $3.0M UBO Cap, $5.0M Sector Cap, 180d KYB, Four-Eyes) and re-evaluated ${res?.evaluatedCount ?? 0} facilities.`
      });
      await loadPortfolio(false);
    } catch (err) {
      setBanner({
        appearance: 'error',
        title: 'Policy Reset Error',
        body: (err as Error).message
      });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !overview) {
    return (
      <Box xcss={pageStyle}>
        <Box xcss={sectionCardStyle}>
          <Stack space="space.150">
            <Heading as="h2">CreditPulse MCP — Commercial Banking Portfolio</Heading>
            <Text>
              Querying Atlassian Teamwork Graph, Jira active loans, and live Confluence Credit Risk Policy...
            </Text>
            <ProgressBar isIndeterminate ariaLabel="Loading CreditPulse Portfolio" />
          </Stack>
        </Box>
      </Box>
    );
  }

  const kpis = overview?.kpis ?? {
    totalPipelineUsd: 0,
    totalFacilities: 0,
    blockedCount: 0,
    exceptionCount: 0,
    clearedCount: 0,
    driftHoldCount: 0
  };

  const uboChartData = (overview?.uboConcentrations ?? []).flatMap((u) => [
    {
      ubo: u.uboId,
      metric: 'Aggregated Exposure ($M)',
      amountMillions: Math.round((u.totalExposureUsd / 1_000_000) * 100) / 100
    },
    {
      ubo: u.uboId,
      metric: 'Bank Cap ($M)',
      amountMillions: Math.round((u.limitUsd / 1_000_000) * 100) / 100
    }
  ]);

  const uboHead = {
    cells: [
      { key: 'ubo', content: 'UBO ID' },
      { key: 'exposure', content: 'Exposure / Cap' },
      { key: 'util', content: 'Cap Utilization' },
      { key: 'status', content: 'Status' },
      { key: 'deals', content: 'Linked Jira Facilities' }
    ]
  };

  const uboRows = (overview?.uboConcentrations ?? []).map((u) => ({
    key: u.uboId,
    cells: [
      { key: 'ubo', content: <Strong>{u.uboId}</Strong> },
      { key: 'exposure', content: `${formatUsd(u.totalExposureUsd)} / ${formatUsd(u.limitUsd)}` },
      {
        key: 'util',
        content: (
          <Stack space="space.050">
            <Text>{u.utilizationPct.toFixed(1)}%</Text>
            <ProgressBar
              value={Math.min(1, u.utilizationPct / 100)}
              appearance={u.breached ? 'default' : 'success'}
              ariaLabel={`${u.uboId} utilization ${u.utilizationPct}%`}
            />
          </Stack>
        )
      },
      {
        key: 'status',
        content: (
          <Lozenge appearance={u.breached ? 'removed' : 'success'} isBold>
            {u.breached ? `BREACH +${formatUsd(u.breachUsd)}` : 'WITHIN CAP'}
          </Lozenge>
        )
      },
      {
        key: 'deals',
        content: u.facilities
          .map((f) => `${f.issueKey} (${f.borrowerName}: ${formatUsd(f.facilityUsd)})`)
          .join(' • ')
      }
    ]
  }));

  const facilitiesHead = {
    cells: [
      { key: 'issue', content: 'Ticket' },
      { key: 'borrower', content: 'Borrower' },
      { key: 'ubo', content: 'UBO / Sector' },
      { key: 'amount', content: 'Facility' },
      { key: 'ratios', content: 'DSCR / LTV' },
      { key: 'score', content: 'Score' },
      { key: 'verdict', content: 'Verdict' },
      { key: 'hash', content: 'Audit SHA-256' }
    ]
  };

  const facilitiesRows = (overview?.decisions ?? []).map((d) => ({
    key: d.issueKey,
    cells: [
      { key: 'issue', content: <Strong>{d.issueKey}</Strong> },
      { key: 'borrower', content: d.borrowerName },
      { key: 'ubo', content: `${d.uboId} • ${d.sector}` },
      { key: 'amount', content: formatUsd(d.requestedFacilityUsd) },
      { key: 'ratios', content: `${d.dscr.toFixed(2)}x / ${d.ltvPct.toFixed(1)}%` },
      {
        key: 'score',
        content: (
          <Stack space="space.050">
            <Text>{d.score}/100</Text>
            <ProgressBar
              value={Math.max(0, Math.min(1, d.score / 100))}
              appearance={d.score === 100 ? 'success' : 'default'}
              ariaLabel={`Score ${d.score}`}
            />
          </Stack>
        )
      },
      {
        key: 'verdict',
        content: (
          <Lozenge
            appearance={
              d.driftStatus === 'POLICY_DRIFT_HOLD' || d.verdict === 'COMMITTEE_BLOCKED'
                ? 'removed'
                : d.verdict === 'EXCEPTION_REQUIRED'
                  ? 'moved'
                  : 'success'
            }
            isBold
          >
            {d.driftStatus === 'POLICY_DRIFT_HOLD' ? 'DRIFT HOLD' : d.verdict}
          </Lozenge>
        )
      },
      { key: 'hash', content: <Code>{d.memoSha256.slice(0, 12)}...</Code> }
    ]
  }));

  const driftHead = {
    cells: [
      { key: 'time', content: 'Timestamp (UTC)' },
      { key: 'issue', content: 'Facility' },
      { key: 'source', content: 'Trigger Source' },
      { key: 'msg', content: 'Drift Details' }
    ]
  };

  const driftRows = (overview?.driftAlerts ?? []).slice(0, 15).map((a) => ({
    key: a.id,
    cells: [
      { key: 'time', content: a.timestamp.replace('T', ' ').slice(0, 19) },
      { key: 'issue', content: <Strong>{a.issueKey}</Strong> },
      { key: 'source', content: <Lozenge appearance="moved">{a.triggerSource}</Lozenge> },
      { key: 'msg', content: a.message }
    ]
  }));

  return (
    <Box xcss={pageStyle}>
      <Stack space="space.250">
        {/* Responsive Header Bar */}
        <Inline spread="space-between" alignBlock="center" space="space.150" shouldWrap>
          <Stack space="space.075">
            <Heading as="h1">CreditPulse MCP — Commercial Banking Credit Portfolio</Heading>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge
                appearance={
                  overview?.contextSource === 'teamwork_graph' ? 'inprogress' : 'default'
                }
              >
                {overview?.contextSource === 'teamwork_graph'
                  ? `Teamwork Graph Live (${overview.twgNodeCount} nodes)`
                  : 'Context: Jira/Confluence REST Fallback'}
              </Lozenge>
              <Lozenge appearance="default">
                Policy Source: {(overview?.policy.source || 'default').toUpperCase()}
              </Lozenge>
            </Inline>
          </Stack>

          <Inline space="space.100" shouldWrap>
            <LoadingButton
              appearance="primary"
              isLoading={busy === 'seed'}
              isDisabled={busy !== null}
              onClick={handleSeed}
            >
              Seed Commercial Banking Portfolio
            </LoadingButton>
            <LoadingButton
              isLoading={busy === 'refresh'}
              isDisabled={busy !== null}
              onClick={() => void loadPortfolio(true)}
            >
              Refresh Portfolio
            </LoadingButton>
          </Inline>
        </Inline>

        {/* Live Animated Operation Progress Bar */}
        {busy && (
          <Box xcss={progressBannerStyle}>
            <Stack space="space.100">
              <Text>
                <Strong>Running:</Strong> {PORTFOLIO_BUSY_COPY[busy] || 'Working...'}
              </Text>
              <ProgressBar isIndeterminate ariaLabel="Portfolio operation in progress" />
            </Stack>
          </Box>
        )}

        {banner && (
          <SectionMessage appearance={banner.appearance} title={banner.title}>
            <Text>{banner.body}</Text>
          </SectionMessage>
        )}

        {/* Responsive KPI Strip */}
        <Inline space="space.150" shouldWrap>
          <Box xcss={kpiTileStyle}>
            <Stack space="space.050">
              <Text>Total Pipeline Exposure</Text>
              <Heading as="h2">{formatUsd(kpis.totalPipelineUsd)}</Heading>
              <Text>{kpis.totalFacilities} tracked facilities</Text>
            </Stack>
          </Box>
          <Box xcss={kpiTileStyle}>
            <Stack space="space.050">
              <Text>Committee Blocked</Text>
              <Heading as="h2">{kpis.blockedCount}</Heading>
              <Lozenge appearance="removed">HARD COVENANT GATE</Lozenge>
            </Stack>
          </Box>
          <Box xcss={kpiTileStyle}>
            <Stack space="space.050">
              <Text>Exception Required</Text>
              <Heading as="h2">{kpis.exceptionCount}</Heading>
              <Lozenge appearance="moved">SOFT POLICY REVIEW</Lozenge>
            </Stack>
          </Box>
          <Box xcss={kpiTileStyle}>
            <Stack space="space.050">
              <Text>Cleared For Approval</Text>
              <Heading as="h2">{kpis.clearedCount}</Heading>
              <Lozenge appearance="success">100% COMPLIANT</Lozenge>
            </Stack>
          </Box>
          <Box xcss={kpiTileStyle}>
            <Stack space="space.050">
              <Text>Policy Drift Holds</Text>
              <Heading as="h2">{kpis.driftHoldCount}</Heading>
              <Lozenge appearance={kpis.driftHoldCount > 0 ? 'removed' : 'default'}>
                LIVE DRIFT MONITOR
              </Lozenge>
            </Stack>
          </Box>
        </Inline>

        {/* Responsive Multi-Tab Command Center */}
        <Tabs id="creditpulse-portfolio-tabs">
          <TabList>
            <Tab>Concentration & Charts</Tab>
            <Tab>Underwriting Ledger ({kpis.totalFacilities})</Tab>
            <Tab>Live Policy & Stress Lab</Tab>
            <Tab>Drift Alerts ({overview?.driftAlerts.length ?? 0})</Tab>
          </TabList>

          <TabPanel>
            <Stack space="space.200">
              {uboChartData.length > 0 && (
                <Box xcss={sectionCardStyle}>
                  <BarChart
                    data={uboChartData}
                    xAccessor="ubo"
                    yAccessor="amountMillions"
                    colorAccessor="metric"
                    title="Connected-Obligor (UBO) Exposure vs. Live Bank Cap ($M)"
                    subtitle="Aggregated across active & pending Jira facilities"
                    height={280}
                  />
                </Box>
              )}

              <Box xcss={sectionCardStyle}>
                <Stack space="space.150">
                  <Heading as="h3">Connected-Obligor (UBO) Exposure Concentration</Heading>
                  {uboRows.length > 0 ? (
                    <DynamicTable head={uboHead} rows={uboRows} />
                  ) : (
                    <EmptyState
                      header="Portfolio Empty — Ready for 1-Click Judge Seed"
                      description="Seed Helios Logistics ($2.1M active) and Vance Freight ($1.25M pending) sharing UBO-8841 to see real-time Connected-Obligor breach detection."
                      primaryAction={
                        <LoadingButton
                          appearance="primary"
                          isLoading={busy === 'seed'}
                          isDisabled={busy !== null}
                          onClick={handleSeed}
                        >
                          Seed Commercial Banking Portfolio
                        </LoadingButton>
                      }
                    />
                  )}
                </Stack>
              </Box>
            </Stack>
          </TabPanel>

          <TabPanel>
            <Box xcss={sectionCardStyle}>
              <Stack space="space.150">
                <Heading as="h3">Underwriting Decision Ledger</Heading>
                {facilitiesRows.length > 0 ? (
                  <DynamicTable head={facilitiesHead} rows={facilitiesRows} />
                ) : (
                  <Text>No underwriting decisions recorded yet. Seed the demo portfolio first.</Text>
                )}
              </Stack>
            </Box>
          </TabPanel>

          <TabPanel>
            <Stack space="space.200">
              <Box xcss={sectionCardStyle}>
                <Stack space="space.200">
                  <Heading as="h3">Live Credit Risk Policy Thresholds (Forge KVS + Drift Engine)</Heading>
                  <Text>
                    Tightening any threshold below persists immediately to Forge KVS and
                    automatically re-underwrites all tracked open facilities — flipping newly
                    breached cleared deals into <Strong>POLICY_DRIFT_HOLD</Strong>.
                  </Text>

                  <Inline space="space.200" shouldWrap>
                    <Box xcss={fieldBoxStyle}>
                      <Stack space="space.050">
                        <Label labelFor="min-dscr">Min DSCR (ratio)</Label>
                        <Textfield
                          id="min-dscr"
                          value={minDscr}
                          isInvalid={Boolean(policyErrors.min_dscr)}
                          onChange={(e) => setMinDscr(e.target.value)}
                        />
                        {policyErrors.min_dscr ? (
                          <ErrorMessage>{policyErrors.min_dscr}</ErrorMessage>
                        ) : (
                          <HelperMessage>Standard floor: 1.25x</HelperMessage>
                        )}
                      </Stack>
                    </Box>

                    <Box xcss={fieldBoxStyle}>
                      <Stack space="space.050">
                        <Label labelFor="max-ltv">Max LTV (%)</Label>
                        <Textfield
                          id="max-ltv"
                          value={maxLtv}
                          isInvalid={Boolean(policyErrors.max_ltv_pct)}
                          onChange={(e) => setMaxLtv(e.target.value)}
                        />
                        {policyErrors.max_ltv_pct ? (
                          <ErrorMessage>{policyErrors.max_ltv_pct}</ErrorMessage>
                        ) : (
                          <HelperMessage>Standard cap: 75%</HelperMessage>
                        )}
                      </Stack>
                    </Box>

                    <Box xcss={fieldBoxStyle}>
                      <Stack space="space.050">
                        <Label labelFor="max-ubo">Max Connected-Obligor USD</Label>
                        <Textfield
                          id="max-ubo"
                          value={maxUbo}
                          isInvalid={Boolean(policyErrors.max_connected_obligor_usd)}
                          onChange={(e) => setMaxUbo(e.target.value)}
                        />
                        {policyErrors.max_connected_obligor_usd ? (
                          <ErrorMessage>{policyErrors.max_connected_obligor_usd}</ErrorMessage>
                        ) : (
                          <HelperMessage>Standard cap: $3,000,000</HelperMessage>
                        )}
                      </Stack>
                    </Box>

                    <Box xcss={fieldBoxStyle}>
                      <Stack space="space.050">
                        <Label labelFor="max-sector">Max Sector Exposure USD</Label>
                        <Textfield
                          id="max-sector"
                          value={maxSector}
                          isInvalid={Boolean(policyErrors.max_sector_exposure_usd)}
                          onChange={(e) => setMaxSector(e.target.value)}
                        />
                        {policyErrors.max_sector_exposure_usd ? (
                          <ErrorMessage>{policyErrors.max_sector_exposure_usd}</ErrorMessage>
                        ) : (
                          <HelperMessage>Standard cap: $5,000,000</HelperMessage>
                        )}
                      </Stack>
                    </Box>

                    <Box xcss={fieldBoxStyle}>
                      <Stack space="space.050">
                        <Label labelFor="kyb-days">KYB Max Age (Days)</Label>
                        <Textfield
                          id="kyb-days"
                          value={kybDays}
                          isInvalid={Boolean(policyErrors.kyb_max_age_days)}
                          onChange={(e) => setKybDays(e.target.value)}
                        />
                        {policyErrors.kyb_max_age_days ? (
                          <ErrorMessage>{policyErrors.kyb_max_age_days}</ErrorMessage>
                        ) : (
                          <HelperMessage>Standard window: 180 days</HelperMessage>
                        )}
                      </Stack>
                    </Box>

                    <Box xcss={fieldBoxStyle}>
                      <Stack space="space.050">
                        <Label labelFor="four-eyes">Four-Eyes Governance Required</Label>
                        <Toggle
                          id="four-eyes"
                          isChecked={fourEyes}
                          onChange={() => setFourEyes((v) => !v)}
                        />
                        <HelperMessage>Blocks self-approved & unassigned deals</HelperMessage>
                      </Stack>
                    </Box>
                  </Inline>

                  <Inline space="space.100" shouldWrap>
                    <LoadingButton
                      appearance="primary"
                      isLoading={busy === 'policy'}
                      isDisabled={busy !== null}
                      onClick={handleSavePolicy}
                    >
                      Save Policy & Trigger Live Drift Check
                    </LoadingButton>
                    <LoadingButton
                      isLoading={busy === 'reset'}
                      isDisabled={busy !== null}
                      onClick={handleResetPolicy}
                    >
                      Reset to Bank Defaults
                    </LoadingButton>
                  </Inline>
                </Stack>
              </Box>

              <Box xcss={sectionCardStyle}>
                <Stack space="space.150">
                  <Heading as="h4">Edge-Case Stress Testing Lab</Heading>
                  <Text>
                    Optionally seed 2 additional banking edge cases into this project:
                    <Strong> Meridian MedTech Diagnostics</Strong> (240-day stale KYB —
                    EXCEPTION_REQUIRED) and <Strong>Apex Cold-Chain Freight</Strong> (0.95x DSCR +
                    Logistics Sector Cap breach — COMMITTEE_BLOCKED).
                  </Text>
                  <Inline space="space.100" shouldWrap>
                    <LoadingButton
                      appearance="subtle"
                      isLoading={busy === 'stress'}
                      isDisabled={busy !== null}
                      onClick={handleSeedStress}
                    >
                      Seed Edge-Case Stress Facilities
                    </LoadingButton>
                  </Inline>
                </Stack>
              </Box>
            </Stack>
          </TabPanel>

          <TabPanel>
            <Box xcss={sectionCardStyle}>
              <Stack space="space.150">
                <Heading as="h3">Recent Policy Drift Alerts</Heading>
                {driftRows.length > 0 ? (
                  <DynamicTable head={driftHead} rows={driftRows} />
                ) : (
                  <Text>
                    No policy drift holds triggered yet. Try tightening Max Connected-Obligor USD in
                    the Live Policy tab below an approved UBO exposure to watch CreditPulse
                    auto-hold affected facilities.
                  </Text>
                )}
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <ProjectPageApp />
  </React.StrictMode>
);
