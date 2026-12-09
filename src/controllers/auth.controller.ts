import { Request, Response } from 'express';
import { z } from 'zod';
import { AuthService } from '../services/auth.service';

const authService = new AuthService();

const challengeSchema = z.object({
  account: z.string().regex(/^G[A-Z2-7]{55}$/, 'Valid Stellar G-address is required')
});

const tokenSchema = z.object({
  transaction: z.string().min(20),
  clientSignature: z.string().min(32),
  orgId: z.string().min(1).optional()
});

export class AuthController {
  async getChallenge(req: Request, res: Response) {
    try {
      const account = (req.query.account ?? req.body?.account) as string;
      const parsed = challengeSchema.parse({ account });
      const challenge = authService.createChallenge(parsed.account);
      res.status(200).json({
        transaction: challenge.transaction,
        network_passphrase: challenge.network_passphrase
      });
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Challenge generation failed';
      res.status(400).json({ error: message });
    }
  }

  async issueToken(req: Request, res: Response) {
    try {
      const parsed = tokenSchema.parse(req.body);
      const result = await authService.exchangeToken(parsed);
      res.status(200).json(result);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Authentication failed';
      res.status(401).json({ error: message });
    }
  }
}
