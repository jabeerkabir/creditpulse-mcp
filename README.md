# CreditPulse MCP — Deterministic Commercial Banking Credit Underwriting on Atlassian Forge

**Codegeist 2026 Submission** — *Build with context. Ship with confidence.*

- **Main Category:** Apps for Specialized Industries (Commercial Banking & B2B FinTech Credit Underwriting)
- **Bonus Track 1:** Best Rovo Agents (`rovo:agent` + 4 reusable `action` tools)
- **Bonus Track 2:** Best App with Atlassian MCP (`rovo:mcp` + open-source root [`SKILL.md`](./SKILL.md))
- **Bonus Track 3:** Best Teamwork Graph Integration (`api.asUser().requestTeamworkGraph` with granular per-object scopes & verified fallback provenance)
- **Architecture:** **100% Runs on Atlassian** — zero external servers, zero external API keys, zero paid external LLM calls.

---

## The Problem

Commercial banking and B2B FinTech lending teams manage loan applications in **Jira** while live Credit Risk Policies (Min DSCR, Max LTV, Connected-Obligor / UBO Caps, Sector Caps, KYB Expiry, Four-Eyes Governance) live in **Confluence**.

When a borrower applies through a separate legal entity sharing the same Ultimate Beneficial Owner (`UBO_ID`), a deal can look completely healthy in isolation (e.g., **1.38x DSCR**) while silently breaching the bank's **$3,000,000 Connected-Obligor Cap** across existing booked facilities. Underwriters and external AI assistants miss cross-ticket exposure and risk approving loans that violate live bank limits.

## How CreditPulse MCP Solves It

1. **Deterministic Banking Underwriting Engine (`src/creditEngine.ts`):** Pure TypeScript financial math with zero LLM hallucination — evaluates 6 banking controls (**DSCR**, **LTV**, **Connected-Obligor UBO Cap**, **Sector Cap**, **KYB Freshness**, **Four-Eyes Governance**), calculates exact dollar remediation math & compliant counter-terms, and signs auditor-ready Credit Committee Memos with **SHA-256** (`node:crypto`) persisted in **Forge KVS** (`decision:<issueKey>`).
2. **Teamwork Graph Context Client (`src/twg.ts`):** Queries `api.asUser().requestTeamworkGraph` using curated GraphQL (`atlassianUserAssignedJiraWorkItems`, `first: 25`), explicit `[company]_[operation]` operation naming (`creditpulse_fetchExposure`), granular per-object scopes (`read:graph:issue:jira`, `read:graph:page:confluence`, `read:graph:user:atlassian`), dual HTTP + GraphQL `errors` verification, 3× exponential backoff on 429/5xx, and graceful fallback to Jira REST v3 Enhanced Search (`/rest/api/3/search/jql`) + Confluence REST v2 — always surfacing `contextSource: "teamwork_graph" | "rest_fallback"`.
3. **Hard Jira Workflow Gate & Live Policy Drift Monitor (`src/triggers.ts`):**
   - `jira:workflowValidator` physically blocks Jira transitions into *Approved / Done* when a deal is `COMMITTEE_BLOCKED` or `POLICY_DRIFT_HOLD`, returning the exact breached covenants.
   - `avi:jira:updated:issue` and `avi:confluence:updated:page` triggers automatically re-underwrite tracked open facilities when linked deals or Confluence policy limits tighten, flipping newly breached cleared deals into `POLICY_DRIFT_HOLD`.
4. **Native Rovo Agent + Atlassian MCP Server (`rovo:agent` + `rovo:mcp` + `SKILL.md`):** Exposes 4 typed Forge actions (`underwrite-facility`, `check-connected-exposure`, `draft-credit-memo`, `route-committee-exception`) simultaneously to Rovo Studio Chat and external AI coding/productivity agents via `https://mcp.atlassian.com/forge/fe5235e6-b292-43d0-b363-a0dd6fdb7c43`.
5. **Native Atlassian UI Kit 2 (`@forge/react`, `render: native`):** Full light/dark ADS support across `jira:issueContext`, `jira:issuePanel`, and `jira:projectPage` (*CreditPulse Portfolio*).

---

## 60-Second Judge Walkthrough (Zero Setup Required)

