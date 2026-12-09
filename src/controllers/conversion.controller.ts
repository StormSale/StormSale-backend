import crypto from 'crypto';
import { Request, Response } from 'express';
import { z } from 'zod';

const conversionSchema = z.object({
  externalRefId: z.string().min(2).max(128),
  campaignId: z.string().min(1),
  affiliateWallet: z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid Stellar affiliate wallet'),
  saleAmount: z.number().positive(),
  currency: z.string().default('XLM')
});

export type ConversionInput = z.infer<typeof conversionSchema>;

export interface ConversionRecord extends ConversionInput {
  conversionId: string;
  idempotencyKey: string | null;
  recordedAt: string;
}

export class ConversionController {
  private readonly onRecord?: (record: ConversionRecord) => Promise<void> | void;

  constructor(onRecord?: (record: ConversionRecord) => Promise<void> | void) {
    this.onRecord = onRecord;
  }

  ingestConversion = async (req: Request, res: Response) => {
    try {
      const parsed = conversionSchema.parse(req.body);
      const record: ConversionRecord = {
        ...parsed,
        conversionId: 'conv_' + crypto.randomBytes(8).toString('hex'),
        idempotencyKey: req.header('Idempotency-Key') ?? null,
        recordedAt: new Date().toISOString()
      };
      if (this.onRecord) {
        await this.onRecord(record);
      }
      res.status(201).json(record);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Conversion ingestion failed';
      res.status(500).json({ error: message });
    }
  };
}
