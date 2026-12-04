import { useEffect, useState } from 'react';
import type { ApiProblem } from '../shared/contracts.js';

export class ApiError extends Error {
  constructor(readonly status: number, readonly problem: ApiProblem) {
    super(problem.message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api' + path, {
    ...init,
    signal: init?.signal ?? AbortSignal.timeout(15_000),
  });
  if (response.ok) return response.json() as Promise<T>;
  const body: unknown = await response.json().catch(() => null);
  if (body && typeof body === 'object' && 'code' in body && typeof body.code === 'string' &&
      'message' in body && typeof body.message === 'string' &&
      'requestId' in body && typeof body.requestId === 'string') {
    throw new ApiError(response.status, body as ApiProblem);
  }
  throw new Error('The response could not be confirmed.');
}

export type Resource<T> = { loading: true } | { loading: false; data: T } | { loading: false; error: string };
const loading = { loading: true } as const;

export function useResource<T>(path: string, revision: number): Resource<T> {
  const [result, setResult] = useState<{ path: string; revision: number; value: Resource<T> }>();

  useEffect(() => {
    const controller = new AbortController();
    function finish(value: Resource<T>) {
      if (!controller.signal.aborted) setResult({ path, revision, value });
    }
    void api<T>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) }).then(
      (data) => finish({ loading: false, data }),
      (error: unknown) => finish({
        loading: false, error: error instanceof ApiError ? error.message : 'Could not load data. Try again.',
      }),
    );
    return () => controller.abort();
  }, [path, revision]);

  return result?.path === path && result.revision === revision ? result.value : loading;
}
