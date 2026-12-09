import { NextFunction, Request, Response } from 'express';
import {
  API_KEY_PREFIX,
  ApiKeyService,
  StoredApiKeyRecord,
  verifyApiKeyRecord
} from '../services/apikey.service';

export interface ApiKeyRequest extends Request {
  apiKeyContext?: {
    id: string;
    organizationId: string;
    scopes: string[];
  };
}

export type ApiKeyLookup = (plaintextKey: string) => Promise<StoredApiKeyRecord | null>;

const defaultApiKeyService = new ApiKeyService();
const defaultLookup: ApiKeyLookup = (key) => defaultApiKeyService.findByPlaintextKey(key);

export function requireApiKey(
  requiredScope?: string,
  lookup: ApiKeyLookup = defaultLookup,
  nowProvider: () => Date = () => new Date()
) {
  return async (req: ApiKeyRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.header('authorization');
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Unauthorized: Bearer API key required' });
        return;
      }

      const token = authHeader.slice('Bearer '.length).trim();
      if (!token.startsWith(API_KEY_PREFIX)) {
        res.status(401).json({ error: 'Unauthorized: invalid API key prefix' });
        return;
      }

      const record = await lookup(token);
      const result = verifyApiKeyRecord({
        plaintextKey: token,
        record,
        requiredScope,
        now: nowProvider()
      });

      if (!result.valid || !result.record) {
        res.status(result.statusCode ?? 401).json({ error: result.reason || 'Unauthorized' });
        return;
      }

      req.apiKeyContext = {
        id: result.record.id,
        organizationId: result.record.organizationId,
        scopes: result.scopes ?? []
      };
      next();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'API key authentication failed';
      res.status(500).json({ error: message });
    }
  };
}
