import {
  assignJiraIssue,
  createJiraIssue,
  getCurrentUserAccountId,
  resolveProjectIssueTypes,
  searchJiraIssues,
  upsertConfluencePolicyPage
} from './atlassianClient';
import { DEFAULT_CREDIT_POLICY } from './creditEngine';
import { underwriteFacilityByKey } from './service';
import { saveActivePolicy } from './storage';
import type { CreditPolicy, DecisionRecord } from './types';

function isoDaysAgo(days: number): string {
  const date = new Date(Date.now() - days * 86_400_000);
  return date.toISOString().slice(0, 10);
}

export interface SeedPortfolioResult {
  success: boolean;
  policy: CreditPolicy;
  confluencePolicyPage?: { id: string; title: string } | null;
  facility1Key?: string;
  facility2Key?: string;
  facility1Decision?: DecisionRecord | null;
  facility2Decision?: DecisionRecord | null;
  alreadySeeded?: boolean;
  message: string;
}

const POLICY_PAGE_TITLE = 'CreditPulse Commercial Credit Risk Policy';

function buildPolicyConfluenceHtml(): string {
  return [
    '<h2>Commercial Banking Credit Risk Policy (Live Governance Limits)</h2>',
    '<p>This page is monitored in real time by <strong>CreditPulse MCP</strong>. Updating any threshold below automatically triggers portfolio-wide policy-drift underwriting across open Jira facilities.</p>',
    '<table><tbody>',
    '<tr><th>Control</th><th>Live Policy Limit</th></tr>',
    '<tr><td>Min DSCR</td><td>1.25x</td></tr>',
    '<tr><td>Max LTV</td><td>75%</td></tr>',
    '<tr><td>Max Connected-Obligor Cap</td><td>$3,000,000</td></tr>',
    '<tr><td>Max Sector Exposure</td><td>$5,000,000</td></tr>',
    '<tr><td>KYB Max Age Days</td><td>180</td></tr>',
    '<tr><td>Four-Eyes Required</td><td>true</td></tr>',
    '</tbody></table>'
  ].join('');
}

/**
 * 1-Click Judge Demo Seeder (`api.asUser()`):
 * Seeds live Credit Policy (KVS + Confluence if connected), Active Facility #1 (Helios Logistics LLC),
 * and Pending Facility #2 (Vance Freight Holdings) sharing UBO-8841 Marcus Vance to trigger an immediate
 * Connected-UBO ($3.35M / $3.00M) + LTV (83.3%) + Four-Eyes COMMITTEE_BLOCKED demonstration.
 */
