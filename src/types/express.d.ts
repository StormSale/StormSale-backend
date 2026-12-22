import 'express';

declare global {
  namespace Express {
    interface Request {
      /** Set by the auth middleware when a valid passkey session token is present. */
      auth?: {
        address: string;
        credentialId: string;
        isAdmin: boolean;
      };
    }
  }
}

export {};
