import api from '@forge/api';
import type { ContextSource } from './types';

export const TWG_OPERATION_NAME = 'creditpulse_fetchExposure';
export const TWG_REPORTED_OPERATION_NAME = 'creditpulse_fetchReported';
const OPERATION_NAME_REGEX = /^[a-zA-Z]{3,}_[a-zA-Z0-9]{4,}$/;

export const TWG_ASSIGNED_ISSUES_QUERY = `
query ${TWG_OPERATION_NAME}($userId: ID!, $first: Int!) {
  atlassianUserAssignedJiraWorkItems(userId: $userId, first: $first) {
    edges {
      node {
        ... on JiraWorkItem {
          id
          key
          status {
            name
          }
        }
      }
    }
  }
}
`.trim();

export const TWG_REPORTED_ISSUES_QUERY = `
query ${TWG_REPORTED_OPERATION_NAME}($userId: ID!, $first: Int!) {
  atlassianUserReportedJiraWorkItems(userId: $userId, first: $first) {
    edges {
      node {
        ... on JiraWorkItem {
          id
          key
          status {
            name
          }
        }
      }
    }
  }
}
`.trim();

export interface TwgWorkItemNode {
  id?: string;
  key?: string;
  title?: string;
  statusName?: string;
}

export interface TwgExposureResult {
  contextSource: ContextSource;
  workItems: TwgWorkItemNode[];
  nodeCount: number;
  attempts: number;
  errorMessage?: string;
}

export interface TwgClientOptions {
  requester?: (
    query: string,
    variables?: Record<string, unknown>,
    operationName?: string
  ) => Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  baseDelayMs?: number;
  first?: number;
  includeReportedFallback?: boolean;
}

