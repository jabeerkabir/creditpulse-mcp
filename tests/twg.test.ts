import { describe, expect, it, vi } from 'vitest';
import {
  TWG_ASSIGNED_ISSUES_QUERY,
  TWG_OPERATION_NAME,
  fetchTeamworkGraphExposure,
  validateTwgOperationName
} from '../src/twg';

describe('Teamwork Graph Context Client (2026 Guardrails)', () => {
  it('28. enforces [company]_[operation] operation name format (company >= 3, operation >= 4)', () => {
    expect(validateTwgOperationName(TWG_OPERATION_NAME)).toBe(true);
    expect(TWG_ASSIGNED_ISSUES_QUERY).toContain(`query ${TWG_OPERATION_NAME}`);
    expect(TWG_ASSIGNED_ISSUES_QUERY).not.toMatch(/\bMATCH\b|\bCYPHER\b/i);
    expect(TWG_ASSIGNED_ISSUES_QUERY).not.toContain('title');
    expect(validateTwgOperationName('ab_test')).toBe(false);
    expect(validateTwgOperationName('abc_xyz')).toBe(false);
    expect(validateTwgOperationName('noUnderscore')).toBe(false);
  });

  it('29. returns teamwork_graph provenance and extracted nodes on healthy GraphQL response', async () => {
    const requester = vi.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        data: {
          atlassianUserAssignedJiraWorkItems: {
            edges: [
              { node: { id: '1', key: 'CRED-1', title: 'Helios Logistics', status: { name: 'Done' } } },
              { node: { id: '2', key: 'CRED-2', title: 'Vance Freight', status: { name: 'In Review' } } }
            ]
          }
        }
      })
    });

    const result = await fetchTeamworkGraphExposure('account-123', {
      requester,
      first: 100 // should be capped at 25
    });

    expect(result.contextSource).toBe('teamwork_graph');
    expect(result.nodeCount).toBe(2);
    expect(result.workItems[0].key).toBe('CRED-1');
    expect(requester).toHaveBeenCalledWith(
      TWG_ASSIGNED_ISSUES_QUERY,
      { userId: 'ari:cloud:identity::user/account-123', first: 25 },
      TWG_OPERATION_NAME
    );
  });

  it('30. catches HTTP 200 GraphQL DataFetchingException errors and falls back gracefully', async () => {
    const requester = vi.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        data: null,
        errors: [{ message: 'DataFetchingException: Operation name mismatch' }]
      })
    });

    const result = await fetchTeamworkGraphExposure('account-123', { requester });

    expect(result.contextSource).toBe('rest_fallback');
    expect(result.nodeCount).toBe(0);
    expect(result.errorMessage).toContain('DataFetchingException');
  });

  it('31. retries 3x with exponential backoff on HTTP 429 / 503 before recovering', async () => {
    const delays: number[] = [];
    const requester = vi
      .fn()
      .mockResolvedValueOnce({ status: 429, json: async () => ({}) })
      .mockResolvedValueOnce({ status: 503, json: async () => ({}) })
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({
          data: {
            atlassianUserAssignedJiraWorkItems: {
              edges: [{ node: { id: '1', key: 'CRED-1', title: 'Recovered Facility' } }]
            }
          }
        })
      });

    const result = await fetchTeamworkGraphExposure('account-123', {
      requester,
      baseDelayMs: 100,
      sleep: async (ms) => {
        delays.push(ms);
      }
    });

    expect(result.contextSource).toBe('teamwork_graph');
    expect(result.attempts).toBe(3);
    expect(delays).toEqual([100, 200]);
  });

  it('32. falls back to rest_fallback cleanly when newly seeded site returns 0 TWG nodes', async () => {
    const requester = vi.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        data: {
          atlassianUserAssignedJiraWorkItems: { edges: [] }
        }
      })
    });

    const result = await fetchTeamworkGraphExposure('account-123', { requester });
    expect(result.contextSource).toBe('rest_fallback');
    expect(result.nodeCount).toBe(0);
  });

  it('39. falls through from empty assigned edges to reported work items in Teamwork Graph and returns teamwork_graph provenance', async () => {
    const requester = vi
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({
          data: { atlassianUserAssignedJiraWorkItems: { edges: [] } }
        })
      })
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({
          data: {
            atlassianUserReportedJiraWorkItems: {
              edges: [
                { node: { id: '8', key: 'DESIGN-8', status: { name: 'To Do' } } },
                { node: { id: '9', key: 'DESIGN-9', status: { name: 'To Do' } } }
              ]
            }
          }
        })
      });

    const result = await fetchTeamworkGraphExposure('account-123', {
      requester,
      includeReportedFallback: true
    });

    expect(result.contextSource).toBe('teamwork_graph');
    expect(result.nodeCount).toBe(2);
    expect(result.workItems.map((w) => w.key)).toEqual(['DESIGN-8', 'DESIGN-9']);
  });
});