export async function seedCommercialBankingPortfolio(
  projectKey: string
): Promise<SeedPortfolioResult> {
  if (!projectKey) {
    return {
      success: false,
      policy: DEFAULT_CREDIT_POLICY,
      message: 'Project key is required to seed the commercial banking portfolio.'
    };
  }

  const currentAccountId = (await getCurrentUserAccountId()) || 'originator-rm-01';

  // 1. Seed Credit Risk Policy in Confluence (if connected) & persist to Forge KVS
  const confluencePage = await upsertConfluencePolicyPage({
    title: POLICY_PAGE_TITLE,
    storageHtml: buildPolicyConfluenceHtml()
  });

  const policy: CreditPolicy = await saveActivePolicy({
    ...DEFAULT_CREDIT_POLICY,
    source: confluencePage ? 'confluence' : 'kvs',
    confluencePageId: confluencePage?.id,
    confluencePageTitle: confluencePage?.title,
    updatedAt: new Date().toISOString()
  });

  // 2. Check if demo issues already exist in this project to stay idempotent
  const existingIssues = await searchJiraIssues(
    `project = "${projectKey}" AND labels = "creditpulse-demo" ORDER BY created ASC`,
    { maxResults: 20, asUser: true }
  );

  const existingHelios = existingIssues.find((i) =>
    (i.fields.summary || '').toLowerCase().includes('helios logistics')
  );
  const existingVance = existingIssues.find((i) =>
    (i.fields.summary || '').toLowerCase().includes('vance freight')
  );

  const issueTypes = await resolveProjectIssueTypes(projectKey, true);

  let facility1Key = existingHelios?.key;
  let facility2Key = existingVance?.key;
  const alreadySeeded = Boolean(facility1Key && facility2Key);

  // 3. Create Active Facility #1: Helios Logistics LLC — $2,100,000 Active Facility
  if (!facility1Key) {
    const heliosDesc = [
      'Commercial Banking Active Term Facility — Booked Exposure Record',
      '',
      'Borrower Name: Helios Logistics LLC',
      'UBO_ID: UBO-8841 (Marcus Vance)',
      'Sector: Logistics',
      'Facility Status: Active',
      'Requested Facility USD: $2,100,000',
      'Net Operating Income USD: $420,000',
      'Annual Debt Service USD: $260,000',
      'Collateral Value USD: $3,500,000',
      `KYB Verified Date: ${isoDaysAgo(30)}`,
      `Originator Account ID: ${currentAccountId}`,
      'Credit Approver Account ID: credit-officer-independent-01',
      '',
      'Notes: Senior secured fleet term facility funded and performing within all covenants.'
    ].join('\n');

    const created1 = await createJiraIssue({
      projectKey,
      summary: 'Helios Logistics LLC — $2,100,000 Active Facility',
      descriptionText: heliosDesc,
      issueTypeId: issueTypes.standardTypeId,
      issueTypeName: issueTypes.standardTypeName,
      assigneeAccountId: currentAccountId,
      labels: ['creditpulse', 'creditpulse-demo', 'ubo-8841'],
      asUser: true
    });
    facility1Key = created1?.key;
  } else if (!existingHelios?.fields.assignee?.accountId) {
    await assignJiraIssue(facility1Key, currentAccountId, true);
  }

  // 4. Create Pending Facility #2: Vance Freight Holdings — $1,250,000 Working Capital Request
  //    Looks healthy on DSCR (1.38x), but hides $3,350,000 Connected-UBO breach (+$350K),
  //    83.3% LTV breach, and Four-Eyes self-approval violation!
  if (!facility2Key) {
    const vanceDesc = [
      'Commercial Banking Working Capital Credit Application — Pending Underwriting',
      '',
      'Borrower Name: Vance Freight Holdings',
      'UBO_ID: UBO-8841 (Marcus Vance)',
      'Sector: Logistics',
      'Facility Status: Pending',
      'Requested Facility USD: $1,250,000',
      'Net Operating Income USD: $290,000',
      'Annual Debt Service USD: $210,000',
      'Collateral Value USD: $1,500,000',
      `KYB Verified Date: ${isoDaysAgo(45)}`,
      `Originator Account ID: ${currentAccountId}`,
      `Credit Approver Account ID: ${currentAccountId}`,
      '',
      'Notes: Working capital revolver request for regional freight hub expansion. Strong standalone DSCR (1.38x).'
    ].join('\n');

    const created2 = await createJiraIssue({
      projectKey,
      summary: 'Vance Freight Holdings — $1,250,000 Working Capital Request',
      descriptionText: vanceDesc,
      issueTypeId: issueTypes.standardTypeId,
      issueTypeName: issueTypes.standardTypeName,
      assigneeAccountId: currentAccountId,
      labels: ['creditpulse', 'creditpulse-demo', 'ubo-8841'],
      asUser: true
    });
    facility2Key = created2?.key;
  } else if (!existingVance?.fields.assignee?.accountId) {
    await assignJiraIssue(facility2Key, currentAccountId, true);
  }

  // 5. Immediately underwrite both issues so KVS & UI dashboards light up instantaneously
  const eval1 = facility1Key
    ? await underwriteFacilityByKey(facility1Key, { asUser: true, policyOverride: policy })
    : { decision: null };
  const eval2 = facility2Key
    ? await underwriteFacilityByKey(facility2Key, { asUser: true, policyOverride: policy })
    : { decision: null };

  return {
    success: Boolean(facility1Key && facility2Key),
    policy,
    confluencePolicyPage: confluencePage,
    facility1Key,
    facility2Key,
    facility1Decision: eval1.decision,
    facility2Decision: eval2.decision,
    alreadySeeded,
    message: alreadySeeded
      ? `Re-underwrote existing demo portfolio (${facility1Key} & ${facility2Key}). Open ${facility2Key} to see the Connected-UBO breach.`
      : `Seeded Commercial Banking Portfolio! Active: ${facility1Key} (Helios Logistics $2.1M) & Pending: ${facility2Key} (Vance Freight $1.25M — COMMITTEE_BLOCKED on $3.35M Connected-UBO breach + 83.3% LTV + Four-Eyes).`
  };
}

/**
 * Optional Edge-Case Stress Seeder:
 * Creates 2 additional banking edge cases in Jira:
 * - Meridian MedTech Diagnostics (Stale KYB 240d -> EXCEPTION_REQUIRED)
 * - Apex Cold-Chain Freight (Low DSCR 0.95x + Logistics Sector Cap Breach -> COMMITTEE_BLOCKED)
 */
