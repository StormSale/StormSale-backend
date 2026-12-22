/** An error whose message is safe to show to API clients. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
    /** Stable machine-readable code clients can branch on (e.g. PASSKEY_NOT_REGISTERED). */
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, message, details);
export const unauthorized = (message = 'Authentication required', code?: string) =>
  new HttpError(401, message, undefined, code);
export const forbidden = (message = 'You are not allowed to perform this action') =>
  new HttpError(403, message);
export const notFound = (message = 'Not found') => new HttpError(404, message);
export const conflict = (message: string) => new HttpError(409, message);
export const badGateway = (message: string) => new HttpError(502, message);
