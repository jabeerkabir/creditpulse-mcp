import api, { route } from '@forge/api';

export interface JiraIssueRaw {
  id: string;
  key: string;
  fields: {
    summary?: string;
    description?: unknown;
    status?: { name?: string };
    project?: { key?: string; id?: string };
    issuetype?: { name?: string; subtask?: boolean };
    reporter?: { accountId?: string; displayName?: string } | null;
    assignee?: { accountId?: string; displayName?: string } | null;
    labels?: string[];
    created?: string;
    updated?: string;
  };
}

export interface ConfluencePageRaw {
  id: string;
  title: string;
  spaceId?: string;
  body?: {
    storage?: {
      value?: string;
    };
  };
}

export function textToAdf(text: string): Record<string, unknown> {
  const lines = text.split('\n');
  const content = lines.map((line) => ({
    type: 'paragraph',
    content: line.trim().length > 0 ? [{ type: 'text', text: line }] : []
  }));
  return {
    type: 'doc',
    version: 1,
    content
  };
}

export function getJiraClient(asUser: boolean) {
  return asUser ? api.asUser() : api.asApp();
}

export async function getCurrentUserAccountId(): Promise<string | undefined> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/myself`, {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { accountId?: string };
    return data.accountId;
  } catch {
    return undefined;
  }
}

export async function fetchJiraIssue(
  issueKey: string,
  asUser = true
): Promise<JiraIssueRaw | null> {
  const fields = 'summary,description,status,project,issuetype,reporter,assignee,labels,created,updated';
  const tryFetch = async (useUser: boolean): Promise<JiraIssueRaw | null> => {
    const res = await getJiraClient(useUser).requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=${fields}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    return (await res.json()) as JiraIssueRaw;
  };

  try {
    const issue = await tryFetch(asUser);
    if (issue) return issue;
    if (asUser) {
      return await tryFetch(false);
    }
    return null;
  } catch {
    if (asUser) {
      try {
        return await tryFetch(false);
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Searches Jira issues using the modern Jira Cloud Enhanced Search endpoint
 * (`POST /rest/api/3/search/jql`).
 */
export async function searchJiraIssues(
  jql: string,
  options?: { maxResults?: number; asUser?: boolean }
): Promise<JiraIssueRaw[]> {
  const maxResults = Math.min(100, Math.max(1, options?.maxResults ?? 50));
  const asUser = options?.asUser ?? true;
  const payload = JSON.stringify({
    jql,
    maxResults,
    fields: [
      'summary',
      'description',
      'status',
      'project',
      'issuetype',
      'reporter',
      'assignee',
      'labels',
      'created',
      'updated'
    ]
  });

  const execute = async (useUser: boolean): Promise<JiraIssueRaw[] | null> => {
    const res = await getJiraClient(useUser).requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: payload
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { issues?: JiraIssueRaw[] };
    return Array.isArray(data.issues) ? data.issues : [];
  };

  try {
    const issues = await execute(asUser);
    if (issues) return issues;
    if (asUser) {
      return (await execute(false)) ?? [];
    }
    return [];
  } catch {
    if (asUser) {
      try {
        return (await execute(false)) ?? [];
      } catch {
        return [];
      }
    }
    return [];
  }
}

export async function updateJiraIssueDescription(
  issueKey: string,
  plainTextDescription: string,
  options?: { labels?: string[]; asUser?: boolean }
): Promise<boolean> {
  const asUser = options?.asUser ?? true;
  const fields: Record<string, unknown> = {
    description: textToAdf(plainTextDescription)
  };
  if (options?.labels) {
    fields.labels = options.labels;
  }

  const execute = async (useUser: boolean): Promise<boolean> => {
    const res = await getJiraClient(useUser).requestJira(route`/rest/api/3/issue/${issueKey}`, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fields })
    });
    return res.ok;
  };

  try {
    const ok = await execute(asUser);
    if (ok) return true;
    return asUser ? await execute(false) : false;
  } catch {
    return asUser ? await execute(false).catch(() => false) : false;
  }
}

export async function addJiraComment(
  issueKey: string,
  plainTextComment: string,
  asUser = true
): Promise<boolean> {
  const body = JSON.stringify({ body: textToAdf(plainTextComment) });
  const execute = async (useUser: boolean): Promise<boolean> => {
    const res = await getJiraClient(useUser).requestJira(
      route`/rest/api/3/issue/${issueKey}/comment`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body
      }
    );
    return res.ok;
  };

  try {
    const ok = await execute(asUser);
    if (ok) return true;
    return asUser ? await execute(false) : false;
  } catch {
    return asUser ? await execute(false).catch(() => false) : false;
  }
}

export interface ProjectIssueTypes {
  standardTypeId?: string;
  standardTypeName: string;
  subtaskTypeId?: string;
  subtaskTypeName?: string;
}

export async function resolveProjectIssueTypes(
  projectKey: string,
  asUser = true
): Promise<ProjectIssueTypes> {
  try {
    const res = await getJiraClient(asUser).requestJira(
      route`/rest/api/3/project/${projectKey}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) {
      return { standardTypeName: 'Task' };
    }
    const project = (await res.json()) as {
      issueTypes?: Array<{ id: string; name: string; subtask?: boolean }>;
    };
    const types = Array.isArray(project.issueTypes) ? project.issueTypes : [];
    const standard =
      types.find((t) => !t.subtask && t.name.toLowerCase() === 'task') ||
      types.find((t) => !t.subtask && t.name.toLowerCase() === 'story') ||
      types.find((t) => !t.subtask && t.name.toLowerCase() !== 'epic') ||
      types.find((t) => !t.subtask);

    const subtask = types.find((t) => t.subtask);

    return {
      standardTypeId: standard?.id,
      standardTypeName: standard?.name || 'Task',
      subtaskTypeId: subtask?.id,
      subtaskTypeName: subtask?.name
    };
  } catch {
    return { standardTypeName: 'Task' };
  }
}

