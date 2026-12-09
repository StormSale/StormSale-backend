import { prisma } from '../config/prisma';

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

export interface CampaignVelocityBaseline {
  mean: number;
  stdDev: number;
  sampleSize: number;
  usedFallback: boolean;
}

export type RiskScoreLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export const MIN_BASELINE_SAMPLES = 10;
export const FALLBACK_MEAN_VELOCITY = 2.0;
export const FALLBACK_STD_DEV = 1.0;

/**
 * Pure statistical helper computing hourly velocity mean (mu) and standard deviation (sigma).
 * Falls back to safe defaults when sampleSize < MIN_BASELINE_SAMPLES or sigma === 0.
 */
export function calculateVelocityBaseline(
  hourlySamples: number[],
  fallbackMean = FALLBACK_MEAN_VELOCITY,
  fallbackStdDev = FALLBACK_STD_DEV
): CampaignVelocityBaseline {
  const valid = hourlySamples.filter((n) => Number.isFinite(n) && n >= 0);
  if (valid.length < MIN_BASELINE_SAMPLES) {
    return {
      mean: fallbackMean,
      stdDev: fallbackStdDev,
      sampleSize: valid.length,
      usedFallback: true,
    };
  }

  const mean = valid.reduce((sum, v) => sum + v, 0) / valid.length;
  const variance = valid.reduce((sum, v) => sum + (v - mean) ** 2, 0) / valid.length;
  const stdDev = Math.sqrt(variance);

  if (stdDev <= 0) {
    return {
      mean: Number(mean.toFixed(4)),
      stdDev: fallbackStdDev,
      sampleSize: valid.length,
      usedFallback: true,
    };
  }

  return {
    mean: Number(mean.toFixed(4)),
    stdDev: Number(stdDev.toFixed(4)),
    sampleSize: valid.length,
    usedFallback: false,
  };
}

/**
 * Computes Z = (velocity - mu) / sigma rounded to 2 decimal places.
 */
export function computeVelocityZScore(velocity: number, mean: number, stdDev: number): number {
  const safeStdDev = stdDev > 0 ? stdDev : FALLBACK_STD_DEV;
  return Number(((velocity - mean) / safeStdDev).toFixed(2));
}

export class FraudService {
  /**
   * Computes dynamic campaign hourly velocity baseline from historical click telemetry.
   * Applies fallback when the campaign has fewer than MIN_BASELINE_SAMPLES (10) observations.
   */
  async computeCampaignBaseline(campaignId: string, lookbackHours = 168): Promise<CampaignVelocityBaseline> {
    const since = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);
    const clicks = await prisma.click.findMany({
      where: {
        campaignId,
        createdAt: { gte: since },
      },
      select: { createdAt: true },
    });

    if (clicks.length < MIN_BASELINE_SAMPLES) {
      return {
        mean: FALLBACK_MEAN_VELOCITY,
        stdDev: FALLBACK_STD_DEV,
        sampleSize: clicks.length,
        usedFallback: true,
      };
    }

    const hourlyBuckets = new Map<number, number>();
    for (const click of clicks) {
      const hourBucket = Math.floor(new Date(click.createdAt).getTime() / (60 * 60 * 1000));
      hourlyBuckets.set(hourBucket, (hourlyBuckets.get(hourBucket) ?? 0) + 1);
    }

    const samples = Array.from(hourlyBuckets.values());
    return calculateVelocityBaseline(samples);
  }

  async evaluateRisk(input: EvaluateFraudInput) {
    const affiliate = input.affiliateAddress.toLowerCase();
    const clickTime = new Date(input.clickTimestamp).getTime();
    const convTime = new Date(input.conversionTimestamp).getTime();
    const timeDeltaSeconds = Math.max(0, (convTime - clickTime) / 1000);

    const isInstantAnomaly = timeDeltaSeconds < 2.0;

    const velocity = input.velocityPerMinute ?? 1.0;

    let mean: number;
    let stdDev: number;
    if (typeof input.campaignMeanVelocity === 'number' && typeof input.campaignStdDev === 'number') {
      mean = input.campaignMeanVelocity;
      stdDev = input.campaignStdDev > 0 ? input.campaignStdDev : FALLBACK_STD_DEV;
    } else {
      const baseline = await this.computeCampaignBaseline(input.campaignId);
      mean = input.campaignMeanVelocity ?? baseline.mean;
      stdDev = input.campaignStdDev && input.campaignStdDev > 0 ? input.campaignStdDev : baseline.stdDev;
    }

    const zScore = computeVelocityZScore(velocity, mean, stdDev);
    const isVelocityAnomaly = zScore >= 3.0;

    let riskLevel: RiskScoreLevel = 'LOW';
    const reasons: string[] = [];

    if (isVelocityAnomaly && isInstantAnomaly) {
      riskLevel = 'CRITICAL';
      reasons.push('High burst velocity (Z >= 3.0) combined with sub-2s click-to-conversion delta');
    } else if (isVelocityAnomaly) {
      riskLevel = 'HIGH';
      reasons.push(`Velocity burst anomaly: Z-score is ${zScore} (>= 3.0 standard deviations)`);
    } else if (isInstantAnomaly) {
      riskLevel = 'HIGH';
      reasons.push(`Instant click-to-conversion anomaly: ${timeDeltaSeconds}s elapsed (< 2.0s threshold)`);
    } else if (zScore >= 2.0) {
      riskLevel = 'MEDIUM';
      reasons.push(`Elevated velocity: Z-score is ${zScore} (>= 2.0 standard deviations)`);
    }

    const isAnomaly = isVelocityAnomaly || isInstantAnomaly;

    const existing = await prisma.fraudRecord.findFirst({
      where: { affiliateAddress: affiliate },
      orderBy: { createdAt: 'desc' }
    });

    const isPaused = existing?.isPaused || riskLevel === 'CRITICAL';

    return prisma.fraudRecord.create({
      data: {
        campaignId: input.campaignId,
        affiliateAddress: affiliate,
        riskLevel,
        velocityZScore: zScore,
        isAnomaly,
        isPaused,
        reason: reasons.length > 0 ? reasons.join('; ') : 'Normal telemetry bounds',
      }
    });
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
