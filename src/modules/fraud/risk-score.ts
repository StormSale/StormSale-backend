export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface RiskInput {
  clickTimestamp: string;
  conversionTimestamp: string;
  velocityPerMinute?: number;
  campaignMeanVelocity?: number;
  campaignStdDev?: number;
}

/** Heuristic risk score (pure). Velocity z-score plus click-to-conversion delta. */
export function scoreRisk(input: RiskInput) {
  const deltaSeconds = Math.max(
    0,
    (new Date(input.conversionTimestamp).getTime() - new Date(input.clickTimestamp).getTime()) / 1000,
  );
  const isInstantAnomaly = deltaSeconds < 2.0;

  const velocity = input.velocityPerMinute ?? 1.0;
  const mean = input.campaignMeanVelocity ?? 2.0;
  const stdDev = input.campaignStdDev && input.campaignStdDev > 0 ? input.campaignStdDev : 1.0;
  const zScore = Number(((velocity - mean) / stdDev).toFixed(2));
  const isVelocityAnomaly = zScore >= 3.0;

  let riskLevel: RiskLevel = 'LOW';
  const reasons: string[] = [];
  if (isVelocityAnomaly && isInstantAnomaly) {
    riskLevel = 'CRITICAL';
    reasons.push('High burst velocity (Z >= 3.0) combined with sub-2s click-to-conversion delta');
  } else if (isVelocityAnomaly) {
    riskLevel = 'HIGH';
    reasons.push(`Velocity burst anomaly: Z-score is ${zScore} (>= 3.0 standard deviations)`);
  } else if (isInstantAnomaly) {
    riskLevel = 'HIGH';
    reasons.push(`Instant click-to-conversion anomaly: ${deltaSeconds}s elapsed (< 2.0s threshold)`);
  } else if (zScore >= 2.0) {
    riskLevel = 'MEDIUM';
    reasons.push(`Elevated velocity: Z-score is ${zScore} (>= 2.0 standard deviations)`);
  }

  return {
    riskLevel,
    zScore,
    isAnomaly: isVelocityAnomaly || isInstantAnomaly,
    reason: reasons.length ? reasons.join('; ') : 'Normal telemetry bounds',
  };
}
