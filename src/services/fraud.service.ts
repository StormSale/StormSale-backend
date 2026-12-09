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

export type RiskScoreLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export const INSTANT_CONVERSION_THRESHOLD_SECONDS = 2.0;
export const INSTANT_CONVERSION_REASON = 'Instant click-to-conversion delta (< 2.0s)';

export interface InstantConversionCheck {
  timeDeltaSeconds: number;
  isInstantAnomaly: boolean;
  reason: string | null;
}

export function detectInstantConversion(
  clickTimestamp: string,
  conversionTimestamp: string,
  thresholdSeconds: number = INSTANT_CONVERSION_THRESHOLD_SECONDS
): InstantConversionCheck {
  const clickTime = new Date(clickTimestamp).getTime();
  const convTime = new Date(conversionTimestamp).getTime();
  if (Number.isNaN(clickTime) || Number.isNaN(convTime)) {
    throw new Error('Invalid clickTimestamp or conversionTimestamp');
  }
  const timeDeltaSeconds = Number(Math.max(0, (convTime - clickTime) / 1000).toFixed(3));
  const isInstantAnomaly = timeDeltaSeconds < thresholdSeconds;
  return {
    timeDeltaSeconds,
    isInstantAnomaly,
    reason: isInstantAnomaly ? INSTANT_CONVERSION_REASON : null,
  };
}

export class FraudService {
  async evaluateRisk(input: EvaluateFraudInput) {
    const affiliate = input.affiliateAddress.toLowerCase();
    const instantCheck = detectInstantConversion(
      input.clickTimestamp,
      input.conversionTimestamp
    );
    const { timeDeltaSeconds, isInstantAnomaly } = instantCheck;

    const velocity = input.velocityPerMinute ?? 1.0;
    const mean = input.campaignMeanVelocity ?? 2.0;
    const stdDev = input.campaignStdDev && input.campaignStdDev > 0 ? input.campaignStdDev : 1.0;

    const zScore = Number(((velocity - mean) / stdDev).toFixed(2));
    const isVelocityAnomaly = zScore >= 3.0;

    let riskLevel: RiskScoreLevel = 'LOW';
    const reasons: string[] = [];

    if (isVelocityAnomaly && isInstantAnomaly) {
      riskLevel = 'CRITICAL';
      reasons.push(`High burst velocity (Z >= 3.0); ${INSTANT_CONVERSION_REASON}`);
    } else if (isVelocityAnomaly) {
      riskLevel = 'HIGH';
      reasons.push(`Velocity burst anomaly: Z-score is ${zScore} (> 3.0 standard deviations)`);
    } else if (isInstantAnomaly) {
      riskLevel = 'HIGH';
      reasons.push(INSTANT_CONVERSION_REASON);
    } else if (zScore >= 2.0) {
      riskLevel = 'MEDIUM';
      reasons.push(`Elevated velocity: Z-score is ${zScore} (> 2.0 standard deviations)`);
    }

    const isAnomaly = isVelocityAnomaly || isInstantAnomaly;

    // Check if affiliate was previously paused
    const existing = await prisma.fraudRecord.findFirst({
      where: { affiliateAddress: affiliate },
      orderBy: { createdAt: 'desc' }
    });

    const isPaused = existing?.isPaused || riskLevel === 'CRITICAL';

    const record = await prisma.fraudRecord.create({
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

    return {
      ...record,
      isInstantAnomaly,
      timeDeltaSeconds,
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

