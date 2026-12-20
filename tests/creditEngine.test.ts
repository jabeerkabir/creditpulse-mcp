import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CREDIT_POLICY,
  adfToPlainText,
  computeKybAgeDays,
  detectPolicyDrift,
  evaluateFacility,
  evaluateWorkflowGate,
  parseCreditFieldsFromText,
  parsePolicyFromConfluenceText,
  parseUsdAmount,
  validatePolicyInput
} from '../src/creditEngine';
import type { CreditPolicy, DecisionRecord, FacilityInput, PeerFacility } from '../src/types';

const REF_DATE = new Date('2026-12-20T12:00:00.000Z');

function makeHealthyFacility(overrides: Partial<FacilityInput> = {}): FacilityInput {
  return {
    issueKey: 'CRED-10',
    projectKey: 'CRED',
    summary: 'Acme Manufacturing — $1,000,000 Term Loan',
    borrowerName: 'Acme Manufacturing LLC',
    uboId: 'UBO-1001',
    uboName: 'Elena Vance',
    sector: 'Manufacturing',
    requestedFacilityUsd: 1_000_000,
    netOperatingIncomeUsd: 350_000,
    annualDebtServiceUsd: 200_000, // DSCR = 1.75x
    collateralValueUsd: 2_000_000, // LTV = 50.0%
    kybVerifiedDate: '2026-11-15', // 35 days old
    originatorAccountId: 'user-originator-1',
    approverAccountId: 'user-approver-2',
    facilityStatus: 'Pending',
    ...overrides
  };
}

