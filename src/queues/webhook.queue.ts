import crypto from 'crypto';

export const WEBHOOK_DLQ_NAME = 'stormsale-webhook-dlq';
export const WEBHOOK_FAILURE_ALERT_THRESHOLD = 20;

export interface ExhaustedWebhookJob {
  jobId: string;
  webhookId: string;
  organizationId: string;
  endpointUrl: string;
  event: string;
  payload: unknown;
  attemptsMade: number;
  lastError: string;
  httpStatus?: number;
}

export interface DeadLetterEntry extends ExhaustedWebhookJob {
  dlqId: string;
  movedAt: string;
}

export interface WebhookFailureAlert {
  webhookId: string;
  organizationId: string;
  endpointUrl: string;
  failureCount: number;
  threshold: number;
  severity: 'WARNING' | 'CRITICAL';
  message: string;
  triggeredAt: string;
}

export interface DlqBackendAdapter {
  add(name: string, data: DeadLetterEntry): Promise<void>;
}

export class InMemoryDlqAdapter implements DlqBackendAdapter {
  public readonly items: DeadLetterEntry[] = [];

  async add(_name: string, data: DeadLetterEntry): Promise<void> {
    this.items.push(data);
  }
}

export type AlertDispatcher = (alert: WebhookFailureAlert) => Promise<void> | void;

export class WebhookDeadLetterQueue {
  private readonly adapter: DlqBackendAdapter;
  private readonly alertThreshold: number;
  private readonly onAlert?: AlertDispatcher;

  constructor(options: {
    adapter?: DlqBackendAdapter;
    alertThreshold?: number;
    onAlert?: AlertDispatcher;
  } = {}) {
    this.adapter = options.adapter ?? new InMemoryDlqAdapter();
    this.alertThreshold = options.alertThreshold ?? WEBHOOK_FAILURE_ALERT_THRESHOLD;
    this.onAlert = options.onAlert;
  }

  async enqueueExhaustedJob(
    job: ExhaustedWebhookJob,
    updatedFailureCount: number,
    now: Date = new Date()
  ): Promise<{
    enqueued: boolean;
    entry: DeadLetterEntry;
    alertTriggered: boolean;
    alert?: WebhookFailureAlert;
  }> {
    const entry: DeadLetterEntry = {
      ...job,
      dlqId: 'dlq_' + crypto.randomBytes(8).toString('hex'),
      movedAt: now.toISOString()
    };

    try {
      await this.adapter.add(WEBHOOK_DLQ_NAME, entry);
    } catch {
      return { enqueued: false, entry, alertTriggered: false };
    }

    if (updatedFailureCount > this.alertThreshold) {
      const alert: WebhookFailureAlert = {
        webhookId: job.webhookId,
        organizationId: job.organizationId,
        endpointUrl: job.endpointUrl,
        failureCount: updatedFailureCount,
        threshold: this.alertThreshold,
        severity: updatedFailureCount > this.alertThreshold * 2 ? 'CRITICAL' : 'WARNING',
        message: `Webhook endpoint ${job.endpointUrl} exceeded failure threshold (${updatedFailureCount} > ${this.alertThreshold})`,
        triggeredAt: now.toISOString()
      };
      if (this.onAlert) {
        try {
          await this.onAlert(alert);
        } catch {
          // Swallow alert sink error to prevent unhandled exception in worker
        }
      }
      return { enqueued: true, entry, alertTriggered: true, alert };
    }

    return { enqueued: true, entry, alertTriggered: false };
  }
}
