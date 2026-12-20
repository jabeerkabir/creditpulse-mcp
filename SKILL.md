---
name: creditpulse-commercial-underwriting
description: Mandatory commercial banking credit underwriting, connected-obligor (UBO) concentration check, and Credit Committee memo workflow using CreditPulse Banking MCP.
---

# CreditPulse Banking MCP Agent Skill

Use this skill whenever an AI assistant (Claude Code, Cursor, Antigravity, or Rovo) evaluates commercial loan applications, drafts commercial lending term sheets, quotes facility sizing, or assesses borrower exposure tracked in Atlassian Jira and Confluence.

## 1. Connect to CreditPulse Remote MCP Server

1. In **Atlassian Administration** (`admin.atlassian.com`), navigate to **Apps -> Sites -> <your-site> -> Connected apps -> CreditPulse MCP** and toggle **ON** all 4 MCP tools.
2. Copy the App UUID from `app.id` in `manifest.yml` (the UUID after `ari:cloud:ecosystem::app/`).
3. Configure your MCP client to connect to:

```text
https://mcp.atlassian.com/forge/fe5235e6-b292-43d0-b363-a0dd6fdb7c43
```

Example MCP client config (`mcp.json`):

```json
{
  "mcpServers": {
    "creditpulse-mcp": {
      "url": "https://mcp.atlassian.com/forge/fe5235e6-b292-43d0-b363-a0dd6fdb7c43"
    }
  }
}
```

## 2. Mandatory Underwriting Protocol (Before Quoting Commercial Loan Terms)

**NEVER** quote commercial facility sizing, recommend approval, or draft borrower commitment terms from Jira text alone. Always execute this deterministic sequence first:

1. **Underwrite the target facility:**
   Call `underwrite-facility` with `{ "issueKey": "<ISSUE_KEY>" }`.
   - Inspect `verdict` (`COMMITTEE_BLOCKED` | `EXCEPTION_REQUIRED` | `CLEARED_FOR_APPROVAL`), `score` (0–100), `driftStatus`, and every breached covenant in `covenants[]`.
   - Check `contextSource` (`teamwork_graph` or `rest_fallback`) and cite it in your output.

2. **Verify portfolio-wide Connected-Obligor & Sector exposure:**
   Call `check-connected-exposure` with `{ "uboId": "<UBO_ID>", "sector": "<SECTOR>" }`.
   - Confirm aggregated exposure across all active Jira facilities sharing the same Ultimate Beneficial Owner (`UBO_ID`) against the live bank cap (`max_connected_obligor_usd`).

3. **Enforce Hard Governance Rules:**
   - If `verdict === "COMMITTEE_BLOCKED"` or `driftStatus === "POLICY_DRIFT_HOLD"`:
     - **Refuse** to quote the requested amount as approved.
     - Present the exact `counterTerms.suggestedFacilityUsd`, `counterTerms.maxCompliantFacilityUsd`, and any Four-Eyes or collateral remediation returned by `underwrite-facility`.
     - Offer to run `route-committee-exception` (`{ "issueKey", "rationale" }`) to open a formal Credit Committee Exception ticket.
   - When the user asks for an audit trail or formal Credit Committee package:
     - Call `draft-credit-memo` (`{ "issueKey" }`) and report the `memoSha256` digest stored in Forge KVS.

## 3. Exposed MCP Tools Reference

| Tool Key | Verb | Inputs | Purpose |
| :--- | :--- | :--- | :--- |
| `underwrite-facility` | `GET` | `issueKey` (required) | Deterministic 6-covenant underwriting + remediation math |
| `check-connected-exposure` | `GET` | `uboId`, `sector`, `projectKey` (optional) | Cross-ticket UBO & sector exposure via Jira + Teamwork Graph |
| `draft-credit-memo` | `CREATE` | `issueKey` (required) | Generates & persists SHA-256 Credit Committee Memo + Jira comment |
| `route-committee-exception` | `CREATE` | `issueKey`, `rationale` (required) | Creates linked Credit Committee Exception ticket with safe counter-terms |