export function validateTwgOperationName(operationName: string): boolean {
  return OPERATION_NAME_REGEX.test(operationName);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ParsedTwgResponse {
  httpStatus: number;
  data?: Record<string, unknown> | null;
  errors?: Array<{ message?: string }>;
}

async function normalizeTwgResponse(raw: unknown): Promise<ParsedTwgResponse> {
  if (!raw || typeof raw !== 'object') {
    return { httpStatus: 500, errors: [{ message: 'Empty Teamwork Graph response' }] };
  }

  const maybeFetchResp = raw as {
    status?: number;
    ok?: boolean;
    json?: () => Promise<unknown>;
    text?: () => Promise<string>;
    data?: Record<string, unknown> | null;
    errors?: Array<{ message?: string }>;
  };

  if (typeof maybeFetchResp.json === 'function') {
    const httpStatus = typeof maybeFetchResp.status === 'number' ? maybeFetchResp.status : 200;
    try {
      const body = (await maybeFetchResp.json()) as {
        data?: Record<string, unknown> | null;
        errors?: Array<{ message?: string }>;
      };
      return {
        httpStatus,
        data: body?.data ?? null,
        errors: Array.isArray(body?.errors) ? body.errors : undefined
      };
    } catch (err) {
      return {
        httpStatus,
        errors: [{ message: `Invalid JSON from TWG: ${(err as Error).message}` }]
      };
    }
  }

  return {
    httpStatus: typeof maybeFetchResp.status === 'number' ? maybeFetchResp.status : 200,
    data: maybeFetchResp.data ?? null,
    errors: Array.isArray(maybeFetchResp.errors) ? maybeFetchResp.errors : undefined
  };
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function extractWorkItems(
  data: Record<string, unknown> | null | undefined,
  fieldName: 'atlassianUserAssignedJiraWorkItems' | 'atlassianUserReportedJiraWorkItems' = 'atlassianUserAssignedJiraWorkItems'
): TwgWorkItemNode[] {
  if (!data || typeof data !== 'object') {
    return [];
  }
  const conn = data[fieldName] as
    | {
        edges?: Array<{
          node?: {
            id?: string;
            key?: string;
            title?: string;
            status?: { name?: string };
          };
        }>;
      }
    | undefined;

  if (!conn || !Array.isArray(conn.edges)) {
    return [];
  }

  const items: TwgWorkItemNode[] = [];
  for (const edge of conn.edges) {
    const node = edge?.node;
    if (node && (node.key || node.id)) {
      items.push({
        id: node.id,
        key: node.key,
        title: node.title,
        statusName: node.status?.name
      });
    }
  }
  return items;
}

/**
 * Queries Atlassian Teamwork Graph using curated GraphQL (never raw Cypher),
 * explicit `[company]_[operation]` operationName, `first <= 25`, dual HTTP + GraphQL error checks,
 * 3x exponential backoff on 429/5xx, and graceful fallback marker (`rest_fallback`).
 */
export async function fetchTeamworkGraphExposure(
  userAriOrAccountId: string | undefined,
  options?: TwgClientOptions
): Promise<TwgExposureResult> {
  if (!validateTwgOperationName(TWG_OPERATION_NAME)) {
    return {
      contextSource: 'rest_fallback',
      workItems: [],
      nodeCount: 0,
      attempts: 0,
      errorMessage: 'Invalid TWG operationName format'
    };
  }

  if (!userAriOrAccountId || userAriOrAccountId.trim().length === 0) {
    return {
      contextSource: 'rest_fallback',
      workItems: [],
      nodeCount: 0,
      attempts: 0,
      errorMessage: 'No user identity available for api.asUser() Teamwork Graph call'
    };
  }

  const userAri = userAriOrAccountId.startsWith('ari:cloud:identity::user/')
    ? userAriOrAccountId
    : `ari:cloud:identity::user/${userAriOrAccountId}`;

  const first = Math.min(25, Math.max(1, options?.first ?? 25));
  const maxRetries = options?.maxRetries ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 250;
  const sleep = options?.sleep ?? defaultSleep;

  const requester =
    options?.requester ??
    (async (query: string, variables?: Record<string, unknown>, operationName?: string) => {
      return api.asUser().requestTeamworkGraph(query, variables, operationName);
    });

  let lastError = 'Unknown Teamwork Graph error';

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const raw = await requester(
        TWG_ASSIGNED_ISSUES_QUERY,
        { userId: userAri, first },
        TWG_OPERATION_NAME
      );
      const parsed = await normalizeTwgResponse(raw);

      if (parsed.httpStatus < 200 || parsed.httpStatus >= 300) {
        lastError = `TWG HTTP ${parsed.httpStatus}`;
        if (isRetryableStatus(parsed.httpStatus) && attempt < maxRetries) {
          await sleep(baseDelayMs * 2 ** (attempt - 1));
          continue;
        }
        return {
          contextSource: 'rest_fallback',
          workItems: [],
          nodeCount: 0,
          attempts: attempt,
          errorMessage: lastError
        };
      }

      if (parsed.errors && parsed.errors.length > 0) {
        lastError = parsed.errors
          .map((e) => e.message || 'GraphQL error')
          .join('; ');
        console.info(
          JSON.stringify({
            event: 'CREDITPULSE_TWG_FALLBACK',
            reason: 'graphql_errors',
            operationName: TWG_OPERATION_NAME,
            httpStatus: parsed.httpStatus,
            errorMessage: lastError
          })
        );
        // GraphQL DataFetchingException or permission omission -> fallback gracefully
        return {
          contextSource: 'rest_fallback',
          workItems: [],
          nodeCount: 0,
          attempts: attempt,
          errorMessage: lastError
        };
      }

      const workItems = extractWorkItems(parsed.data, 'atlassianUserAssignedJiraWorkItems');
      if (workItems.length === 0) {
        // Also probe reported work items in Teamwork Graph (covers freshly created unassigned deals)
        const shouldTryReported =
          options?.includeReportedFallback ?? options?.requester === undefined;
        if (shouldTryReported && validateTwgOperationName(TWG_REPORTED_OPERATION_NAME)) {
          try {
            const rawReported = await requester(
              TWG_REPORTED_ISSUES_QUERY,
              { userId: userAri, first },
              TWG_REPORTED_OPERATION_NAME
            );
            const parsedReported = await normalizeTwgResponse(rawReported);
            if (
              parsedReported.httpStatus >= 200 &&
              parsedReported.httpStatus < 300 &&
              (!parsedReported.errors || parsedReported.errors.length === 0)
            ) {
              const reportedItems = extractWorkItems(
                parsedReported.data,
                'atlassianUserReportedJiraWorkItems'
              );
              if (reportedItems.length > 0) {
                console.info(
                  JSON.stringify({
                    event: 'CREDITPULSE_TWG_SUCCESS',
                    operationName: TWG_REPORTED_OPERATION_NAME,
                    nodeCount: reportedItems.length,
                    attempts: attempt
                  })
                );
                return {
                  contextSource: 'teamwork_graph',
                  workItems: reportedItems,
                  nodeCount: reportedItems.length,
                  attempts: attempt
                };
              }
            }
          } catch {
            // Fall through cleanly to REST fallback
          }
        }

        console.info(
          JSON.stringify({
            event: 'CREDITPULSE_TWG_FALLBACK',
            reason: 'empty_edges',
            operationName: TWG_OPERATION_NAME,
            httpStatus: parsed.httpStatus
          })
        );
        // Freshly seeded site may not have indexed graph edges yet
        return {
          contextSource: 'rest_fallback',
          workItems: [],
          nodeCount: 0,
          attempts: attempt,
          errorMessage: 'TWG returned 0 indexed work items; using Jira/Confluence REST fallback'
        };
      }

      console.info(
        JSON.stringify({
          event: 'CREDITPULSE_TWG_SUCCESS',
          operationName: TWG_OPERATION_NAME,
          nodeCount: workItems.length,
          attempts: attempt
        })
      );

      return {
        contextSource: 'teamwork_graph',
        workItems,
        nodeCount: workItems.length,
        attempts: attempt
      };
    } catch (err) {
      lastError = (err as Error).message || String(err);
      const retryable = /429|5\d\d|timeout|network|ECONNRESET/i.test(lastError);
      if (retryable && attempt < maxRetries) {
        await sleep(baseDelayMs * 2 ** (attempt - 1));
        continue;
      }
      return {
        contextSource: 'rest_fallback',
        workItems: [],
        nodeCount: 0,
        attempts: attempt,
        errorMessage: lastError
      };
    }
  }

  return {
    contextSource: 'rest_fallback',
    workItems: [],
    nodeCount: 0,
    attempts: maxRetries,
    errorMessage: lastError
  };
}
