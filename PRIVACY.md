# Privacy Policy — CreditPulse MCP

**Effective Date:** December 20, 2026  
**Publisher:** CreditPulse Studio (Jabir Muhammad Kabir)  
**Support Contact:** jabirkabir6@gmail.com  
**Repository:** https://github.com/jabeerkabir/creditpulse-mcp

## 1. 100% Runs on Atlassian Architecture
CreditPulse MCP is built exclusively on the **Atlassian Forge** serverless platform and is eligible for Atlassian's **Runs on Atlassian** program.

- **Zero External Servers:** CreditPulse MCP does not operate external backend servers, external databases, or third-party analytics endpoints.
- **Zero External Data Egress:** All Jira, Confluence, and Teamwork Graph data processed by CreditPulse MCP remains strictly inside the customer's Atlassian Cloud tenant boundary.
- **Zero Third-Party LLM Calls:** All credit covenant calculations (DSCR, LTV, Connected-Obligor UBO exposure, Sector limits, KYB freshness, Four-Eyes governance, and SHA-256 digests) execute deterministically in TypeScript inside Atlassian Forge.

## 2. Data Processed & Stored
CreditPulse MCP reads structured commercial facility fields from Jira issues, Credit Risk Policy thresholds from Confluence (when connected), and permission-scoped work item references via Atlassian Teamwork Graph (`api.asUser().requestTeamworkGraph`).

CreditPulse MCP persists the following installation-scoped operational records in **Atlassian Forge Key-Value Store (`@forge/kvs`)**:
- Active Credit Risk Policy thresholds (`policy:active`)
- Underwriting decision snapshots, covenant results, and SHA-256 audit hashes (`decision:<issueKey>`)
- Tracked facility issue keys (`portfolio:index`) and policy drift alerts (`drift:alerts`)

## 3. Data Retention & Deletion
All Forge KVS data is strictly isolated per site installation and managed under Atlassian's standard Forge storage lifecycle. Uninstalling CreditPulse MCP from your Atlassian site removes access to all app data according to Atlassian Cloud retention policies.

## 4. Permissions & Access Control
All user-triggered reads, Teamwork Graph queries, Rovo Agent actions, and Atlassian Remote MCP tool invocations respect the executing user's existing Atlassian permissions and require explicit administrator approval in Atlassian Administration.

## 5. Contact
For privacy questions or data inquiries, contact **jabirkabir6@gmail.com** or open an issue at https://github.com/jabeerkabir/creditpulse-mcp/issues.
