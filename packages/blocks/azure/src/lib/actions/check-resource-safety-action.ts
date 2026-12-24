import { createAction, Property } from '@openops/blocks-framework';
import {
  azureAuth,
  getUseHostSessionProperty,
  makeHttpRequest,
} from '@openops/common';
import { AxiosHeaders } from 'axios';
import { getAzureAccessToken } from '../auth/get-azure-access-token';

const AZURE_MANAGEMENT_ORIGIN = 'https://management.azure.com';
const LOCKS_API_VERSION = '2020-05-01';
const SQL_FAILOVER_GROUPS_API_VERSION = '2023-08-01';
const LOCK_PROVIDER_SEGMENT = /\/providers\/Microsoft\.Authorization\/locks\//i;
const SQL_SERVER_PATTERN =
  /^(\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.Sql\/servers\/[^/]+)(?:\/databases\/[^/]+)?$/i;

interface AzureListResponse<T> {
  value?: T[];
  nextLink?: string;
}

interface AzureManagementLock {
  id: string;
  name: string;
  properties?: {
    level?: string;
    notes?: string;
  };
}

interface AzureFailoverGroup {
  id: string;
  name: string;
  properties?: {
    replicationRole?: string;
    replicationState?: string;
    databases?: string[];
  };
}

export interface ManagementLockSummary {
  id: string;
  name: string;
  level: string;
  scope: string;
  notes?: string;
}

export interface FailoverGroupSummary {
  id: string;
  name: string;
  replicationRole?: string;
  replicationState?: string;
}

export interface ResourceSafetyCheckResult {
  resourceId: string;
  safe: boolean;
  locks: ManagementLockSummary[];
  failoverGroups: FailoverGroupSummary[];
  reasons: string[];
}

function isValidArmScope(resourceId: string): boolean {
  if (!resourceId.startsWith('/')) {
    return false;
  }
  const segments = resourceId.slice(1).split('/');
  if (
    segments.length < 2 ||
    segments[0].toLowerCase() !== 'subscriptions' ||
    segments.some((segment) => segment.length === 0)
  ) {
    return false;
  }
  if (segments.length === 2) {
    return true;
  }
  if (segments.length < 4 || segments[2].toLowerCase() !== 'resourcegroups') {
    return false;
  }
  if (segments.length === 4) {
    return true;
  }
  return (
    segments.length >= 8 &&
    segments[4].toLowerCase() === 'providers' &&
    segments.length % 2 === 0
  );
}

function normalizeResourceId(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? '';
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === '/') {
    end -= 1;
  }
  const normalized = trimmed.slice(0, end);
  if (
    !normalized ||
    normalized.includes('..') ||
    /[?#\\\s]/.test(normalized) ||
    !isValidArmScope(normalized)
  ) {
    throw new Error(
      'Invalid Azure resource ID. Provide a full ARM scope starting with /subscriptions/{subscriptionId}.',
    );
  }
  return normalized;
}

function isRelevantLockScope(lockScope: string, targetScope: string): boolean {
  const lock = lockScope.toLowerCase();
  const target = targetScope.toLowerCase();
  return (
    lock === target ||
    target.startsWith(`${lock}/`) ||
    lock.startsWith(`${target}/`)
  );
}

async function fetchAzureList<T>(
  initialUrl: string,
  headers: AxiosHeaders,
): Promise<T[]> {
  const items: T[] = [];
  let url: string | undefined = initialUrl;

  while (url) {
    if (!url.startsWith(`${AZURE_MANAGEMENT_ORIGIN}/`)) {
      throw new Error(`Unexpected Azure pagination link: ${url}`);
    }
    const response: AzureListResponse<T> = await makeHttpRequest<
      AzureListResponse<T>
    >('GET', url, headers);
    if (response.value?.length) {
      items.push(...response.value);
    }
    url = response.nextLink;
  }

  return items;
}

