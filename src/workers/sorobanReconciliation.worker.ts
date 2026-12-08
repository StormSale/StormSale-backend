import { prisma } from '../config/prisma';

export const DEFAULT_RECONCILIATION_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const DEFAULT_TOLERANCE_XLM = 0.001;

export interface ActiveCampaignBudget {
  id: string;
  title: string;
  onChainId: string;
  budget: number;
  currency: string;
}

export interface OnChainCampaignState {
  onChainId: string;
  remainingBudgetXlm: number;
  status?: string;
}

export interface SorobanCampaignReader {
  get_campaign(onChainId: string): Promise<OnChainCampaignState>;
}

export interface ReconciliationCampaignStore {
  findActiveCampaigns(): Promise<ActiveCampaignBudget[]>;
}

export interface BudgetDiscrepancy {
  campaignId: string;
  title: string;
  onChainId: string;
  dbBudgetXlm: number;
  onChainBudgetXlm: number;
  deltaXlm: number;
  absDeltaXlm: number;
  detectedAt: string;
}

export interface ReconciliationErrorEntry {
  campaignId: string;
  onChainId: string;
  message: string;
}

export interface ReconciliationReport {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  toleranceXlm: number;
  totalChecked: number;
  matchedCount: number;
  discrepancyCount: number;
  errorCount: number;
  discrepancies: BudgetDiscrepancy[];
  errors: ReconciliationErrorEntry[];
}

export interface ReconciliationWorkerOptions {
  intervalMs?: number;
  toleranceXlm?: number;
  onAlert?: (discrepancy: BudgetDiscrepancy) => Promise<void> | void;
  logger?: (level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>) => void;
}

export class PrismaReconciliationCampaignStore implements ReconciliationCampaignStore {
  async findActiveCampaigns(): Promise<ActiveCampaignBudget[]> {
    return prisma.campaign.findMany({
      where: { budget: { gt: 0 } },
      select: {
        id: true,
        title: true,
        onChainId: true,
        budget: true,
        currency: true,
      },
    });
  }
}

export class SorobanBudgetReconciliationWorker {
  private readonly contractReader: SorobanCampaignReader;
  private readonly store: ReconciliationCampaignStore;
  private readonly intervalMs: number;
  private readonly toleranceXlm: number;
  private readonly onAlert?: (discrepancy: BudgetDiscrepancy) => Promise<void> | void;
  private readonly logger: (
    level: 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ) => void;
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(
    contractReader: SorobanCampaignReader,
    store: ReconciliationCampaignStore = new PrismaReconciliationCampaignStore(),
    options: ReconciliationWorkerOptions = {},
  ) {
    this.contractReader = contractReader;
    this.store = store;
    this.intervalMs = options.intervalMs ?? DEFAULT_RECONCILIATION_INTERVAL_MS;
    this.toleranceXlm = options.toleranceXlm ?? DEFAULT_TOLERANCE_XLM;
    this.onAlert = options.onAlert;
    this.logger =
      options.logger ??
      ((level, message, meta) => {
        const entry = JSON.stringify({
          component: 'soroban-reconciliation-worker',
          level,
          message,
          ...meta,
        });
        if (level === 'error') {
          console.error(entry);
        } else if (level === 'warn') {
          console.warn(entry);
        } else {
          console.log(entry);
        }
      });
  }

  async runOnce(): Promise<ReconciliationReport> {
    if (this.isRunning) {
      throw new Error('Reconciliation cycle is already in progress');
    }

    this.isRunning = true;
    const startMs = Date.now();
    const startedAt = new Date(startMs).toISOString();
    const discrepancies: BudgetDiscrepancy[] = [];
    const errors: ReconciliationErrorEntry[] = [];
    let matchedCount = 0;

    try {
      const campaigns = await this.store.findActiveCampaigns();

      for (const campaign of campaigns) {
        try {
          const onChain = await this.contractReader.get_campaign(campaign.onChainId);
          const deltaXlm = Number((onChain.remainingBudgetXlm - campaign.budget).toFixed(7));
          const absDeltaXlm = Number(Math.abs(deltaXlm).toFixed(7));

          if (absDeltaXlm > this.toleranceXlm) {
            const discrepancy: BudgetDiscrepancy = {
              campaignId: campaign.id,
              title: campaign.title,
              onChainId: campaign.onChainId,
              dbBudgetXlm: campaign.budget,
              onChainBudgetXlm: onChain.remainingBudgetXlm,
              deltaXlm,
              absDeltaXlm,
              detectedAt: new Date().toISOString(),
            };
            discrepancies.push(discrepancy);
            this.logger('warn', 'On-chain/off-chain campaign budget discrepancy detected', {
              campaignId: campaign.id,
              onChainId: campaign.onChainId,
              dbBudgetXlm: campaign.budget,
              onChainBudgetXlm: onChain.remainingBudgetXlm,
              deltaXlm,
            });
            if (this.onAlert) {
              await this.onAlert(discrepancy);
            }
          } else {
            matchedCount += 1;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          errors.push({
            campaignId: campaign.id,
            onChainId: campaign.onChainId,
            message,
          });
          this.logger('error', 'Failed to query on-chain campaign state during reconciliation', {
            campaignId: campaign.id,
            onChainId: campaign.onChainId,
            error: message,
          });
        }
      }

      const endMs = Date.now();
      const report: ReconciliationReport = {
        startedAt,
        finishedAt: new Date(endMs).toISOString(),
        durationMs: endMs - startMs,
        toleranceXlm: this.toleranceXlm,
        totalChecked: campaigns.length,
        matchedCount,
        discrepancyCount: discrepancies.length,
        errorCount: errors.length,
        discrepancies,
        errors,
      };

      this.logger('info', 'Soroban budget reconciliation cycle completed', {
        totalChecked: report.totalChecked,
        matchedCount: report.matchedCount,
        discrepancyCount: report.discrepancyCount,
        errorCount: report.errorCount,
        durationMs: report.durationMs,
      });

      return report;
    } finally {
      this.isRunning = false;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runOnce().catch((err) => {
        this.logger('error', 'Scheduled reconciliation cycle failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, this.intervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isScheduled(): boolean {
    return this.timer !== null;
  }
}
