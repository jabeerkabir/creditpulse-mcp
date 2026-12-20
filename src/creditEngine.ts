import { createHash } from 'node:crypto';
import type {
  ContextSource,
  CounterTermsRecommendation,
  CovenantCheck,
  CreditPolicy,
  DecisionRecord,
  DriftAlert,
  FacilityInput,
  FacilityStatus,
  PeerFacility,
  UnderwritingResult,
  UnderwritingVerdict,
  WorkflowValidatorResult
} from './types';

export const DEFAULT_CREDIT_POLICY: CreditPolicy = {
  min_dscr: 1.25,
  max_ltv_pct: 75,
  max_connected_obligor_usd: 3_000_000,
  max_sector_exposure_usd: 5_000_000,
  kyb_max_age_days: 180,
  four_eyes_required: true,
  source: 'default',
  updatedAt: '2026-12-20T00:00:00.000Z'
};

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount)) {
    return '$0';
  }
  const sign = amount < 0 ? '-' : '';
  const abs = Math.round(Math.abs(amount));
  return `${sign}$${abs.toLocaleString('en-US')}`;
}

export function roundTo(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Converts Jira REST v3 Atlassian Document Format (ADF) JSON, Confluence HTML,
 * or plain text into clean newline-delimited text for deterministic parsing.
 */
export function adfToPlainText(input: unknown): string {
  if (input == null) {
    return '';
  }
  if (typeof input === 'string') {
    return stripHtmlTags(input);
  }
  if (typeof input !== 'object') {
    return String(input);
  }

  const lines: string[] = [];

  const visit = (node: unknown, buf: string[]): void => {
    if (!node || typeof node !== 'object') {
      return;
    }
    const n = node as {
      type?: string;
      text?: string;
      content?: unknown[];
      attrs?: Record<string, unknown>;
    };

    if (n.type === 'text' && typeof n.text === 'string') {
      buf.push(n.text);
      return;
    }

    if (n.type === 'hardBreak') {
      buf.push('\n');
      return;
    }

    if (n.type === 'tableRow' && Array.isArray(n.content)) {
      const cells: string[] = [];
      for (const cell of n.content) {
        const cellBuf: string[] = [];
        visit(cell, cellBuf);
        cells.push(cellBuf.join('').trim());
      }
      lines.push(cells.join(': '));
      return;
    }

    const isBlock =
      n.type === 'paragraph' ||
      n.type === 'heading' ||
      n.type === 'listItem' ||
      n.type === 'blockquote' ||
      n.type === 'codeBlock';

    if (isBlock) {
      const blockBuf: string[] = [];
      if (Array.isArray(n.content)) {
        for (const child of n.content) {
          visit(child, blockBuf);
        }
      }
      const text = blockBuf.join('').trim();
      if (text) {
        lines.push(text);
      }
      return;
    }

    if (Array.isArray(n.content)) {
      for (const child of n.content) {
        visit(child, buf);
      }
    }
  };

  const rootBuf: string[] = [];
  visit(input, rootBuf);
  if (rootBuf.length > 0) {
    const trailing = rootBuf.join('').trim();
    if (trailing) {
      lines.push(trailing);
    }
  }
  return lines.join('\n');
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<\/td>\s*<td[^>]*>/gi, ': ')
    .replace(/<\/th>\s*<th[^>]*>/gi, ': ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\r\n/g, '\n');
}

export function parseUsdAmount(raw: string | undefined): number {
  if (!raw) {
    return 0;
  }
  const cleaned = raw.trim().replace(/,/g, '').replace(/\$/g, '');
  const match = cleaned.match(/(-?\d+(?:\.\d+)?)\s*([kKmMbB])?/);
  if (!match) {
    return 0;
  }
  const base = Number.parseFloat(match[1]);
  if (!Number.isFinite(base)) {
    return 0;
  }
  const unit = (match[2] || '').toUpperCase();
  if (unit === 'B') return base * 1_000_000_000;
  if (unit === 'M') return base * 1_000_000;
  if (unit === 'K') return base * 1_000;
  return base;
}

function extractField(text: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return undefined;
}

function normalizeFacilityStatus(raw: string | undefined, jiraStatus?: string): FacilityStatus {
  const value = (raw || '').toLowerCase();
  if (value.includes('active') || value.includes('funded') || value.includes('booked')) {
    return 'Active';
  }
  if (value.includes('approved')) {
    return 'Approved';
  }
  if (value.includes('closed') || value.includes('paid') || value.includes('repaid')) {
    return 'Closed';
  }
  if (value.includes('declined') || value.includes('rejected') || value.includes('withdrawn')) {
    return 'Declined';
  }
  if (value.includes('pending') || value.includes('underwriting') || value.includes('request')) {
    return 'Pending';
  }
  const js = (jiraStatus || '').toLowerCase();
  if (js === 'done' || js === 'approved' || js === 'funded') {
    return 'Active';
  }
  return 'Pending';
}

export function isExceptionTicket(params: {
  isSubtask?: boolean;
  labels?: string[];
  summary?: string;
}): boolean {
  if (params.isSubtask) {
    return true;
  }
  if (
    Array.isArray(params.labels) &&
    params.labels.some((l) => l.trim().toLowerCase() === 'creditpulse-exception')
  ) {
    return true;
  }
  if (params.summary && /^credit\s+committee\s+exception/i.test(params.summary.trim())) {
    return true;
  }
  return false;
}

export function parseCreditFieldsFromText(params: {
  issueKey: string;
  projectKey?: string;
  summary?: string;
  description: unknown;
  jiraStatus?: string;
  reporterAccountId?: string;
  assigneeAccountId?: string;
  isSubtask?: boolean;
  labels?: string[];
}): FacilityInput | null {
  if (
    isExceptionTicket({
      isSubtask: params.isSubtask,
      labels: params.labels,
      summary: params.summary
    })
  ) {
    return null;
  }

  const text = adfToPlainText(params.description);
  const combined = `${params.summary || ''}\n${text}`;

  const borrowerRaw = extractField(text, [
    /Borrower(?:\s+Name)?\s*[:\-]\s*(.+)/i,
    /Obligor(?:\s+Name)?\s*[:\-]\s*(.+)/i
  ]);
  const uboRaw = extractField(combined, [
    /UBO[_\s-]*ID\s*[:\-]\s*([A-Z0-9_-]+(?:\s*\([^)]+\))?)/i,
    /Ultimate\s+Beneficial\s+Owner\s*[:\-]\s*([A-Z0-9_-]+(?:\s*\([^)]+\))?)/i
  ]);
  const requestedRaw = extractField(text, [
    /Requested\s+Facility(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i,
    /Facility\s+(?:Amount|Size|USD)\s*[:\-]\s*([^\n]+)/i,
    /Active\s+Facility(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i,
    /Loan\s+Amount(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i
  ]);

  // Must contain at least a credit signal (UBO_ID or Requested Facility + Borrower) to be treated as a loan ticket
  if (!uboRaw && !requestedRaw) {
    return null;
  }

  let uboId = 'UBO-UNKNOWN';
  let uboName: string | undefined;
  if (uboRaw) {
    const idMatch = uboRaw.match(/^([A-Z0-9_-]+)(?:\s*\(([^)]+)\))?/i);
    if (idMatch) {
      uboId = idMatch[1].toUpperCase();
      uboName = idMatch[2]?.trim();
    } else {
      uboId = uboRaw.trim().toUpperCase();
    }
  }
  if (!uboName) {
    uboName = extractField(text, [/UBO\s+Name\s*[:\-]\s*(.+)/i]);
  }

  const sectorRaw =
    extractField(text, [
      /Sector\s*[:\-]\s*(.+)/i,
      /Industry(?:\s+Sector)?\s*[:\-]\s*(.+)/i
    ]) || 'General Commercial';

  const noiRaw = extractField(text, [
    /Net\s+Operating\s+Income(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i,
    /NOI(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i
  ]);
  const debtServiceRaw = extractField(text, [
    /Annual\s+Debt\s+Service(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i,
    /Debt\s+Service(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i
  ]);
  const collateralRaw = extractField(text, [
    /Collateral\s+Value(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i,
    /Appraised\s+Collateral(?:\s+USD)?\s*[:\-]\s*([^\n]+)/i
  ]);
  const kybRaw = extractField(text, [
    /KYB\s+Verified(?:\s+Date)?\s*[:\-]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i,
    /KYB\s+Date\s*[:\-]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i
  ]);
  const originatorRaw = extractField(text, [
    /Originator(?:\s+Account)?\s*ID\s*[:\-]\s*([^\s,\n]+)/i,
    /Relationship\s+Manager\s*ID\s*[:\-]\s*([^\s,\n]+)/i
  ]);
  const approverRaw = extractField(text, [
    /Credit\s+Approver(?:\s+Account)?\s*ID\s*[:\-]\s*([^\s,\n]+)/i,
    /Approver(?:\s+Account)?\s*ID\s*[:\-]\s*([^\s,\n]+)/i
  ]);
  const statusRaw = extractField(text, [
    /Facility\s+Status\s*[:\-]\s*([^\n]+)/i
  ]);

  const cleanAccountId = (raw: string | undefined, fallback: string): string => {
    if (!raw) return fallback;
    const lower = raw.trim().toLowerCase();
    if (lower === 'unassigned' || lower === 'none' || lower === 'pending' || lower === 'n/a') {
      return '';
    }
    return raw.trim();
  };

  const borrowerName =
    borrowerRaw ||
    (params.summary ? params.summary.split(/[—–-]/)[0].trim() : params.issueKey);

  const originatorAccountId = cleanAccountId(originatorRaw, params.reporterAccountId || '');
  const approverAccountId = cleanAccountId(approverRaw, params.assigneeAccountId || '');

  return {
    issueKey: params.issueKey,
    projectKey: params.projectKey,
    summary: params.summary,
    borrowerName,
    uboId,
    uboName,
    sector: sectorRaw.trim(),
    requestedFacilityUsd: parseUsdAmount(requestedRaw),
    netOperatingIncomeUsd: parseUsdAmount(noiRaw),
    annualDebtServiceUsd: parseUsdAmount(debtServiceRaw),
    collateralValueUsd: parseUsdAmount(collateralRaw),
    kybVerifiedDate: kybRaw || '',
    originatorAccountId,
    approverAccountId,
    facilityStatus: normalizeFacilityStatus(statusRaw, params.jiraStatus),
    jiraStatus: params.jiraStatus
  };
}

/**
 * Parses live commercial banking credit policy thresholds from a Confluence page body
 * (storage HTML or markdown/text), falling back to basePolicy for any unspecified field.
 */
export function parsePolicyFromConfluenceText(
  rawBody: string,
  basePolicy: CreditPolicy = DEFAULT_CREDIT_POLICY,
  meta?: { pageId?: string; pageTitle?: string; nowIso?: string }
): CreditPolicy {
  const text = stripHtmlTags(rawBody);
  const next: CreditPolicy = {
    ...basePolicy,
    source: 'confluence',
    confluencePageId: meta?.pageId ?? basePolicy.confluencePageId,
    confluencePageTitle: meta?.pageTitle ?? basePolicy.confluencePageTitle,
    updatedAt: meta?.nowIso ?? new Date().toISOString()
  };

  const dscrMatch = text.match(/Min(?:imum)?\s+DSCR\s*[:\-]\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (dscrMatch) {
    const v = Number.parseFloat(dscrMatch[1]);
    if (Number.isFinite(v) && v > 0) next.min_dscr = v;
  }

  const ltvMatch = text.match(/Max(?:imum)?\s+LTV(?:\s*%|\s+pct)?\s*[:\-]\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (ltvMatch) {
    const v = Number.parseFloat(ltvMatch[1]);
    if (Number.isFinite(v) && v > 0 && v <= 100) next.max_ltv_pct = v;
  }

  const uboMatch = text.match(
    /Max(?:imum)?\s+Connected[\s-]*Obligor(?:\s+Cap|\s+USD|\s+Limit)?\s*[:\-]\s*([^\n]+)/i
  );
  if (uboMatch) {
    const v = parseUsdAmount(uboMatch[1]);
    if (v > 0) next.max_connected_obligor_usd = v;
  }

  const sectorMatch = text.match(
    /Max(?:imum)?\s+Sector(?:\s+Exposure|\s+Cap|\s+USD|\s+Limit)?\s*[:\-]\s*([^\n]+)/i
  );
  if (sectorMatch) {
    const v = parseUsdAmount(sectorMatch[1]);
    if (v > 0) next.max_sector_exposure_usd = v;
  }

  const kybMatch = text.match(/KYB\s+Max(?:imum)?\s+Age(?:\s+Days)?\s*[:\-]\s*([0-9]+)/i);
  if (kybMatch) {
    const v = Number.parseInt(kybMatch[1], 10);
    if (Number.isFinite(v) && v > 0) next.kyb_max_age_days = v;
  }

  const fourEyesMatch = text.match(/Four[\s-]*Eyes\s+Required\s*[:\-]\s*(true|false|yes|no)/i);
  if (fourEyesMatch) {
    const token = fourEyesMatch[1].toLowerCase();
    next.four_eyes_required = token === 'true' || token === 'yes';
  }

  return next;
}

export function isActiveExposureStatus(status: FacilityStatus): boolean {
  return status === 'Active' || status === 'Approved';
}

export function computeKybAgeDays(kybVerifiedDate: string, referenceDate: Date): number | null {
  if (!kybVerifiedDate || !/^\d{4}-\d{2}-\d{2}$/.test(kybVerifiedDate.trim())) {
    return null;
  }
  const parsed = Date.parse(`${kybVerifiedDate.trim()}T00:00:00.000Z`);
  if (Number.isNaN(parsed)) {
    return null;
  }
  const refUtc = Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate()
  );
  const diffDays = Math.floor((refUtc - parsed) / 86_400_000);
  return Math.max(0, diffDays);
}

/**
 * Deterministic commercial banking underwriting engine.
 * Zero LLM calls, zero floating-point ambiguity, auditor-grade remediation math.
 */
export function evaluateFacility(
  facility: FacilityInput,
  peerFacilities: PeerFacility[],
  policy: CreditPolicy = DEFAULT_CREDIT_POLICY,
  options?: {
    referenceDate?: Date;
    contextSource?: ContextSource;
    twgNodeCount?: number;
  }
): UnderwritingResult {
  const referenceDate = options?.referenceDate ?? new Date();
  const evaluatedAt = referenceDate.toISOString();
  const contextSource: ContextSource = options?.contextSource ?? 'rest_fallback';
  const twgNodeCount = options?.twgNodeCount ?? 0;

  // Exclude self from peer aggregation to avoid double counting
  const otherActivePeers = peerFacilities.filter(
    (p) =>
      p.issueKey.toUpperCase() !== facility.issueKey.toUpperCase() &&
      isActiveExposureStatus(p.facilityStatus)
  );

  const normalizedUbo = facility.uboId.trim().toUpperCase();
  const normalizedSector = facility.sector.trim().toLowerCase();

  const connectedUboPeers = otherActivePeers.filter(
    (p) => p.uboId.trim().toUpperCase() === normalizedUbo
  );
  const sameSectorPeers = otherActivePeers.filter(
    (p) => p.sector.trim().toLowerCase() === normalizedSector
  );

  const existingUboExposureUsd = connectedUboPeers.reduce((sum, p) => sum + p.facilityUsd, 0);
  const totalUboExposureUsd = existingUboExposureUsd + facility.requestedFacilityUsd;

  const existingSectorExposureUsd = sameSectorPeers.reduce((sum, p) => sum + p.facilityUsd, 0);
  const totalSectorExposureUsd = existingSectorExposureUsd + facility.requestedFacilityUsd;

  // 1. DSCR = NOI / Annual Debt Service
  const dscr =
    facility.annualDebtServiceUsd > 0
      ? roundTo(facility.netOperatingIncomeUsd / facility.annualDebtServiceUsd, 2)
      : 0;
  const dscrPassed = facility.annualDebtServiceUsd > 0 && dscr >= policy.min_dscr;
  const requiredNoiForDscr = Math.ceil(facility.annualDebtServiceUsd * policy.min_dscr);
  const noiShortfallUsd = Math.max(0, requiredNoiForDscr - facility.netOperatingIncomeUsd);
  const maxDebtServiceForDscr =
    policy.min_dscr > 0 ? Math.floor(facility.netOperatingIncomeUsd / policy.min_dscr) : 0;

  // 2. LTV = (Requested Facility / Collateral Value) * 100
  const ltvPct =
    facility.collateralValueUsd > 0
      ? roundTo((facility.requestedFacilityUsd / facility.collateralValueUsd) * 100, 1)
      : 999.9;
  const ltvPassed = facility.collateralValueUsd > 0 && ltvPct <= policy.max_ltv_pct;
  const maxFacilityByLtv = Math.floor(
    facility.collateralValueUsd * (policy.max_ltv_pct / 100)
  );
  const ltvReductionUsd = Math.max(0, facility.requestedFacilityUsd - maxFacilityByLtv);
  const requiredCollateralUsd =
    policy.max_ltv_pct > 0
      ? Math.ceil(facility.requestedFacilityUsd / (policy.max_ltv_pct / 100))
      : 0;
  const extraCollateralRequiredUsd = Math.max(
    0,
    requiredCollateralUsd - facility.collateralValueUsd
  );

  // 3. Connected-Obligor (UBO) Cap
  const uboBreachUsd = Math.max(0, totalUboExposureUsd - policy.max_connected_obligor_usd);
  const uboPassed = uboBreachUsd === 0;
  const maxFacilityByUbo = Math.max(0, policy.max_connected_obligor_usd - existingUboExposureUsd);

  // 4. Sector Exposure Cap
  const sectorBreachUsd = Math.max(0, totalSectorExposureUsd - policy.max_sector_exposure_usd);
  const sectorPassed = sectorBreachUsd === 0;
  const maxFacilityBySector = Math.max(
    0,
    policy.max_sector_exposure_usd - existingSectorExposureUsd
  );

  // 5. KYB Freshness
  const kybAgeDays = computeKybAgeDays(facility.kybVerifiedDate, referenceDate);
  const kybPassed = kybAgeDays !== null && kybAgeDays <= policy.kyb_max_age_days;
  const kybOverdueDays =
    kybAgeDays === null ? policy.kyb_max_age_days : Math.max(0, kybAgeDays - policy.kyb_max_age_days);

  // 6. Four-Eyes Governance
  const orig = facility.originatorAccountId.trim().toLowerCase();
  const appr = facility.approverAccountId.trim().toLowerCase();
  const hasOriginator = orig.length > 0;
  const hasApprover = appr.length > 0;
  const isSelfApproved = hasOriginator && hasApprover && orig === appr;
  const fourEyesPassed = !policy.four_eyes_required || (hasOriginator && hasApprover && !isSelfApproved);

  const covenants: CovenantCheck[] = [
    {
      key: 'DSCR',
      label: 'Debt Service Coverage (DSCR)',
      passed: dscrPassed,
      severity: 'HARD',
      actualDisplay: `${dscr.toFixed(2)}x`,
      limitDisplay: `>= ${policy.min_dscr.toFixed(2)}x`,
      actualNumeric: dscr,
      limitNumeric: policy.min_dscr,
      delta: roundTo(dscr - policy.min_dscr, 2),
      remediation: dscrPassed
        ? 'Compliant'
        : `Increase verified NOI by ${formatUsd(noiShortfallUsd)} or reduce annual debt service to <= ${formatUsd(maxDebtServiceForDscr)}.`
    },
    {
      key: 'LTV',
      label: 'Loan-to-Value (LTV)',
      passed: ltvPassed,
      severity: 'HARD',
      actualDisplay: facility.collateralValueUsd > 0 ? `${ltvPct.toFixed(1)}%` : 'No Collateral',
      limitDisplay: `<= ${policy.max_ltv_pct}%`,
      actualNumeric: ltvPct,
      limitNumeric: policy.max_ltv_pct,
      breachUsd: ltvReductionUsd > 0 ? ltvReductionUsd : undefined,
      delta: roundTo(ltvPct - policy.max_ltv_pct, 1),
      remediation: ltvPassed
        ? 'Compliant'
        : `Reduce facility by ${formatUsd(ltvReductionUsd)} (to ${formatUsd(maxFacilityByLtv)}) OR pledge ${formatUsd(extraCollateralRequiredUsd)} additional eligible collateral.`
    },
    {
      key: 'CONNECTED_OBLIGOR',
      label: `Connected-Obligor Cap (${normalizedUbo})`,
      passed: uboPassed,
      severity: 'HARD',
      actualDisplay: formatUsd(totalUboExposureUsd),
      limitDisplay: `<= ${formatUsd(policy.max_connected_obligor_usd)}`,
      actualNumeric: totalUboExposureUsd,
      limitNumeric: policy.max_connected_obligor_usd,
      breachUsd: uboBreachUsd > 0 ? uboBreachUsd : undefined,
      remediation: uboPassed
        ? connectedUboPeers.length > 0
          ? `Compliant (${formatUsd(policy.max_connected_obligor_usd - totalUboExposureUsd)} headroom across ${connectedUboPeers.length + 1} entities)`
          : 'Compliant'
        : `Reduce requested facility by ${formatUsd(uboBreachUsd)} (max compliant: ${formatUsd(maxFacilityByUbo)}) due to ${formatUsd(existingUboExposureUsd)} active exposure across ${connectedUboPeers.map((p) => p.issueKey).join(', ')}.`
    },
    {
      key: 'SECTOR_EXPOSURE',
      label: `Sector Exposure Cap (${facility.sector})`,
      passed: sectorPassed,
      severity: 'HARD',
      actualDisplay: formatUsd(totalSectorExposureUsd),
      limitDisplay: `<= ${formatUsd(policy.max_sector_exposure_usd)}`,
      actualNumeric: totalSectorExposureUsd,
      limitNumeric: policy.max_sector_exposure_usd,
      breachUsd: sectorBreachUsd > 0 ? sectorBreachUsd : undefined,
      remediation: sectorPassed
        ? `Compliant (${formatUsd(policy.max_sector_exposure_usd - totalSectorExposureUsd)} sector headroom)`
        : `Reduce facility by ${formatUsd(sectorBreachUsd)} (max compliant: ${formatUsd(maxFacilityBySector)}) or obtain Credit Committee sector limit waiver.`
    },
    {
      key: 'KYB_FRESHNESS',
      label: 'KYB Verification Freshness',
      passed: kybPassed,
      severity: 'SOFT',
      actualDisplay: kybAgeDays === null ? 'Missing / Invalid Date' : `${kybAgeDays} days old`,
      limitDisplay: `<= ${policy.kyb_max_age_days} days`,
      actualNumeric: kybAgeDays,
      limitNumeric: policy.kyb_max_age_days,
      delta: kybAgeDays === null ? policy.kyb_max_age_days : kybAgeDays - policy.kyb_max_age_days,
      remediation: kybPassed
        ? 'Compliant'
        : kybAgeDays === null
          ? 'Complete KYB verification and record valid YYYY-MM-DD date.'
          : `KYB is overdue by ${kybOverdueDays} days; re-verify beneficial ownership and corporate registry.`
    },
    {
      key: 'FOUR_EYES',
      label: 'Four-Eyes Credit Governance',
      passed: fourEyesPassed,
      severity: 'HARD',
      actualDisplay: !policy.four_eyes_required
        ? 'Waived by Policy'
        : !hasApprover
          ? 'Unassigned Approver'
          : isSelfApproved
            ? 'Self-Approval Violation'
            : 'Independent Approver Assigned',
      limitDisplay: policy.four_eyes_required ? 'Originator != Approver' : 'Optional',
      actualNumeric: fourEyesPassed ? 1 : 0,
      limitNumeric: 1,
      remediation: fourEyesPassed
        ? 'Compliant'
        : isSelfApproved
          ? 'Self-approval is strictly prohibited. Assign an independent Credit Officer as approver.'
          : 'Assign an independent Credit Approver Account ID distinct from the deal originator.'
    }
  ];

  // Deterministic score deduction
  const penalties: Record<CovenantCheck['key'], number> = {
    CONNECTED_OBLIGOR: 30,
    FOUR_EYES: 25,
    LTV: 20,
    DSCR: 20,
    SECTOR_EXPOSURE: 20,
    KYB_FRESHNESS: 15
  };

  let score = 100;
  for (const cov of covenants) {
    if (!cov.passed) {
      score -= penalties[cov.key];
    }
  }
  score = Math.max(0, Math.min(100, score));

  const failedHard = covenants.filter((c) => !c.passed && c.severity === 'HARD');
  const failedSoft = covenants.filter((c) => !c.passed && c.severity === 'SOFT');

  let verdict: UnderwritingVerdict = 'CLEARED_FOR_APPROVAL';
  if (failedHard.length > 0) {
    verdict = 'COMMITTEE_BLOCKED';
  } else if (failedSoft.length > 0) {
    verdict = 'EXCEPTION_REQUIRED';
  }

  const breachedCovenants = covenants
    .filter((c) => !c.passed)
    .map((c) => `${c.label}: ${c.actualDisplay} (limit ${c.limitDisplay})`);

  // Exact compliant counter-terms math
  const maxCompliantFacilityUsd = Math.max(
    0,
    Math.min(maxFacilityByLtv, maxFacilityByUbo, maxFacilityBySector)
  );
  // Suggest a clean round safe counter-term with conservative buffer (e.g., $900K max -> $850K safe offer)
  const suggestedFacilityUsd = computeSuggestedSafeFacility(
    facility.requestedFacilityUsd,
    maxCompliantFacilityUsd
  );
  const requiredFacilityReductionUsd = Math.max(
    0,
    facility.requestedFacilityUsd - maxCompliantFacilityUsd
  );

  const counterTerms: CounterTermsRecommendation = {
    maxCompliantFacilityUsd,
    suggestedFacilityUsd,
    requiredFacilityReductionUsd,
    extraCollateralRequiredUsd,
    needsIndependentApprover: !fourEyesPassed,
    needsKybRefresh: !kybPassed,
    summary: buildCounterTermsSummary({
      verdict,
      requestedFacilityUsd: facility.requestedFacilityUsd,
      maxCompliantFacilityUsd,
      suggestedFacilityUsd,
      extraCollateralRequiredUsd,
      needsIndependentApprover: !fourEyesPassed,
      needsKybRefresh: !kybPassed
    })
  };

  const memoWithoutHash = buildCreditMemoMarkdown({
    facility,
    policy,
    score,
    verdict,
    covenants,
    connectedPeers: connectedUboPeers,
    counterTerms,
    contextSource,
    twgNodeCount,
    evaluatedAt
  });

  const memoSha256 = createHash('sha256').update(memoWithoutHash, 'utf8').digest('hex');
  const creditMemoMarkdown = `${memoWithoutHash}\n\n---\n**Audit Integrity SHA-256:** \`${memoSha256}\`\n`;

  return {
    issueKey: facility.issueKey,
    projectKey: facility.projectKey,
    borrowerName: facility.borrowerName,
    uboId: normalizedUbo,
    uboName: facility.uboName,
    sector: facility.sector,
    requestedFacilityUsd: facility.requestedFacilityUsd,
    dscr,
    ltvPct,
    existingUboExposureUsd,
    totalUboExposureUsd,
    existingSectorExposureUsd,
    totalSectorExposureUsd,
    kybAgeDays,
    score,
    verdict,
    driftStatus: 'NONE',
    covenants,
    breachedCovenants,
    connectedPeers: connectedUboPeers,
    counterTerms,
    policySnapshot: policy,
    contextSource,
    twgNodeCount,
    creditMemoMarkdown,
    memoSha256,
    evaluatedAt
  };
}

function computeSuggestedSafeFacility(requestedUsd: number, maxCompliantUsd: number): number {
  if (requestedUsd <= maxCompliantUsd) {
    return requestedUsd;
  }
  if (maxCompliantUsd <= 0) {
    return 0;
  }
  // Provide $50,000 headroom rounded down to nearest $50K when max >= $200K
  if (maxCompliantUsd >= 200_000) {
    const withBuffer = maxCompliantUsd - 50_000;
    return Math.floor(withBuffer / 50_000) * 50_000;
  }
  return Math.floor(maxCompliantUsd / 10_000) * 10_000;
}

function buildCounterTermsSummary(params: {
  verdict: UnderwritingVerdict;
  requestedFacilityUsd: number;
  maxCompliantFacilityUsd: number;
  suggestedFacilityUsd: number;
  extraCollateralRequiredUsd: number;
  needsIndependentApprover: boolean;
  needsKybRefresh: boolean;
}): string {
  if (params.verdict === 'CLEARED_FOR_APPROVAL') {
    return 'All credit covenants and governance gates satisfied. Cleared for Credit Committee approval.';
  }
  const parts: string[] = [];
  if (params.requestedFacilityUsd > params.maxCompliantFacilityUsd) {
    parts.push(
      `Reduce facility to ${formatUsd(params.suggestedFacilityUsd)} (hard ceiling ${formatUsd(params.maxCompliantFacilityUsd)})`
    );
  }
  if (params.extraCollateralRequiredUsd > 0 && params.requestedFacilityUsd <= params.maxCompliantFacilityUsd) {
    parts.push(`pledge ${formatUsd(params.extraCollateralRequiredUsd)} additional collateral`);
  }
  if (params.needsIndependentApprover) {
    parts.push('assign an independent Credit Approver (Four-Eyes)');
  }
  if (params.needsKybRefresh) {
    parts.push('refresh KYB verification dossier');
  }
  return parts.length > 0 ? `${parts.join(' + ')}.` : 'Resolve breached covenants before approval.';
}

function buildCreditMemoMarkdown(params: {
  facility: FacilityInput;
  policy: CreditPolicy;
  score: number;
  verdict: UnderwritingVerdict;
  covenants: CovenantCheck[];
  connectedPeers: PeerFacility[];
  counterTerms: CounterTermsRecommendation;
  contextSource: ContextSource;
  twgNodeCount: number;
  evaluatedAt: string;
}): string {
  const { facility, policy, score, verdict, covenants, connectedPeers, counterTerms } = params;
  const covenantRows = covenants
    .map(
      (c) =>
        `| ${c.label} | ${c.passed ? 'PASS' : 'BREACH'} | ${c.actualDisplay} | ${c.limitDisplay} | ${c.remediation} |`
    )
    .join('\n');

  const peersBlock =
    connectedPeers.length > 0
      ? connectedPeers
          .map(
            (p) =>
              `- **${p.issueKey}** — ${p.borrowerName} (${formatUsd(p.facilityUsd)}, Status: ${p.facilityStatus}, Sector: ${p.sector})`
          )
          .join('\n')
      : '- None identified in active portfolio.';

  return [
    `# CreditPulse Committee Decision Memo — ${facility.issueKey}`,
    '',
    `- **Borrower:** ${facility.borrowerName}`,
    `- **UBO ID:** ${facility.uboId}${facility.uboName ? ` (${facility.uboName})` : ''}`,
    `- **Sector:** ${facility.sector}`,
    `- **Requested Facility:** ${formatUsd(facility.requestedFacilityUsd)}`,
    `- **Underwriting Verdict:** **${verdict}**`,
    `- **CreditPulse Score:** **${score}/100**`,
    `- **Context Provenance:** \`${params.contextSource}\` (TWG nodes inspected: ${params.twgNodeCount})`,
    `- **Policy Source:** \`${policy.source}\`${policy.confluencePageTitle ? ` (${policy.confluencePageTitle})` : ''}`,
    `- **Evaluated At (UTC):** ${params.evaluatedAt}`,
    '',
    '## Covenant Verification Matrix',
    '',
    '| Control | Status | Actual | Policy Limit | Remediation |',
    '| :--- | :--- | :--- | :--- | :--- |',
    covenantRows,
    '',
    '## Connected-Obligor Active Facilities',
    peersBlock,
    '',
    '## Compliant Counter-Terms Recommendation',
    counterTerms.summary
  ].join('\n');
}

/**
 * Pure Jira workflow validator gate logic.
 * Blocks transitions whenever a credit ticket is COMMITTEE_BLOCKED or POLICY_DRIFT_HOLD.
 */
export function evaluateWorkflowGate(
  record: Pick<DecisionRecord, 'verdict' | 'driftStatus' | 'breachedCovenants' | 'driftReason'> | null
): WorkflowValidatorResult {
  if (!record) {
    return { result: true };
  }

  if (record.driftStatus === 'POLICY_DRIFT_HOLD') {
    const details =
      record.driftReason ||
      record.breachedCovenants.join('; ') ||
      'Live policy or connected-obligor exposure changed after initial clearance.';
    return {
      result: false,
      errorMessage: `CreditPulse Policy Drift Hold: ${details}`
    };
  }

  if (record.verdict === 'COMMITTEE_BLOCKED') {
    const summary =
      record.breachedCovenants.length > 0
        ? record.breachedCovenants.join('; ')
        : 'One or more mandatory banking covenants breached.';
    return {
      result: false,
      errorMessage: `CreditPulse Blocked: ${summary}`
    };
  }

  return { result: true };
}

/**
 * Detects policy drift when a previously cleared facility breaches updated bank limits
 * or newly booked connected-obligor exposure.
 */
export function detectPolicyDrift(
  previous: DecisionRecord | null | undefined,
  current: UnderwritingResult,
  triggerSource: DriftAlert['triggerSource']
): {
  record: DecisionRecord;
  driftAlert: DriftAlert | null;
} {
  const wasCleared = previous?.verdict === 'CLEARED_FOR_APPROVAL';
  const nowBreached = current.verdict !== 'CLEARED_FOR_APPROVAL';

  if (wasCleared && nowBreached) {
    const driftReason = `Previously CLEARED deal now breaches: ${current.breachedCovenants.join('; ')}`;
    const record: DecisionRecord = {
      ...current,
      driftStatus: 'POLICY_DRIFT_HOLD',
      driftReason,
      driftDetectedAt: current.evaluatedAt,
      exceptionIssueKey: previous?.exceptionIssueKey,
      memoPostedAt: previous?.memoPostedAt
    };

    const driftAlert: DriftAlert = {
      id: `drift-${current.issueKey}-${Date.now()}`,
      issueKey: current.issueKey,
      borrowerName: current.borrowerName,
      previousVerdict: previous.verdict,
      newVerdict: current.verdict,
      triggerSource,
      breachedCovenants: current.breachedCovenants,
      message: driftReason,
      timestamp: current.evaluatedAt
    };

    return { record, driftAlert };
  }

  // If it was previously in POLICY_DRIFT_HOLD and still breached, keep hold status
  if (previous?.driftStatus === 'POLICY_DRIFT_HOLD' && nowBreached) {
    return {
      record: {
        ...current,
        driftStatus: 'POLICY_DRIFT_HOLD',
        driftReason: previous.driftReason || current.breachedCovenants.join('; '),
        driftDetectedAt: previous.driftDetectedAt || current.evaluatedAt,
        exceptionIssueKey: previous.exceptionIssueKey,
        memoPostedAt: previous.memoPostedAt
      },
      driftAlert: null
    };
  }

  return {
    record: {
      ...current,
      driftStatus: 'NONE',
      exceptionIssueKey: previous?.exceptionIssueKey,
      memoPostedAt: previous?.memoPostedAt
    },
    driftAlert: null
  };
}

export interface PolicyValidationResult {
  valid: boolean;
  errors: Partial<
    Record<
      | 'min_dscr'
      | 'max_ltv_pct'
      | 'max_connected_obligor_usd'
      | 'max_sector_exposure_usd'
      | 'kyb_max_age_days',
      string
    >
  >;
  sanitized?: Pick<
    CreditPolicy,
    | 'min_dscr'
    | 'max_ltv_pct'
    | 'max_connected_obligor_usd'
    | 'max_sector_exposure_usd'
    | 'kyb_max_age_days'
    | 'four_eyes_required'
  >;
}

/**
 * Validates commercial banking credit policy thresholds entered via UI or API.
 * Rejects invalid, negative, zero, or out-of-range inputs cleanly before persistence.
 */
export function validatePolicyInput(input: {
  min_dscr: number | string;
  max_ltv_pct: number | string;
  max_connected_obligor_usd: number | string;
  max_sector_exposure_usd: number | string;
  kyb_max_age_days: number | string;
  four_eyes_required: boolean;
}): PolicyValidationResult {
  const errors: PolicyValidationResult['errors'] = {};

  const minDscr = typeof input.min_dscr === 'number' ? input.min_dscr : Number(String(input.min_dscr).trim());
  const maxLtv = typeof input.max_ltv_pct === 'number' ? input.max_ltv_pct : Number(String(input.max_ltv_pct).trim());
  const maxUbo =
    typeof input.max_connected_obligor_usd === 'number'
      ? input.max_connected_obligor_usd
      : Number(String(input.max_connected_obligor_usd).replace(/[$,\s]/g, ''));
  const maxSector =
    typeof input.max_sector_exposure_usd === 'number'
      ? input.max_sector_exposure_usd
      : Number(String(input.max_sector_exposure_usd).replace(/[$,\s]/g, ''));
  const kybDays =
    typeof input.kyb_max_age_days === 'number'
      ? input.kyb_max_age_days
      : Number(String(input.kyb_max_age_days).trim());

  if (!Number.isFinite(minDscr) || minDscr <= 0 || minDscr > 20) {
    errors.min_dscr = 'Min DSCR must be between 0.01 and 20.00 (typical bank floor: 1.25).';
  }
  if (!Number.isFinite(maxLtv) || maxLtv <= 0 || maxLtv > 100) {
    errors.max_ltv_pct = 'Max LTV must be between 1% and 100% (typical bank cap: 75%).';
  }
  if (!Number.isFinite(maxUbo) || maxUbo < 10_000) {
    errors.max_connected_obligor_usd = 'Max Connected-Obligor Cap must be at least $10,000.';
  }
  if (!Number.isFinite(maxSector) || maxSector < 10_000) {
    errors.max_sector_exposure_usd = 'Max Sector Exposure Cap must be at least $10,000.';
  } else if (Number.isFinite(maxUbo) && maxSector < maxUbo) {
    errors.max_sector_exposure_usd =
      'Max Sector Exposure Cap cannot be lower than the single Connected-Obligor Cap.';
  }
  if (!Number.isFinite(kybDays) || !Number.isInteger(kybDays) || kybDays < 1 || kybDays > 3650) {
    errors.kyb_max_age_days = 'KYB Max Age must be a whole number between 1 and 3,650 days.';
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: {},
    sanitized: {
      min_dscr: roundTo(minDscr, 2),
      max_ltv_pct: roundTo(maxLtv, 1),
      max_connected_obligor_usd: Math.round(maxUbo),
      max_sector_exposure_usd: Math.round(maxSector),
      kyb_max_age_days: kybDays,
      four_eyes_required: Boolean(input.four_eyes_required)
    }
  };
}

