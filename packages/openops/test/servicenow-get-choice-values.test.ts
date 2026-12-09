import { httpClient, HttpMethod } from '@openops/blocks-common';
import { ServiceNowAuth } from '../src/lib/servicenow/auth';
import { getServiceNowChoiceValues } from '../src/lib/servicenow/get-choice-values';

jest.mock('@openops/blocks-common', () => ({
  httpClient: {
    sendRequest: jest.fn(),
  },
  HttpMethod: {
    GET: 'GET',
  },
}));

describe('getServiceNowChoiceValues', () => {
  const mockAuth: ServiceNowAuth = {
    username: 'testuser',
    password: 'testpass',
    instanceName: 'dev12345',
  };

  beforeEach(() => {
    jest.resetAllMocks();
  });

  test('should fetch choice values for a field', async () => {
    (httpClient.sendRequest as jest.Mock).mockResolvedValue({
      body: {
        result: [
          { label: 'Option A', value: 'a' },
          { label: 'Option B', value: 'b' },
          { label: 'Option C', value: 'c' },
        ],
      },
    });

    const choices = await getServiceNowChoiceValues(
      mockAuth,
      'incident',
      'priority',
    );

    expect(httpClient.sendRequest).toHaveBeenCalledWith({
      method: HttpMethod.GET,
      url: 'https://dev12345.service-now.com/api/now/table/sys_choice',
      headers: {
        Authorization: expect.stringContaining('Basic'),
        Accept: 'application/json',
      },
      queryParams: {
        sysparm_query:
          'name=incident^element=priority^inactive=false^language=en',
        sysparm_fields: 'label,value',
        sysparm_limit: '1000',
      },
    });

    expect(choices).toEqual([
      { label: 'Option A', value: 'a' },
      { label: 'Option B', value: 'b' },
      { label: 'Option C', value: 'c' },
    ]);
  });

  test('should fall back to value when label is missing', async () => {
    (httpClient.sendRequest as jest.Mock).mockResolvedValue({
      body: {
        result: [
          { label: '', value: 'a' },
          { label: null, value: 'b' },
        ],
      },
    });

    const choices = await getServiceNowChoiceValues(
      mockAuth,
      'incident',
      'priority',
    );

    expect(choices).toEqual([
      { label: 'a', value: 'a' },
      { label: 'b', value: 'b' },
    ]);
  });

  test('should return an empty array on API error', async () => {
    (httpClient.sendRequest as jest.Mock).mockRejectedValue(
      new Error('API Error'),
    );

    const choices = await getServiceNowChoiceValues(
      mockAuth,
      'incident',
      'priority',
    );

    expect(choices).toEqual([]);
  });

  describe('when the table has no choices of its own for the field', () => {
    const mockSend = httpClient.sendRequest as jest.Mock;

    const choicesResponse = (
      result: Array<{ label: string; value: string; name?: string }>,
    ) => ({ body: { result } });

    const tableRecord = (name: string, parent?: string) => ({
      body: { result: [{ name, 'super_class.name': parent }] },
    });

    test('should return the choices inherited from the parent table', async () => {
      mockSend
        .mockResolvedValueOnce(choicesResponse([]))
        .mockResolvedValueOnce(tableRecord('sc_task', 'task'))
        .mockResolvedValueOnce(tableRecord('task'))
        .mockResolvedValueOnce(
          choicesResponse([
            { label: 'Open', value: '1', name: 'task' },
            { label: 'Work in Progress', value: '2', name: 'task' },
          ]),
        );

      const choices = await getServiceNowChoiceValues(
        mockAuth,
        'sc_task',
        'state',
      );

      expect(choices).toEqual([
        { label: 'Open', value: '1' },
        { label: 'Work in Progress', value: '2' },
      ]);
      expect(mockSend).toHaveBeenLastCalledWith({
        method: HttpMethod.GET,
        url: 'https://dev12345.service-now.com/api/now/table/sys_choice',
        headers: {
          Authorization: expect.stringContaining('Basic'),
          Accept: 'application/json',
        },
        queryParams: {
          sysparm_query: 'nameINtask^element=state^inactive=false^language=en',
          sysparm_fields: 'label,value,name',
          sysparm_limit: '1000',
        },
      });
    });

    test('should use the nearest parent table that defines choices', async () => {
      mockSend
        .mockResolvedValueOnce(choicesResponse([]))
        .mockResolvedValueOnce(tableRecord('child', 'parent'))
        .mockResolvedValueOnce(tableRecord('parent', 'grandparent'))
        .mockResolvedValueOnce(tableRecord('grandparent'))
        .mockResolvedValueOnce(
          choicesResponse([
            { label: 'Grandparent option', value: 'g', name: 'grandparent' },
            { label: 'Parent option', value: 'p', name: 'parent' },
          ]),
        );

      const choices = await getServiceNowChoiceValues(
        mockAuth,
        'child',
        'state',
      );

      expect(choices).toEqual([{ label: 'Parent option', value: 'p' }]);
      expect(mockSend).toHaveBeenLastCalledWith(
        expect.objectContaining({
          queryParams: expect.objectContaining({
            sysparm_query:
              'nameINparent,grandparent^element=state^inactive=false^language=en',
          }),
        }),
      );
    });

    test('should not look up parent tables when the table has its own choices', async () => {
      mockSend.mockResolvedValueOnce(
        choicesResponse([{ label: 'New', value: '1' }]),
      );

      const choices = await getServiceNowChoiceValues(
        mockAuth,
        'incident',
        'state',
      );

      expect(choices).toEqual([{ label: 'New', value: '1' }]);
      expect(mockSend).toHaveBeenCalledTimes(1);
    });

    test('should return an empty array when the table has no parent', async () => {
      mockSend
        .mockResolvedValueOnce(choicesResponse([]))
        .mockResolvedValueOnce(tableRecord('task'));

      const choices = await getServiceNowChoiceValues(
        mockAuth,
        'task',
        'state',
      );

      expect(choices).toEqual([]);
      expect(mockSend).toHaveBeenCalledTimes(2);
    });

    test('should return an empty array when the parent table lookup fails', async () => {
      mockSend
        .mockResolvedValueOnce(choicesResponse([]))
        .mockRejectedValueOnce(new Error('403 sys_db_object'));

      const choices = await getServiceNowChoiceValues(
        mockAuth,
        'sc_task',
        'state',
      );

      expect(choices).toEqual([]);
    });

    test('should return an empty array when the parent choices lookup fails', async () => {
      mockSend
        .mockResolvedValueOnce(choicesResponse([]))
        .mockResolvedValueOnce(tableRecord('sc_task', 'task'))
        .mockResolvedValueOnce(tableRecord('task'))
        .mockRejectedValueOnce(new Error('API Error'));

      const choices = await getServiceNowChoiceValues(
        mockAuth,
        'sc_task',
        'state',
      );

      expect(choices).toEqual([]);
    });
  });

  test('should return an empty array when no choices are found', async () => {
    (httpClient.sendRequest as jest.Mock).mockResolvedValue({
      body: { result: [] },
    });

    const choices = await getServiceNowChoiceValues(
      mockAuth,
      'incident',
      'priority',
    );

    expect(choices).toEqual([]);
  });
});