export async function seedStressTestFacilities(projectKey: string): Promise<{
  success: boolean;
  staleKybKey?: string;
  sectorStressKey?: string;
  message: string;
}> {
  if (!projectKey) {
    return { success: false, message: 'Project key is required to seed stress-test facilities.' };
  }

  const currentAccountId = (await getCurrentUserAccountId()) || 'originator-rm-01';
  const existingIssues = await searchJiraIssues(
    `project = "${projectKey}" AND labels = "creditpulse-stress" ORDER BY created ASC`,
    { maxResults: 20, asUser: true }
  );

  const existingMedtech = existingIssues.find((i) =>
    (i.fields.summary || '').toLowerCase().includes('meridian medtech')
  );
  const existingApex = existingIssues.find((i) =>
    (i.fields.summary || '').toLowerCase().includes('apex cold-chain')
  );

  const issueTypes = await resolveProjectIssueTypes(projectKey, true);
  let staleKybKey = existingMedtech?.key;
  let sectorStressKey = existingApex?.key;

  if (!staleKybKey) {
    const medtechDesc = [
      'Commercial Banking Equipment Lease — Edge Case: Stale KYB Verification',
      '',
      'Borrower Name: Meridian MedTech Diagnostics',
      'UBO_ID: UBO-4410 (Dr. Sarah Lin)',
      'Sector: Healthcare',
      'Facility Status: Pending',
      'Requested Facility USD: $650,000',
      'Net Operating Income USD: $240,000',
      'Annual Debt Service USD: $123,000',
      'Collateral Value USD: $1,200,000',
      `KYB Verified Date: ${isoDaysAgo(240)}`,
      `Originator Account ID: ${currentAccountId}`,
      'Credit Approver Account ID: credit-officer-independent-04',
      '',
      'Notes: All capital covenants and four-eyes governance pass, but KYB verification is 240 days old (>180d policy cap).'
    ].join('\n');

    const created = await createJiraIssue({
      projectKey,
      summary: 'Meridian MedTech Diagnostics — $650,000 Equipment Lease (KYB Edge Case)',
      descriptionText: medtechDesc,
      issueTypeId: issueTypes.standardTypeId,
      issueTypeName: issueTypes.standardTypeName,
      assigneeAccountId: currentAccountId,
      labels: ['creditpulse', 'creditpulse-stress', 'ubo-4410'],
      asUser: true
    });
    staleKybKey = created?.key;
  } else if (!existingMedtech?.fields.assignee?.accountId) {
    await assignJiraIssue(staleKybKey, currentAccountId, true);
  }

  if (!sectorStressKey) {
    const apexDesc = [
      'Commercial Banking Fleet Expansion — Edge Case: DSCR & Sector Cap Breach',
      '',
      'Borrower Name: Apex Cold-Chain Freight',
      'UBO_ID: UBO-9920 (Devon Brooks)',
      'Sector: Logistics',
      'Facility Status: Pending',
      'Requested Facility USD: $2,950,000',
      'Net Operating Income USD: $210,000',
      'Annual Debt Service USD: $220,000',
      'Collateral Value USD: $4,200,000',
      `KYB Verified Date: ${isoDaysAgo(20)}`,
      `Originator Account ID: ${currentAccountId}`,
      'Credit Approver Account ID: credit-officer-independent-05',
      '',
      'Notes: Distinct UBO, compliant LTV (70.2%) and Four-Eyes, but sub-1.0x DSCR (0.95x) and breaches Logistics Sector Exposure Cap when aggregated with Helios Logistics.'
    ].join('\n');

    const created = await createJiraIssue({
      projectKey,
      summary: 'Apex Cold-Chain Freight — $2,950,000 Fleet Expansion (DSCR & Sector Breach)',
      descriptionText: apexDesc,
      issueTypeId: issueTypes.standardTypeId,
      issueTypeName: issueTypes.standardTypeName,
      assigneeAccountId: currentAccountId,
      labels: ['creditpulse', 'creditpulse-stress', 'ubo-9920'],
      asUser: true
    });
    sectorStressKey = created?.key;
  } else if (!existingApex?.fields.assignee?.accountId) {
    await assignJiraIssue(sectorStressKey, currentAccountId, true);
  }

  if (staleKybKey) {
    await underwriteFacilityByKey(staleKybKey, { asUser: true });
  }
  if (sectorStressKey) {
    await underwriteFacilityByKey(sectorStressKey, { asUser: true });
  }

  return {
    success: Boolean(staleKybKey && sectorStressKey),
    staleKybKey,
    sectorStressKey,
    message: `Stress-test deals ready: ${staleKybKey} (EXCEPTION_REQUIRED — 240d stale KYB) & ${sectorStressKey} (COMMITTEE_BLOCKED — 0.95x DSCR + Logistics Sector Cap breach).`
  };
}

