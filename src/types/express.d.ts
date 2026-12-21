import 'express';

declare global {
  namespace Express {
    interface Request {
      /** Set by the auth middleware when a valid wallet session token is present. */
      auth?: {
        address: string;
        isAdmin: boolean;
      };
    }
  }
}

export {};