describe('CreditPulse Deterministic Underwriting Engine', () => {
  it('1. clears a fully compliant facility with score 100 and CLEARED_FOR_APPROVAL', () => {
    const res = evaluateFacility(makeHealthyFacility(), [], DEFAULT_CREDIT_POLICY, {
      referenceDate: REF_DATE,
      contextSource: 'teamwork_graph',
      twgNodeCount: 5
    });

    expect(res.verdict).toBe('CLEARED_FOR_APPROVAL');
    expect(res.score).toBe(100);
    expect(res.dscr).toBe(1.75);
    expect(res.ltvPct).toBe(50);
    expect(res.breachedCovenants).toHaveLength(0);
    expect(res.covenants.every((c) => c.passed)).toBe(true);
    expect(res.contextSource).toBe('teamwork_graph');
    expect(res.twgNodeCount).toBe(5);
  });

  it('2. catches the exact Vance Freight demo scenario: healthy DSCR (1.38x) but hidden Connected-UBO ($3.35M), LTV (83.3%), and Four-Eyes breach', () => {
    const heliosPeer: PeerFacility = {
      issueKey: 'CRED-1',
      borrowerName: 'Helios Logistics LLC',
      uboId: 'UBO-8841',
      sector: 'Logistics',
      facilityUsd: 2_100_000,
      facilityStatus: 'Active'
    };

    const vanceFacility = makeHealthyFacility({
      issueKey: 'CRED-2',
      borrowerName: 'Vance Freight Holdings',
      uboId: 'UBO-8841',
      uboName: 'Marcus Vance',
      sector: 'Logistics',
      requestedFacilityUsd: 1_250_000,
      netOperatingIncomeUsd: 290_000,
      annualDebtServiceUsd: 210_000, // DSCR = 1.38x (PASS)
      collateralValueUsd: 1_500_000, // LTV = 83.3% (BREACH)
      kybVerifiedDate: '2026-11-05', // 45 days old (PASS)
      originatorAccountId: 'rm-101',
      approverAccountId: 'rm-101' // Self-approval (BREACH)
    });

    const res = evaluateFacility(vanceFacility, [heliosPeer], DEFAULT_CREDIT_POLICY, {
      referenceDate: REF_DATE
    });

    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    expect(res.dscr).toBe(1.38);
    expect(res.ltvPct).toBe(83.3);
    expect(res.existingUboExposureUsd).toBe(2_100_000);
    expect(res.totalUboExposureUsd).toBe(3_350_000);
    expect(res.score).toBe(25); // 100 - 30 (UBO) - 25 (Four-Eyes) - 20 (LTV)

    const dscrCov = res.covenants.find((c) => c.key === 'DSCR')!;
    const uboCov = res.covenants.find((c) => c.key === 'CONNECTED_OBLIGOR')!;
    const ltvCov = res.covenants.find((c) => c.key === 'LTV')!;
    const fourEyesCov = res.covenants.find((c) => c.key === 'FOUR_EYES')!;

    expect(dscrCov.passed).toBe(true);
    expect(uboCov.passed).toBe(false);
    expect(uboCov.breachUsd).toBe(350_000);
    expect(ltvCov.passed).toBe(false);
    expect(ltvCov.breachUsd).toBe(125_000); // $1,250,000 - $1,125,000 (75% of $1.5M)
    expect(fourEyesCov.passed).toBe(false);

    // Counter-terms math: max compliant = min($1,125,000 LTV, $900,000 UBO) = $900,000; safe offer = $850,000
    expect(res.counterTerms.maxCompliantFacilityUsd).toBe(900_000);
    expect(res.counterTerms.suggestedFacilityUsd).toBe(850_000);
    expect(res.counterTerms.requiredFacilityReductionUsd).toBe(350_000);
    expect(res.counterTerms.needsIndependentApprover).toBe(true);
  });

  it('3. flips Vance Freight to CLEARED_FOR_APPROVAL (100/100) when $850K safe counter-terms + independent approver are applied', () => {
    const heliosPeer: PeerFacility = {
      issueKey: 'CRED-1',
      borrowerName: 'Helios Logistics LLC',
      uboId: 'UBO-8841',
      sector: 'Logistics',
      facilityUsd: 2_100_000,
      facilityStatus: 'Active'
    };

    const remediated = makeHealthyFacility({
      issueKey: 'CRED-2',
      borrowerName: 'Vance Freight Holdings',
      uboId: 'UBO-8841',
      sector: 'Logistics',
      requestedFacilityUsd: 850_000,
      netOperatingIncomeUsd: 290_000,
      annualDebtServiceUsd: 210_000,
      collateralValueUsd: 1_500_000, // LTV = 56.7%
      kybVerifiedDate: '2026-11-05',
      originatorAccountId: 'rm-101',
      approverAccountId: 'credit-officer-independent-02'
    });

    const res = evaluateFacility(remediated, [heliosPeer], DEFAULT_CREDIT_POLICY, {
      referenceDate: REF_DATE
    });

    expect(res.verdict).toBe('CLEARED_FOR_APPROVAL');
    expect(res.score).toBe(100);
    expect(res.totalUboExposureUsd).toBe(2_950_000);
    expect(res.ltvPct).toBe(56.7);
    expect(res.breachedCovenants).toHaveLength(0);
  });

  it('4. blocks DSCR below policy minimum (1.25x) and calculates exact NOI / debt service remediation', () => {
    const res = evaluateFacility(
      makeHealthyFacility({
        netOperatingIncomeUsd: 200_000,
        annualDebtServiceUsd: 200_000 // DSCR = 1.00x
      }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );

    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    expect(res.dscr).toBe(1.0);
    const cov = res.covenants.find((c) => c.key === 'DSCR')!;
    expect(cov.passed).toBe(false);
    expect(cov.remediation).toContain('$50,000'); // needs $250k NOI -> +$50k
    expect(cov.remediation).toContain('$160,000'); // max debt service $200k / 1.25 = $160k
  });

  it('5. passes exact DSCR boundary at 1.25x', () => {
    const res = evaluateFacility(
      makeHealthyFacility({
        netOperatingIncomeUsd: 250_000,
        annualDebtServiceUsd: 200_000
      }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );
    expect(res.dscr).toBe(1.25);
    expect(res.covenants.find((c) => c.key === 'DSCR')!.passed).toBe(true);
  });

  it('6. handles zero annual debt service safely without NaN or Infinity', () => {
    const res = evaluateFacility(
      makeHealthyFacility({ annualDebtServiceUsd: 0 }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );
    expect(res.dscr).toBe(0);
    expect(res.covenants.find((c) => c.key === 'DSCR')!.passed).toBe(false);
  });

  it('7. blocks LTV above 75% and computes both facility reduction and extra collateral USD', () => {
    const res = evaluateFacility(
      makeHealthyFacility({
        requestedFacilityUsd: 1_800_000,
        collateralValueUsd: 2_000_000 // 90% LTV
      }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );

    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    expect(res.ltvPct).toBe(90);
    const ltv = res.covenants.find((c) => c.key === 'LTV')!;
    expect(ltv.passed).toBe(false);
    expect(ltv.breachUsd).toBe(300_000); // $1.8M - $1.5M
    expect(res.counterTerms.extraCollateralRequiredUsd).toBe(400_000); // needs $2.4M collateral
    expect(ltv.remediation).toContain('$300,000');
    expect(ltv.remediation).toContain('$400,000');
  });

  it('8. passes exact LTV boundary at 75.0%', () => {
    const res = evaluateFacility(
      makeHealthyFacility({
        requestedFacilityUsd: 1_500_000,
        collateralValueUsd: 2_000_000
      }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );
    expect(res.ltvPct).toBe(75);
    expect(res.covenants.find((c) => c.key === 'LTV')!.passed).toBe(true);
  });

  it('9. aggregates connected-obligor exposure across 3+ active tickets sharing UBO_ID case-insensitively', () => {
    const peers: PeerFacility[] = [
      { issueKey: 'CRED-1', borrowerName: 'Alpha Co', uboId: 'ubo-900', sector: 'Tech', facilityUsd: 1_000_000, facilityStatus: 'Active' },
      { issueKey: 'CRED-2', borrowerName: 'Beta Co', uboId: 'UBO-900', sector: 'Retail', facilityUsd: 1_200_000, facilityStatus: 'Approved' },
      { issueKey: 'CRED-3', borrowerName: 'Gamma Co', uboId: 'UBO-900', sector: 'Tech', facilityUsd: 500_000, facilityStatus: 'Closed' }, // Excluded
      { issueKey: 'CRED-4', borrowerName: 'Delta Co', uboId: 'UBO-900', sector: 'Tech', facilityUsd: 900_000, facilityStatus: 'Declined' } // Excluded
    ];

    const res = evaluateFacility(
      makeHealthyFacility({
        issueKey: 'CRED-5',
        uboId: 'UBO-900',
        requestedFacilityUsd: 1_100_000,
        collateralValueUsd: 3_000_000
      }),
      peers,
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );

    expect(res.existingUboExposureUsd).toBe(2_200_000); // Closed & Declined ignored
    expect(res.totalUboExposureUsd).toBe(3_300_000);
    expect(res.connectedPeers).toHaveLength(2);
    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    expect(res.covenants.find((c) => c.key === 'CONNECTED_OBLIGOR')!.breachUsd).toBe(300_000);
  });

  it('10. excludes self from peer facilities so active deals are never double-counted', () => {
    const selfAsPeer: PeerFacility = {
      issueKey: 'CRED-10',
      borrowerName: 'Acme Manufacturing LLC',
      uboId: 'UBO-1001',
      sector: 'Manufacturing',
      facilityUsd: 1_000_000,
      facilityStatus: 'Active'
    };

    const res = evaluateFacility(makeHealthyFacility(), [selfAsPeer], DEFAULT_CREDIT_POLICY, {
      referenceDate: REF_DATE
    });

    expect(res.existingUboExposureUsd).toBe(0);
    expect(res.totalUboExposureUsd).toBe(1_000_000);
    expect(res.existingSectorExposureUsd).toBe(0);
    expect(res.totalSectorExposureUsd).toBe(1_000_000);
  });

  it('11. blocks sector exposure breaches across unrelated UBOs in the same sector', () => {
    const peers: PeerFacility[] = [
      { issueKey: 'CRED-1', borrowerName: 'Port Logistics', uboId: 'UBO-A', sector: 'Logistics', facilityUsd: 2_400_000, facilityStatus: 'Active' },
      { issueKey: 'CRED-2', borrowerName: 'Rail Freight', uboId: 'UBO-B', sector: 'logistics', facilityUsd: 2_100_000, facilityStatus: 'Active' }
    ];

    const res = evaluateFacility(
      makeHealthyFacility({
        issueKey: 'CRED-3',
        uboId: 'UBO-C',
        sector: 'Logistics',
        requestedFacilityUsd: 1_000_000,
        collateralValueUsd: 2_000_000
      }),
      peers,
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );

    expect(res.totalUboExposureUsd).toBe(1_000_000);
    expect(res.totalSectorExposureUsd).toBe(5_500_000);
    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    const secCov = res.covenants.find((c) => c.key === 'SECTOR_EXPOSURE')!;
    expect(secCov.passed).toBe(false);
    expect(secCov.breachUsd).toBe(500_000);
    expect(res.counterTerms.maxCompliantFacilityUsd).toBe(500_000);
  });

  it('12. flags stale KYB (>180 days) as EXCEPTION_REQUIRED when all hard covenants pass', () => {
    const res = evaluateFacility(
      makeHealthyFacility({
        kybVerifiedDate: '2026-05-01' // 233 days before 2026-12-20
      }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );

    expect(res.kybAgeDays).toBe(233);
    expect(res.verdict).toBe('EXCEPTION_REQUIRED');
    expect(res.score).toBe(85);
    expect(res.counterTerms.needsKybRefresh).toBe(true);
    const kyb = res.covenants.find((c) => c.key === 'KYB_FRESHNESS')!;
    expect(kyb.passed).toBe(false);
    expect(kyb.remediation).toContain('53 days');
  });

  it('13. flags missing or malformed KYB date cleanly', () => {
    const res = evaluateFacility(
      makeHealthyFacility({ kybVerifiedDate: '' }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );
    expect(res.kybAgeDays).toBeNull();
    expect(res.verdict).toBe('EXCEPTION_REQUIRED');
    expect(res.covenants.find((c) => c.key === 'KYB_FRESHNESS')!.passed).toBe(false);
  });

  it('14. hard-blocks Four-Eyes self-approval even when all financial metrics pass', () => {
    const res = evaluateFacility(
      makeHealthyFacility({
        originatorAccountId: 'acct-777',
        approverAccountId: 'acct-777'
      }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );

    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    expect(res.score).toBe(75);
    const cov = res.covenants.find((c) => c.key === 'FOUR_EYES')!;
    expect(cov.passed).toBe(false);
    expect(cov.actualDisplay).toContain('Self-Approval');
  });

  it('15. hard-blocks Four-Eyes when approver is unassigned', () => {
    const res = evaluateFacility(
      makeHealthyFacility({ approverAccountId: '' }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );

    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    const cov = res.covenants.find((c) => c.key === 'FOUR_EYES')!;
    expect(cov.passed).toBe(false);
    expect(cov.actualDisplay).toContain('Unassigned');
  });

  it('16. allows self-approval only when four_eyes_required is explicitly false in policy', () => {
    const relaxedPolicy: CreditPolicy = { ...DEFAULT_CREDIT_POLICY, four_eyes_required: false };
    const res = evaluateFacility(
      makeHealthyFacility({ originatorAccountId: 'acct-1', approverAccountId: 'acct-1' }),
      [],
      relaxedPolicy,
      { referenceDate: REF_DATE }
    );
    expect(res.verdict).toBe('CLEARED_FOR_APPROVAL');
    expect(res.covenants.find((c) => c.key === 'FOUR_EYES')!.passed).toBe(true);
  });

  it('17. produces deterministic 64-char SHA-256 hash embedded in Credit Committee Memo', () => {
    const r1 = evaluateFacility(makeHealthyFacility(), [], DEFAULT_CREDIT_POLICY, {
      referenceDate: REF_DATE
    });
    const r2 = evaluateFacility(makeHealthyFacility(), [], DEFAULT_CREDIT_POLICY, {
      referenceDate: REF_DATE
    });
    expect(r1.memoSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(r1.memoSha256).toBe(r2.memoSha256);
    expect(r1.creditMemoMarkdown).toContain(r1.memoSha256);
    expect(r1.creditMemoMarkdown).toContain('CreditPulse Committee Decision Memo');
  });

  it('18. parses USD amounts in $1,250,000, $2.1M, 850K, and plain numeric formats', () => {
    expect(parseUsdAmount('$1,250,000')).toBe(1_250_000);
    expect(parseUsdAmount('$2.1M')).toBe(2_100_000);
    expect(parseUsdAmount('850K')).toBe(850_000);
    expect(parseUsdAmount('3000000')).toBe(3_000_000);
    expect(parseUsdAmount(undefined)).toBe(0);
  });

  it('19. converts Jira REST v3 ADF JSON documents to structured text and parses all banking fields', () => {
    const adfDoc = {
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Borrower Name: Vance Freight Holdings' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'UBO_ID: UBO-8841 (Marcus Vance)' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Sector: Logistics' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Requested Facility USD: $1,250,000' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Net Operating Income USD: $290,000' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Annual Debt Service USD: $210,000' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Collateral Value USD: $1,500,000' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'KYB Verified Date: 2026-11-05' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Originator Account ID: rm-01' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Credit Approver Account ID: unassigned' }] }
      ]
    };

    const plain = adfToPlainText(adfDoc);
    expect(plain).toContain('UBO_ID: UBO-8841');

    const parsed = parseCreditFieldsFromText({
      issueKey: 'CRED-2',
      projectKey: 'CRED',
      summary: 'Vance Freight Holdings — $1,250,000 Working Capital Request',
      description: adfDoc
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.borrowerName).toBe('Vance Freight Holdings');
    expect(parsed!.uboId).toBe('UBO-8841');
    expect(parsed!.uboName).toBe('Marcus Vance');
    expect(parsed!.requestedFacilityUsd).toBe(1_250_000);
    expect(parsed!.netOperatingIncomeUsd).toBe(290_000);
    expect(parsed!.annualDebtServiceUsd).toBe(210_000);
    expect(parsed!.collateralValueUsd).toBe(1_500_000);
    expect(parsed!.kybVerifiedDate).toBe('2026-11-05');
    expect(parsed!.originatorAccountId).toBe('rm-01');
    expect(parsed!.approverAccountId).toBe('');
  });

  it('20. returns null for non-credit Jira tickets so regular issues are unaffected', () => {
    const parsed = parseCreditFieldsFromText({
      issueKey: 'ENG-42',
      summary: 'Fix dark mode button alignment',
      description: 'Update padding on login modal button.'
    });
    expect(parsed).toBeNull();
  });

  it('21. parses live Credit Risk Policy rules from Confluence storage HTML table', () => {
    const confluenceHtml = `
      <h2>Bank Policy</h2>
      <table><tbody>
        <tr><td>Min DSCR</td><td>1.35x</td></tr>
        <tr><td>Max LTV</td><td>70%</td></tr>
        <tr><td>Max Connected-Obligor Cap</td><td>$2,500,000</td></tr>
        <tr><td>Max Sector Exposure</td><td>$4,000,000</td></tr>
        <tr><td>KYB Max Age Days</td><td>120</td></tr>
        <tr><td>Four-Eyes Required</td><td>true</td></tr>
      </tbody></table>
    `;

    const policy = parsePolicyFromConfluenceText(confluenceHtml, DEFAULT_CREDIT_POLICY, {
      pageId: '998877',
      pageTitle: 'CreditPulse Commercial Credit Risk Policy'
    });

    expect(policy.source).toBe('confluence');
    expect(policy.confluencePageId).toBe('998877');
    expect(policy.min_dscr).toBe(1.35);
    expect(policy.max_ltv_pct).toBe(70);
    expect(policy.max_connected_obligor_usd).toBe(2_500_000);
    expect(policy.max_sector_exposure_usd).toBe(4_000_000);
    expect(policy.kyb_max_age_days).toBe(120);
    expect(policy.four_eyes_required).toBe(true);
  });

  it('22. workflow validator blocks COMMITTEE_BLOCKED with exact breached covenants message', () => {
    const blocked = evaluateFacility(
      makeHealthyFacility({ approverAccountId: 'user-originator-1' }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );

    const gate = evaluateWorkflowGate(blocked);
    expect(gate.result).toBe(false);
    expect(gate.errorMessage).toContain('CreditPulse Blocked:');
    expect(gate.errorMessage).toContain('Four-Eyes');
  });

  it('23. workflow validator passes CLEARED_FOR_APPROVAL and null non-credit records', () => {
    const cleared = evaluateFacility(makeHealthyFacility(), [], DEFAULT_CREDIT_POLICY, {
      referenceDate: REF_DATE
    });
    expect(evaluateWorkflowGate(cleared)).toEqual({ result: true });
    expect(evaluateWorkflowGate(null)).toEqual({ result: true });
  });

  it('24. workflow validator blocks POLICY_DRIFT_HOLD with drift hold message', () => {
    const gate = evaluateWorkflowGate({
      verdict: 'COMMITTEE_BLOCKED',
      driftStatus: 'POLICY_DRIFT_HOLD',
      breachedCovenants: ['Connected-Obligor Cap (UBO-8841): $2,950,000 (limit <= $2,500,000)'],
      driftReason: 'Policy tightened to $2,500,000 cap'
    });

    expect(gate.result).toBe(false);
    expect(gate.errorMessage).toContain('CreditPulse Policy Drift Hold:');
    expect(gate.errorMessage).toContain('$2,500,000');
  });

  it('25. detects policy drift when a previously cleared deal breaches a tightened bank cap', () => {
    const heliosPeer: PeerFacility = {
      issueKey: 'CRED-1',
      borrowerName: 'Helios Logistics LLC',
      uboId: 'UBO-8841',
      sector: 'Logistics',
      facilityUsd: 2_100_000,
      facilityStatus: 'Active'
    };

    const clearedVance = makeHealthyFacility({
      issueKey: 'CRED-2',
      borrowerName: 'Vance Freight Holdings',
      uboId: 'UBO-8841',
      sector: 'Logistics',
      requestedFacilityUsd: 850_000,
      collateralValueUsd: 1_500_000
    });

    const initialDecision: DecisionRecord = evaluateFacility(
      clearedVance,
      [heliosPeer],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );
    expect(initialDecision.verdict).toBe('CLEARED_FOR_APPROVAL');

    // Bank tightens Max Connected-Obligor Cap from $3.0M to $2.5M
    const tighterPolicy: CreditPolicy = {
      ...DEFAULT_CREDIT_POLICY,
      max_connected_obligor_usd: 2_500_000
    };
    const reEval = evaluateFacility(clearedVance, [heliosPeer], tighterPolicy, {
      referenceDate: REF_DATE
    });

    const { record, driftAlert } = detectPolicyDrift(
      initialDecision,
      reEval,
      'confluence_policy_updated'
    );

    expect(record.driftStatus).toBe('POLICY_DRIFT_HOLD');
    expect(record.verdict).toBe('COMMITTEE_BLOCKED');
    expect(driftAlert).not.toBeNull();
    expect(driftAlert!.issueKey).toBe('CRED-2');
    expect(driftAlert!.previousVerdict).toBe('CLEARED_FOR_APPROVAL');
    expect(driftAlert!.triggerSource).toBe('confluence_policy_updated');
    expect(evaluateWorkflowGate(record).result).toBe(false);
  });

  it('26. clears POLICY_DRIFT_HOLD once facility is remediated back into full compliance', () => {
    const heldRecord: DecisionRecord = {
      ...evaluateFacility(
        makeHealthyFacility({ approverAccountId: '' }),
        [],
        DEFAULT_CREDIT_POLICY,
        { referenceDate: REF_DATE }
      ),
      driftStatus: 'POLICY_DRIFT_HOLD',
      driftReason: 'Prior policy tightening hold'
    };

    const remediatedEval = evaluateFacility(makeHealthyFacility(), [], DEFAULT_CREDIT_POLICY, {
      referenceDate: REF_DATE
    });

    const { record, driftAlert } = detectPolicyDrift(heldRecord, remediatedEval, 'jira_issue_updated');
    expect(record.verdict).toBe('CLEARED_FOR_APPROVAL');
    expect(record.driftStatus).toBe('NONE');
    expect(driftAlert).toBeNull();
  });

  it('27. computes KYB age days safely including future dates clamped to 0', () => {
    expect(computeKybAgeDays('2026-12-20', REF_DATE)).toBe(0);
    expect(computeKybAgeDays('2026-12-25', REF_DATE)).toBe(0);
    expect(computeKybAgeDays('2026-11-20', REF_DATE)).toBe(30);
    expect(computeKybAgeDays('not-a-date', REF_DATE)).toBeNull();
  });

  it('33. validates clean banking policy thresholds and strips currency symbols/commas', () => {
    const res = validatePolicyInput({
      min_dscr: '1.30',
      max_ltv_pct: '70',
      max_connected_obligor_usd: '$2,500,000',
      max_sector_exposure_usd: '$4,500,000',
      kyb_max_age_days: '120',
      four_eyes_required: true
    });
    expect(res.valid).toBe(true);
    expect(res.sanitized).toEqual({
      min_dscr: 1.3,
      max_ltv_pct: 70,
      max_connected_obligor_usd: 2_500_000,
      max_sector_exposure_usd: 4_500_000,
      kyb_max_age_days: 120,
      four_eyes_required: true
    });
  });

  it('34. rejects negative DSCR, LTV > 100%, sector cap < UBO cap, and non-integer KYB days', () => {
    const res = validatePolicyInput({
      min_dscr: '-0.5',
      max_ltv_pct: '125',
      max_connected_obligor_usd: '4000000',
      max_sector_exposure_usd: '2000000',
      kyb_max_age_days: '90.5',
      four_eyes_required: true
    });
    expect(res.valid).toBe(false);
    expect(res.errors.min_dscr).toBeDefined();
    expect(res.errors.max_ltv_pct).toBeDefined();
    expect(res.errors.max_sector_exposure_usd).toBeDefined();
    expect(res.errors.kyb_max_age_days).toBeDefined();
  });

  it('35. catches zero collateral value cleanly without division-by-zero NaN', () => {
    const res = evaluateFacility(
      makeHealthyFacility({ collateralValueUsd: 0 }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );
    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    const ltv = res.covenants.find((c) => c.key === 'LTV')!;
    expect(ltv.passed).toBe(false);
    expect(ltv.actualDisplay).toBe('No Collateral');
  });

  it('36. evaluates stress edge case #1 (Meridian MedTech 240d stale KYB) as EXCEPTION_REQUIRED', () => {
    const res = evaluateFacility(
      makeHealthyFacility({
        issueKey: 'CRED-3',
        borrowerName: 'Meridian MedTech Diagnostics',
        uboId: 'UBO-4410',
        sector: 'Healthcare',
        requestedFacilityUsd: 650_000,
        netOperatingIncomeUsd: 240_000,
        annualDebtServiceUsd: 123_000,
        collateralValueUsd: 1_200_000,
        kybVerifiedDate: '2026-04-24',
        originatorAccountId: 'rm-01',
        approverAccountId: 'credit-officer-independent-04'
      }),
      [],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );
    expect(res.verdict).toBe('EXCEPTION_REQUIRED');
    expect(res.score).toBe(85);
    expect(res.dscr).toBe(1.95);
    expect(res.ltvPct).toBe(54.2);
  });

  it('37. evaluates stress edge case #2 (Apex Cold-Chain 0.95x DSCR + Logistics Sector Cap breach) as COMMITTEE_BLOCKED', () => {
    const heliosPeer: PeerFacility = {
      issueKey: 'CRED-1',
      borrowerName: 'Helios Logistics LLC',
      uboId: 'UBO-8841',
      sector: 'Logistics',
      facilityUsd: 2_100_000,
      facilityStatus: 'Active'
    };
    const res = evaluateFacility(
      makeHealthyFacility({
        issueKey: 'CRED-4',
        borrowerName: 'Apex Cold-Chain Freight',
        uboId: 'UBO-9920',
        sector: 'Logistics',
        requestedFacilityUsd: 2_950_000,
        netOperatingIncomeUsd: 210_000,
        annualDebtServiceUsd: 220_000,
        collateralValueUsd: 4_200_000,
        kybVerifiedDate: '2026-12-01',
        originatorAccountId: 'rm-01',
        approverAccountId: 'credit-officer-independent-05'
      }),
      [heliosPeer],
      DEFAULT_CREDIT_POLICY,
      { referenceDate: REF_DATE }
    );
    expect(res.verdict).toBe('COMMITTEE_BLOCKED');
    expect(res.dscr).toBe(0.95);
    expect(res.totalSectorExposureUsd).toBe(5_050_000);
    expect(res.covenants.find((c) => c.key === 'DSCR')!.passed).toBe(false);
    expect(res.covenants.find((c) => c.key === 'SECTOR_EXPOSURE')!.passed).toBe(false);
    expect(res.covenants.find((c) => c.key === 'CONNECTED_OBLIGOR')!.passed).toBe(true);
    expect(res.covenants.find((c) => c.key === 'LTV')!.passed).toBe(true);
  });

  it('38. excludes Credit Committee Exception subtasks from facility parsing so exposure is never double-counted', () => {
    const exceptionSubtask = parseCreditFieldsFromText({
      issueKey: 'DESIGN-12',
      projectKey: 'DESIGN',
      summary: 'Credit Committee Exception — Vance Freight Holdings (DESIGN-9)',
      description: 'Borrower: Vance Freight Holdings\nUBO_ID: UBO-8841\nRequested Facility USD: $1,250,000',
      isSubtask: true,
      labels: ['creditpulse-exception']
    });
    expect(exceptionSubtask).toBeNull();

    const exceptionStandardTask = parseCreditFieldsFromText({
      issueKey: 'DESIGN-13',
      projectKey: 'DESIGN',
      summary: 'Credit Committee Exception — Vance Freight Holdings (DESIGN-9)',
      description: 'UBO_ID: UBO-8841\nRequested Facility USD: $1,250,000',
      isSubtask: false,
      labels: ['creditpulse-exception']
    });
    expect(exceptionStandardTask).toBeNull();
  });
});
