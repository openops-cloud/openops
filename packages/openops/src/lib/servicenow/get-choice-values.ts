import { httpClient, HttpMethod } from '@openops/blocks-common';
import { logger } from '@openops/server-shared';
import { generateAuthHeader, ServiceNowAuth } from './auth';
import { getServiceNowTableHierarchy } from './get-table-fields';

export interface ServiceNowChoice {
  label: string;
  value: string;
}

type ServiceNowChoiceRecord = {
  label: string;
  value: string;
  name?: string;
};

async function fetchChoiceRecords(
  auth: ServiceNowAuth,
  tableQuery: string,
  fieldName: string,
  fields: string,
): Promise<ServiceNowChoiceRecord[]> {
  const response = await httpClient.sendRequest<{
    result: ServiceNowChoiceRecord[];
  }>({
    method: HttpMethod.GET,
    url: `https://${auth.instanceName}.service-now.com/api/now/table/sys_choice`,
    headers: {
      ...generateAuthHeader(auth),
      Accept: 'application/json',
    },
    queryParams: {
      sysparm_query: `${tableQuery}^element=${fieldName}^inactive=false^language=en`,
      sysparm_fields: fields,
      sysparm_limit: '1000',
    },
  });

  return response.body.result ?? [];
}

function toChoices(records: ServiceNowChoiceRecord[]): ServiceNowChoice[] {
  return records.map((choice) => ({
    label: choice.label || choice.value,
    value: choice.value,
  }));
}

/**
 * A table that inherits a field (e.g. sc_task.state from task) usually has no
 * choices of its own for it; ServiceNow then uses the choices of the nearest
 * parent table that defines them. We mirror that here.
 */
async function getInheritedChoiceRecords(
  auth: ServiceNowAuth,
  tableName: string,
  fieldName: string,
): Promise<ServiceNowChoiceRecord[]> {
  const parentTables = (
    await getServiceNowTableHierarchy(auth, tableName)
  ).slice(1);

  if (parentTables.length === 0) {
    return [];
  }

  const records = await fetchChoiceRecords(
    auth,
    `nameIN${parentTables.join(',')}`,
    fieldName,
    'label,value,name',
  );

  const nearestTable = parentTables.find((table) =>
    records.some((record) => record.name === table),
  );

  return records.filter((record) => record.name === nearestTable);
}

export async function getServiceNowChoiceValues(
  auth: ServiceNowAuth,
  tableName: string,
  fieldName: string,
): Promise<ServiceNowChoice[]> {
  try {
    const ownRecords = await fetchChoiceRecords(
      auth,
      `name=${tableName}`,
      fieldName,
      'label,value',
    );

    if (ownRecords.length > 0) {
      return toChoices(ownRecords);
    }

    return toChoices(
      await getInheritedChoiceRecords(auth, tableName, fieldName),
    );
  } catch (error) {
    logger.warn('Error fetching choice values', { error });
    return [];
  }
}