async function fetchManagementLocks(
  resourceId: string,
  headers: AxiosHeaders,
): Promise<ManagementLockSummary[]> {
  const locks = await fetchAzureList<AzureManagementLock>(
    `${AZURE_MANAGEMENT_ORIGIN}${resourceId}/providers/Microsoft.Authorization/locks?api-version=${LOCKS_API_VERSION}`,
    headers,
  );

  const uniqueLocks = new Map<string, ManagementLockSummary>();
  for (const lock of locks) {
    const level = lock.properties?.level ?? 'NotSpecified';
    const scope = lock.id.split(LOCK_PROVIDER_SEGMENT)[0];
    if (level === 'NotSpecified' || !isRelevantLockScope(scope, resourceId)) {
      continue;
    }
    const key = lock.id.toLowerCase();
    if (!uniqueLocks.has(key)) {
      uniqueLocks.set(key, {
        id: lock.id,
        name: lock.name,
        level,
        scope,
        ...(lock.properties?.notes ? { notes: lock.properties.notes } : {}),
      });
    }
  }
  return Array.from(uniqueLocks.values());
}

async function fetchSqlFailoverGroups(
  resourceId: string,
  headers: AxiosHeaders,
): Promise<FailoverGroupSummary[]> {
  const match = SQL_SERVER_PATTERN.exec(resourceId);
  if (!match) {
    return [];
  }
  const serverId = match[1];
  const isDatabase = resourceId.toLowerCase() !== serverId.toLowerCase();
  const targetId = resourceId.toLowerCase();

  const groups = await fetchAzureList<AzureFailoverGroup>(
    `${AZURE_MANAGEMENT_ORIGIN}${serverId}/failoverGroups?api-version=${SQL_FAILOVER_GROUPS_API_VERSION}`,
    headers,
  );

  return groups
    .filter(
      (group) =>
        !isDatabase ||
        (group.properties?.databases ?? []).some(
          (dbId) => dbId.toLowerCase() === targetId,
        ),
    )
    .map((group) => ({
      id: group.id,
      name: group.name,
      ...(group.properties?.replicationRole
        ? { replicationRole: group.properties.replicationRole }
        : {}),
      ...(group.properties?.replicationState
        ? { replicationState: group.properties.replicationState }
        : {}),
    }));
}

export const checkResourceSafetyAction = createAction({
  auth: azureAuth,
  name: 'check_resource_safety',
  displayName: 'Check Resource Safety',
  description:
    'Check Azure management locks (including inherited parent scopes) and SQL failover group membership before running a remediation or approval step.',
  isWriteAction: false,
  props: {
    useHostSession: getUseHostSessionProperty('Azure', 'az login'),
    resourceId: Property.ShortText({
      displayName: 'Resource ID',
      description:
        'Full Azure Resource Manager (ARM) ID or scope to inspect (for example, a VM, disk, VNet, subnet, Recovery Services vault, SQL server, SQL database, resource group, or subscription).',
      required: true,
    }),
  },
  async run(context): Promise<ResourceSafetyCheckResult> {
    const resourceId = normalizeResourceId(context.propsValue.resourceId);
    const token = await getAzureAccessToken(
      context.auth,
      Boolean(context.propsValue.useHostSession?.['useHostSessionCheckbox']),
    );
    const headers = new AxiosHeaders({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    });

    const [locks, failoverGroups] = await Promise.all([
      fetchManagementLocks(resourceId, headers),
      fetchSqlFailoverGroups(resourceId, headers),
    ]);

    const reasons = [
      ...locks.map(
        (lock) => `Lock "${lock.name}" (${lock.level}) at ${lock.scope}`,
      ),
      ...failoverGroups.map((group) => {
        const role = group.replicationRole ? ` (${group.replicationRole})` : '';
        return `SQL failover group "${group.name}"${role} protects this resource`;
      }),
    ];

    return {
      resourceId,
      safe: reasons.length === 0,
      locks,
      failoverGroups,
      reasons,
    };
  },
});
