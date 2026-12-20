export type ContextSource = 'teamwork_graph' | 'rest_fallback';

export type UnderwritingVerdict =
  | 'COMMITTEE_BLOCKED'
  | 'EXCEPTION_REQUIRED'
  | 'CLEARED_FOR_APPROVAL';

export type DriftStatus = 'NONE' | 'POLICY_DRIFT_HOLD';

export type FacilityStatus = 'Active' | 'Pending' | 'Approved' | 'Closed' | 'Declined';

export type CovenantKey =
  | 'DSCR'
  | 'LTV'
  | 'CONNECTED_OBLIGOR'
  | 'SECTOR_EXPOSURE'
  | 'KYB_FRESHNESS'
  | 'FOUR_EYES';

export interface CreditPolicy {
  min_dscr: number;
  max_ltv_pct: number;
  max_connected_obligor_usd: number;
  max_sector_exposure_usd: number;
  kyb_max_age_days: number;
  four_eyes_required: boolean;
  source: 'default' | 'kvs' | 'confluence';
  confluencePageId?: string;
  confluencePageTitle?: string;
  updatedAt: string;
}

export interface FacilityInput {
  issueKey: string;
  projectKey?: string;
  summary?: string;
  borrowerName: string;
  uboId: string;
  uboName?: string;
  sector: string;
  requestedFacilityUsd: number;
  netOperatingIncomeUsd: number;
  annualDebtServiceUsd: number;
  collateralValueUsd: number;
  kybVerifiedDate: string; // ISO YYYY-MM-DD
  originatorAccountId: string;
  approverAccountId: string;
  facilityStatus: FacilityStatus;
  jiraStatus?: string;
}

export interface PeerFacility {
  issueKey: string;
  borrowerName: string;
  uboId: string;
  sector: string;
  facilityUsd: number;
  facilityStatus: FacilityStatus;
  jiraStatus?: string;
}

export interface CovenantCheck {
  key: CovenantKey;
  label: string;
  passed: boolean;
  severity: 'HARD' | 'SOFT';
  actualDisplay: string;
  limitDisplay: string;
  actualNumeric: number | null;
  limitNumeric: number | null;
  breachUsd?: number;
  delta?: number;
  remediation: string;
}

export interface CounterTermsRecommendation {
  maxCompliantFacilityUsd: number;
  suggestedFacilityUsd: number;
  requiredFacilityReductionUsd: number;
  extraCollateralRequiredUsd: number;
  needsIndependentApprover: boolean;
  needsKybRefresh: boolean;
  summary: string;
}

export interface UnderwritingResult {
  issueKey: string;
  projectKey?: string;
  borrowerName: string;
  uboId: string;
  uboName?: string;
  sector: string;
  requestedFacilityUsd: number;
  dscr: number;
  ltvPct: number;
  existingUboExposureUsd: number;
  totalUboExposureUsd: number;
  existingSectorExposureUsd: number;
  totalSectorExposureUsd: number;
  kybAgeDays: number | null;
  score: number;
  verdict: UnderwritingVerdict;
  driftStatus: DriftStatus;
  covenants: CovenantCheck[];
  breachedCovenants: string[];
  connectedPeers: PeerFacility[];
  counterTerms: CounterTermsRecommendation;
  policySnapshot: CreditPolicy;
  contextSource: ContextSource;
  twgNodeCount: number;
  creditMemoMarkdown: string;
  memoSha256: string;
  evaluatedAt: string;
}

export interface DecisionRecord extends UnderwritingResult {
  driftReason?: string;
  driftDetectedAt?: string;
  exceptionIssueKey?: string;
  memoPostedAt?: string;
}

export interface DriftAlert {
  id: string;
  issueKey: string;
  borrowerName: string;
  previousVerdict: UnderwritingVerdict;
  newVerdict: UnderwritingVerdict;
  triggerSource: 'jira_issue_updated' | 'confluence_policy_updated' | 'policy_editor';
  breachedCovenants: string[];
  message: string;
  timestamp: string;
}

export interface WorkflowValidatorResult {
  result: boolean;
  errorMessage?: string;
}

export interface ExposureSummary {
  filterUboId?: string;
  filterSector?: string;
  projectKey?: string;
  policy: CreditPolicy;
  contextSource: ContextSource;
  twgNodeCount: number;
  uboConcentrations: Array<{
    uboId: string;
    totalExposureUsd: number;
    limitUsd: number;
    utilizationPct: number;
    breached: boolean;
    breachUsd: number;
    facilities: PeerFacility[];
  }>;
  sectorConcentrations: Array<{
    sector: string;
    totalExposureUsd: number;
    limitUsd: number;
    utilizationPct: number;
    breached: boolean;
    breachUsd: number;
    facilities: PeerFacility[];
  }>;
  totalPortfolioUsd: number;
}

export interface PortfolioOverview {
  projectKey?: string;
  policy: CreditPolicy;
  kpis: {
    totalPipelineUsd: number;
    totalFacilities: number;
    blockedCount: number;
    exceptionCount: number;
    clearedCount: number;
    driftHoldCount: number;
  };
  decisions: DecisionRecord[];
  uboConcentrations: ExposureSummary['uboConcentrations'];
  sectorConcentrations: ExposureSummary['sectorConcentrations'];
  driftAlerts: DriftAlert[];
  contextSource: ContextSource;
  twgNodeCount: number;
}