- **1-Click Production Install Link (Jira + Optional Confluence):** [Install CreditPulse MCP](https://developer.atlassian.com/console/install/fe5235e6-b292-43d0-b363-a0dd6fdb7c43?signature=AYABeOJ8Dzk45ibmvgQslcVZ%2BdEAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBGJlRJ3W0cuCGKEQ0f3%2FouwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDDyZrh7SNrKrrQ9rygIBEIA7MxIy2SmtTQ94QTULI3Fjke9ISW8s0sfPs5R8WH5ukEJMUMoapdtWLvT%2F7GcXCVQXYUNDQTYipY76guEAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFd3eKkr8%2FujOgIsX41A9cSAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMwhGdElWPcx916L4zAgEQgDuPHfY6ypIBZDWou6Jf8jhJ7bjeyFFDPB0ENXWbbhdLiyPUBAMaYV7e1J9AENsTIDUm%2BTcL3MkzPYK%2BDAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQZQX0SRixhmuuXv5zGSD40AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAx0BK8YBVTwGvdtiTsCARCAO2VV6NLz7%2BSRb329sJgOFoOU1U2Q7zyZgRer01ctggWVsrQFxEyBLvCWuMeXhMUnaV0MJJFXKkThWGUlAgAAAAAMAAAQAAAAAAAAAAAAAAAAAFqaIRhE3dyr9idYtMxmdIr%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLIOqCLQ%2B3j7JV6To%2FDQnUnybTbPNQ%2FrwtEqg051t34pUBvdfccj6Zl4gNMsifv1Kz7IxW7zgdDRm5DEo0ocj%2Fqr9Q%3D&product=jira&product=confluence)

1. Install **CreditPulse MCP** onto any Jira Cloud site (and optionally Confluence on the same site) using the link above.
2. Open **CreditPulse Portfolio** in your Jira project sidebar and click **Seed Commercial Banking Portfolio**.
   - Creates live Credit Policy (in Confluence if connected, plus Forge KVS).
   - Creates **Active Facility #1:** *Helios Logistics LLC — $2,100,000 Active Facility* (`UBO-8841 Marcus Vance`, Logistics).
   - Creates **Pending Facility #2:** *Vance Freight Holdings — $1,250,000 Working Capital Request* (same `UBO-8841 Marcus Vance`, Logistics, strong **1.38x DSCR**, **83.3% LTV**, self-approved).
3. Open **Vance Freight Holdings** -> **CreditPulse Underwriting** panel:
   - Immediately flags **`COMMITTEE_BLOCKED`** catching the hidden **$3,350,000 Connected-UBO Breach (+$350K over $3.0M cap)**, **83.3% LTV Breach**, and **Four-Eyes Governance Violation**.
4. *(Optional Workflow Gate Test)* Attach **CreditPulse Covenant Gate** validator to your *Done / Approved* workflow transition and attempt to transition Vance Freight -> Jira physically blocks the transition with the exact breached covenants.
5. Click **Apply Safe Counter-Terms ($850K + Independent Approver)** on Vance Freight -> watch it re-underwrite live to **`CLEARED_FOR_APPROVAL (100/100)`** and unlock approval!
6. Return to **CreditPulse Portfolio** -> tighten *Max Connected-Obligor USD* to `$2,500,000` -> click **Save Policy & Trigger Live Drift Check** -> watch previously cleared deals immediately flip to **`POLICY_DRIFT_HOLD`** with timestamped drift alerts.

---

## Connecting External AI Agents via Atlassian MCP

1. Open **Atlassian Administration** (`admin.atlassian.com`) -> **Apps** -> **Sites** -> select your site -> **Connected apps**.
2. Click **CreditPulse MCP** and toggle **ON** the 4 tools (`underwrite-facility`, `check-connected-exposure`, `draft-credit-memo`, `route-committee-exception`).
3. Copy your App UUID from `app.id` in `manifest.yml` (after `ari:cloud:ecosystem::app/`).
4. Point Claude Code, Cursor, or Antigravity to:
   ```text
   https://mcp.atlassian.com/forge/fe5235e6-b292-43d0-b363-a0dd6fdb7c43
   ```
5. Drop root [`SKILL.md`](./SKILL.md) into your AI client so agents automatically enforce `underwrite-facility` + `check-connected-exposure` before quoting commercial loan terms.

---

## Verification & Local Testing

```bash
npm install
npm test          # Vitest deterministic banking, TWG, validator & policy drift suite
npm run typecheck # Strict TypeScript check
forge lint        # Atlassian Forge manifest & module schema verification
forge deploy
forge install --demo-site
```
