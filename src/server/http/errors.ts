import type { ApiProblem } from '../../shared/contracts.js';

export class HttpProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: ApiProblem['details'],
  ) {
    super(message);
  }
}

export function invalid(message: string) {
  return new HttpProblem(400, 'INVALID_REQUEST', message);
}

export function notFound(message: string, details?: ApiProblem['details']) {
  return new HttpProblem(404, 'NOT_FOUND', message, details);
}
