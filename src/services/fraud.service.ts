import { EventEmitter } from 'events';
import { prisma } from '../config/prisma';

export const CRITICAL_PAUSE_THRESHOLD = 2;
export const CRITICAL_WINDOW_MS = 24 * 60 * 60 * 1000;
export const AFFILIATE_FRAUD_PAUSED_EVENT = 'affiliate.fraud_paused';

export interface AffiliateFraudPausedPayload {
  event: typeof AFFILIATE_FRAUD_PAUSED_EVENT;
  affiliateAddress: string;
  campaignId: string;
  criticalCount24h: number;
  pausedAt: string;
  reason: string;
}

export const fraudEventBus = new EventEmitter();


export interface EvaluateFraudInput {
  campaignId: string;
  affiliateAddress: string;
  clickTimestamp: string;
  conversionTimestamp: string;
  ipHash: string;
  velocityPerMinute?: number;
  campaignMeanVelocity?: number;
  campaignStdDev?: number;
}

export type RiskScoreLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export class FraudService {
  async evaluateRisk(input: EvaluateFraudInput) {
    const affiliate = input.affiliateAddress.toLowerCase();
    const clickTime = new Date(input.clickTimestamp).getTime();
    const convTime = new Date(input.conversionTimestamp).getTime();
    const timeDeltaSeconds = Math.max(0, (convTime - clickTime) / 1000);

    const isInstantAnomaly = timeDeltaSeconds < 2.0;

    const velocity = input.velocityPerMinute ?? 1.0;
    const mean = input.campaignMeanVelocity ?? 2.0;
    const stdDev = input.campaignStdDev && input.campaignStdDev > 0 ? input.campaignStdDev : 1.0;

    const zScore = Number(((velocity - mean) / stdDev).toFixed(2));
    const isVelocityAnomaly = zScore >= 3.0;

    let riskLevel: RiskScoreLevel = 'LOW';
    const reasons: string[] = [];

    if (isVelocityAnomaly && isInstantAnomaly) {
      riskLevel = 'CRITICAL';
      reasons.push('High burst velocity (Z >= 3.0) combined with sub-2s click-to-conversion delta');
    } else if (isVelocityAnomaly) {
      riskLevel = 'HIGH';
      reasons.push(`Velocity burst anomaly: Z-score is ${zScore} (> 3.0 standard deviations)`);
    } else if (isInstantAnomaly) {
      riskLevel = 'HIGH';
      reasons.push(`Instant click-to-conversion anomaly: ${timeDeltaSeconds}s elapsed (< 2.0s threshold)`);
    } else if (zScore >= 2.0) {
      riskLevel = 'MEDIUM';
      reasons.push(`Elevated velocity: Z-score is ${zScore} (> 2.0 standard deviations)`);
    }

    const isAnomaly = isVelocityAnomaly || isInstantAnomaly;

    // Check prior records for affiliate to evaluate 24h CRITICAL count and existing pause state
    const priorRecords = await prisma.fraudRecord.findMany({
      where: { affiliateAddress: affiliate },
      orderBy: { createdAt: 'desc' }
    });

    const latestExisting = priorRecords[0] || null;
    const windowStartMs = Date.now() - CRITICAL_WINDOW_MS;
    const priorCriticalCount24h = priorRecords.filter(
      (r) => r.riskLevel === 'CRITICAL' && new Date(r.createdAt).getTime() >= windowStartMs
    ).length;

    const totalCriticalCount24h = priorCriticalCount24h + (riskLevel === 'CRITICAL' ? 1 : 0);
    const shouldAutoPause = totalCriticalCount24h >= CRITICAL_PAUSE_THRESHOLD;
    const wasAlreadyPaused = Boolean(latestExisting?.isPaused);
    const isPaused = wasAlreadyPaused || shouldAutoPause;

    const reasonText = reasons.length > 0 ? reasons.join('; ') : 'Normal telemetry bounds';

    if (shouldAutoPause && !wasAlreadyPaused) {
      await prisma.fraudRecord.updateMany({
        where: { affiliateAddress: affiliate },
        data: { isPaused: true }
      });
    }

    const created = await prisma.fraudRecord.create({
      data: {
        campaignId: input.campaignId,
        affiliateAddress: affiliate,
        riskLevel,
        velocityZScore: zScore,
        isAnomaly,
        isPaused,
        reason: shouldAutoPause
          ? `${reasonText}; Auto-paused after ${totalCriticalCount24h} CRITICAL evaluations in 24h`
          : reasonText,
      }
    });

    let emittedWebhookEvent: AffiliateFraudPausedPayload | null = null;
    if (shouldAutoPause && !wasAlreadyPaused) {
      emittedWebhookEvent = {
        event: AFFILIATE_FRAUD_PAUSED_EVENT,
        affiliateAddress: affiliate,
        campaignId: input.campaignId,
        criticalCount24h: totalCriticalCount24h,
        pausedAt: new Date().toISOString(),
        reason: created.reason || 'Consecutive CRITICAL fraud evaluations',
      };
      fraudEventBus.emit(AFFILIATE_FRAUD_PAUSED_EVENT, emittedWebhookEvent);
    }

    return {
      ...created,
      criticalCount24h: totalCriticalCount24h,
      emittedEvent: emittedWebhookEvent ? AFFILIATE_FRAUD_PAUSED_EVENT : null,
    };
  }

  async getAffiliateRiskProfile(affiliateAddress: string) {
    const affiliate = affiliateAddress.toLowerCase();
    const records = await prisma.fraudRecord.findMany({
      where: { affiliateAddress: affiliate },
      orderBy: { createdAt: 'desc' }
    });

    const latest = records[0] || null;

    return {
      affiliateAddress: affiliate,
      isPaused: latest?.isPaused || false,
      currentRiskLevel: latest?.riskLevel || 'LOW',
      totalEvaluations: records.length,
      anomaliesDetected: records.filter((r) => r.isAnomaly).length,
      latestRecord: latest,
      history: records.slice(0, 10)
    };
  }

  async setAffiliatePauseStatus(affiliateAddress: string, isPaused: boolean, reason?: string) {
    const affiliate = affiliateAddress.toLowerCase();
    await prisma.fraudRecord.updateMany({
      where: { affiliateAddress: affiliate },
      data: { isPaused, reason: reason || (isPaused ? 'Manually paused by operator' : 'Manually unpaused') }
    });

    return {
      affiliateAddress: affiliate,
      isPaused,
      updatedAt: new Date()
    };
  }
}

