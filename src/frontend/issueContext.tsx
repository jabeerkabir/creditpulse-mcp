import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Inline,
  Lozenge,
  ProgressBar,
  Stack,
  Strong,
  Text,
  xcss
} from '@forge/react';
import { events } from '@forge/bridge';
import { callResolver } from './bridge';
import type { DecisionRecord } from '../types';

const containerStyle = xcss({
  padding: 'space.100',
  width: '100%'
});

function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function getBadgeConfig(decision: DecisionRecord): {
  appearance: 'removed' | 'moved' | 'success' | 'default';
  label: string;
} {
  if (decision.driftStatus === 'POLICY_DRIFT_HOLD') {
    return { appearance: 'removed', label: 'DRIFT HOLD' };
  }
  if (decision.verdict === 'COMMITTEE_BLOCKED') {
    const hasUboBreach = decision.covenants.some(
      (c) => c.key === 'CONNECTED_OBLIGOR' && !c.passed
    );
    return {
      appearance: 'removed',
      label: hasUboBreach ? 'BLOCKED • UBO BREACH' : `BLOCKED • ${decision.score}/100`
    };
  }
  if (decision.verdict === 'EXCEPTION_REQUIRED') {
    return { appearance: 'moved', label: `EXCEPTION • ${decision.score}/100` };
  }
  return { appearance: 'success', label: `CLEARED • ${decision.score}/100` };
}

const IssueContextApp = () => {
  const [loading, setLoading] = useState(true);
  const [decision, setDecision] = useState<DecisionRecord | null>(null);

  useEffect(() => {
    let mounted = true;
    let currentKey: string | undefined;

    callResolver<{ decision: DecisionRecord | null }>('getIssueContextBadge')
      .then((res) => {
        if (mounted) {
          const d = res?.decision ?? null;
          currentKey = d?.issueKey;
          setDecision(d);
          setLoading(false);
        }
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });

    let unsub: { unsubscribe?: () => void } | undefined;
    void events
      .on('creditpulse:decision-updated', (payload?: { decision?: DecisionRecord }) => {
        const incoming = payload?.decision;
        if (!mounted || !incoming) return;
        if (!currentKey || incoming.issueKey.toUpperCase() === currentKey.toUpperCase()) {
          currentKey = incoming.issueKey;
          setDecision(incoming);
          setLoading(false);
        }
      })
      .then((subscription) => {
        unsub = subscription;
      });

    return () => {
      mounted = false;
      unsub?.unsubscribe?.();
    };
  }, []);

  if (loading) {
    return (
      <Box xcss={containerStyle}>
        <Stack space="space.100">
          <Text>Evaluating CreditPulse gate...</Text>
          <ProgressBar isIndeterminate ariaLabel="Evaluating CreditPulse gate" />
        </Stack>
      </Box>
    );
  }

  if (!decision) {
    return (
      <Box xcss={containerStyle}>
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance="default">NO CREDIT DATA</Lozenge>
          </Inline>
          <Text>Open CreditPulse panel to underwrite or seed demo.</Text>
        </Stack>
      </Box>
    );
  }

  const badge = getBadgeConfig(decision);
  const uboRatio =
    decision.policySnapshot.max_connected_obligor_usd > 0
      ? Math.min(
          1,
          decision.totalUboExposureUsd / decision.policySnapshot.max_connected_obligor_usd
        )
      : 1;

  return (
    <Box xcss={containerStyle}>
      <Stack space="space.100">
        <Inline space="space.075" alignBlock="center" shouldWrap>
          <Lozenge appearance={badge.appearance} isBold>
            {badge.label}
          </Lozenge>
          <Lozenge
            appearance={decision.contextSource === 'teamwork_graph' ? 'inprogress' : 'default'}
          >
            {decision.contextSource === 'teamwork_graph' ? 'TWG LIVE' : 'REST'}
          </Lozenge>
        </Inline>

        <Stack space="space.050">
          <Text>
            <Strong>Score:</Strong> {decision.score}/100
          </Text>
          <ProgressBar
            value={Math.max(0, Math.min(1, decision.score / 100))}
            appearance={decision.score === 100 ? 'success' : 'default'}
            ariaLabel={`CreditPulse Score ${decision.score} out of 100`}
          />
        </Stack>

        <Text>
          <Strong>DSCR:</Strong> {decision.dscr.toFixed(2)}x | <Strong>LTV:</Strong>{' '}
          {decision.ltvPct.toFixed(1)}%
        </Text>

        <Stack space="space.050">
          <Text>
            <Strong>UBO ({decision.uboId}):</Strong> {formatUsd(decision.totalUboExposureUsd)} /{' '}
            {formatUsd(decision.policySnapshot.max_connected_obligor_usd)}
          </Text>
          <ProgressBar
            value={uboRatio}
            appearance={
              decision.totalUboExposureUsd <= decision.policySnapshot.max_connected_obligor_usd
                ? 'success'
                : 'default'
            }
            ariaLabel="Connected UBO Cap Utilization"
          />
        </Stack>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <IssueContextApp />
  </React.StrictMode>
);
