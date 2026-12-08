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

export interface SubIdConversionObservation {
  campaignId: string;
  affiliateAddress: string;
  ipHash: string;
  subId: string;
  timestampMs?: number;
}

export interface SubIdBurstDetectionResult {
  flagged: boolean;
  flagCode: 'REPETITIVE_SUB_ID_BURST' | null;
  riskFactorCode: 'REPETITIVE_SUB_ID' | null;
  dominantSubId: string | null;
  dominantShare: number;
  distinctIpCount: number;
  totalConversions: number;
  auditRecordId: string | null;
}

interface SubIdWindowEntry {
  subId: string;
  ipHash: string;
  timestampMs: number;
}

export class FraudService {
  private readonly subIdWindow = new Map<string, SubIdWindowEntry[]>();
  private readonly subIdWindowMs = 60 * 60 * 1000;

  async evaluateRepetitiveSubId(
    observation: SubIdConversionObservation
  ): Promise<SubIdBurstDetectionResult> {
    const affiliate = observation.affiliateAddress.toLowerCase();
    const now = observation.timestampMs ?? Date.now();
    const cutoff = now - this.subIdWindowMs;

    const existing = (this.subIdWindow.get(affiliate) ?? []).filter(
      (entry) => entry.timestampMs >= cutoff
    );
    existing.push({
      subId: observation.subId,
      ipHash: observation.ipHash,
      timestampMs: now,
    });
    this.subIdWindow.set(affiliate, existing);

    const totalConversions = existing.length;
    const distinctIps = new Set(existing.map((e) => e.ipHash));
    const subIdCounts = new Map<string, number>();

    for (const entry of existing) {
      subIdCounts.set(entry.subId, (subIdCounts.get(entry.subId) ?? 0) + 1);
    }

    let dominantSubId: string | null = null;
    let maxCount = 0;
    for (const [subId, count] of subIdCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        dominantSubId = subId;
      }
    }

    const dominantShare = totalConversions > 0 ? maxCount / totalConversions : 0;
    const isBurst = distinctIps.size > 20 && dominantShare > 0.9;

    let auditRecordId: string | null = null;
    if (isBurst && dominantSubId) {
      const record = await prisma.fraudRecord.create({
        data: {
          campaignId: observation.campaignId,
          affiliateAddress: affiliate,
          riskLevel: 'HIGH',
          velocityZScore: Number((dominantShare * 4).toFixed(2)),
          isAnomaly: true,
          isPaused: false,
          reason: `REPETITIVE_SUB_ID_BURST [REPETITIVE_SUB_ID]: subId="${dominantSubId}" accounted for ${(dominantShare * 100).toFixed(1)}% of ${totalConversions} conversions across ${distinctIps.size} distinct IPs within 1h`,
        },
      });
      auditRecordId = record.id;
    }

    return {
      flagged: isBurst,
      flagCode: isBurst ? 'REPETITIVE_SUB_ID_BURST' : null,
      riskFactorCode: isBurst ? 'REPETITIVE_SUB_ID' : null,
      dominantSubId,
      dominantShare: Number(dominantShare.toFixed(4)),
      distinctIpCount: distinctIps.size,
      totalConversions,
      auditRecordId,
    };
  }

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

    // Check if affiliate was previously paused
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

