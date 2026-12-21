import { spreadIfDefined } from '@openops/shared';
import axios, { AxiosError, AxiosInstance, isAxiosError } from 'axios';
import axiosRetry from 'axios-retry';
import { StatusCodes } from 'http-status-codes';

export class ApplicationAxiosError extends Error {
  constructor(
    public error: AxiosError,
    message?: string,
  ) {
    super(message);
  }
}

export class AxiosClient {
  private _axios: AxiosInstance;
  constructor(baseUrl: string, apiToken: string) {
    this._axios = axios.create({
      baseURL: baseUrl,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiToken}`,
      },
    });
    axiosRetry(this._axios, {
      retries: 3,
      retryDelay: (retryCount: number) => {
        return retryCount * 10000;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      retryCondition: (error: any) => {
        return (
          error?.response?.status &&
          error?.response?.status === StatusCodes.GATEWAY_TIMEOUT
        );
      },
    });
  }

  static isApplicationAxiosError(
    error: unknown,
  ): error is ApplicationAxiosError {
    return error instanceof ApplicationAxiosError;
  }

  async post<T>(url: string, data: unknown): Promise<T> {
    try {
      const response = await this._axios.post<T>(url, data);
      return response.data;
    } catch (error) {
      if (isAxiosError(error)) {
        throw this.formatAxiosError(error);
      } else {
        throw error;
      }
    }
  }

  async get<T>(
    url: string,
    opts: {
      params?: Record<string, string>;
      responseType?: 'arraybuffer' | undefined;
    },
  ): Promise<T> {
    try {
      const response = await this._axios.get<T>(url, {
        ...spreadIfDefined('params', opts.params),
        ...spreadIfDefined('responseType', opts.responseType),
      });
      return response.data;
    } catch (error) {
      if (isAxiosError(error)) {
        throw this.formatAxiosError(error);
      } else {
        throw error;
      }
    }
  }

  private formatAxiosError(error: AxiosError): Error {
    const { request, response, message } = error;
    const newError = new ApplicationAxiosError(
      error,
      JSON.stringify({
        message,
        // No request headers: they carry the worker or engine token, and this message gets logged.
        request: request && {
          method: request.method,
          url: request.path,
        },
        response: response && {
          status: response.status,
          headers: response.headers,
          data: response.data,
        },
      }),
    );
    return newError;
  }
}