export async function createJiraIssue(params: {
  projectKey: string;
  summary: string;
  descriptionText: string;
  issueTypeId?: string;
  issueTypeName?: string;
  parentKey?: string;
  assigneeAccountId?: string;
  labels?: string[];
  asUser?: boolean;
}): Promise<{ id: string; key: string } | null> {
  const fields: Record<string, unknown> = {
    project: { key: params.projectKey },
    summary: params.summary,
    description: textToAdf(params.descriptionText),
    issuetype: params.issueTypeId
      ? { id: params.issueTypeId }
      : { name: params.issueTypeName || 'Task' }
  };

  if (params.parentKey) {
    fields.parent = { key: params.parentKey };
  }
  if (params.assigneeAccountId) {
    fields.assignee = { accountId: params.assigneeAccountId };
  }
  if (params.labels && params.labels.length > 0) {
    fields.labels = params.labels;
  }

  const execute = async (useUser: boolean): Promise<{ id: string; key: string } | null> => {
    const res = await getJiraClient(useUser).requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fields })
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { id: string; key: string };
    return data;
  };

  const asUser = params.asUser ?? true;
  try {
    const created = await execute(asUser);
    if (created) return created;
    return asUser ? await execute(false) : null;
  } catch {
    return asUser ? await execute(false).catch(() => null) : null;
  }
}

export async function assignJiraIssue(
  issueKey: string,
  accountId: string,
  asUser = true
): Promise<boolean> {
  try {
    const res = await getJiraClient(asUser).requestJira(
      route`/rest/api/3/issue/${issueKey}/assignee`,
      {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ accountId })
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function linkJiraIssues(
  inwardIssueKey: string,
  outwardIssueKey: string,
  asUser = true
): Promise<boolean> {
  try {
    const res = await getJiraClient(asUser).requestJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        type: { name: 'Relates' },
        inwardIssue: { key: inwardIssueKey },
        outwardIssue: { key: outwardIssueKey }
      })
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Reads a Confluence page via Confluence Cloud REST API v2.
 * Returns null gracefully when Confluence is not installed on the site.
 */
export async function fetchConfluencePage(
  pageId: string,
  asUser = true
): Promise<ConfluencePageRaw | null> {
  const execute = async (useUser: boolean): Promise<ConfluencePageRaw | null> => {
    const res = await getJiraClient(useUser).requestConfluence(
      route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    return (await res.json()) as ConfluencePageRaw;
  };

  try {
    const page = await execute(asUser);
    if (page) return page;
    return asUser ? await execute(false) : null;
  } catch {
    return null;
  }
}

/**
 * Attempts to find or create the CreditPulse Credit Risk Policy page in Confluence
 * if Confluence is enabled on the site. Gracefully returns null if Confluence is absent.
 */
export async function upsertConfluencePolicyPage(params: {
  title: string;
  storageHtml: string;
  existingPageId?: string;
}): Promise<{ id: string; title: string } | null> {
  try {
    if (params.existingPageId) {
      const existing = await fetchConfluencePage(params.existingPageId, true);
      if (existing) {
        return { id: existing.id, title: existing.title };
      }
    }

    const spacesRes = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/spaces?limit=5`, {
        headers: { Accept: 'application/json' }
      });
    if (!spacesRes.ok) {
      return null;
    }
    const spacesData = (await spacesRes.json()) as {
      results?: Array<{ id: string; key: string; name: string }>;
    };
    const space = spacesData.results?.[0];
    if (!space) {
      return null;
    }

    // Check if policy page already exists in space
    const existingRes = await api
      .asUser()
      .requestConfluence(
        route`/wiki/api/v2/pages?space-id=${space.id}&title=${params.title}&limit=1`,
        { headers: { Accept: 'application/json' } }
      );
    if (existingRes.ok) {
      const existingJson = (await existingRes.json()) as {
        results?: Array<{ id: string; title: string }>;
      };
      if (existingJson.results && existingJson.results.length > 0) {
        return {
          id: existingJson.results[0].id,
          title: existingJson.results[0].title
        };
      }
    }

    const createRes = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        spaceId: space.id,
        status: 'current',
        title: params.title,
        body: {
          representation: 'storage',
          value: params.storageHtml
        }
      })
    });
    if (!createRes.ok) {
      return null;
    }
    const created = (await createRes.json()) as { id: string; title: string };
    return { id: created.id, title: created.title };
  } catch {
    return null;
  }
}
