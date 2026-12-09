import assert from "assert";
import { Writable } from "stream";
import type { Request, Response } from "express";
import { ReferralService } from "../services/referral.service";
import { ReferralController } from "../controllers/referral.controller";

async function runTests() {
  const service = new ReferralService();
  const controller = new ReferralController();

  const master = "GEXPMSTRAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const child1 = "GEXPCHD1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const child2 = "GEXPCHD2AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

  await service.registerReferral({ recruiterAddress: master, childAddress: child1, tier: 1 });
  await service.recordSale(child1, 500, 10);
  await service.registerReferral({ recruiterAddress: child1, childAddress: child2, tier: 2 });
  await service.recordSale(child2, 250, 5);

  // 1. JSON export via controller
  const jsonHeaders: Record<string, string> = {};
  let jsonStatus = 0;
  let jsonPayload: unknown = null;
  const jsonRes = {
    setHeader(k: string, v: string) { jsonHeaders[k.toLowerCase()] = v; },
    status(c: number) { jsonStatus = c; return this; },
    json(p: unknown) { jsonPayload = p; return this; },
  } as unknown as Response;

  await controller.exportReferralMetrics(
    { params: { recruiterAddress: master }, query: { format: "json" } } as unknown as Request,
    jsonRes
  );
  assert.strictEqual(jsonStatus, 200);
  assert.ok(jsonHeaders["content-disposition"]?.includes("attachment; filename="));
  assert.strictEqual((jsonPayload as { count: number }).count, 2);

  // 2. Streaming CSV export via controller
  const csvHeaders: Record<string, string> = {};
  let csvStatus = 0;
  const chunks: string[] = [];
  const csvRes = Object.assign(
    new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString("utf8"));
        cb();
      },
    }),
    {
      setHeader(k: string, v: string) { csvHeaders[k.toLowerCase()] = v; },
      status(c: number) { csvStatus = c; return this; },
    }
  );

  await new Promise<void>((resolve, reject) => {
    csvRes.on("finish", resolve);
    csvRes.on("error", reject);
    controller
      .exportReferralMetrics(
        { params: { recruiterAddress: master }, query: { format: "csv" } } as unknown as Request,
        csvRes as unknown as Response
      )
      .catch(reject);
  });

  const csvText = chunks.join("");
  const lines = csvText.trim().split("\n");
  assert.strictEqual(csvStatus, 200);
  assert.ok(csvHeaders["content-type"]?.includes("text/csv"));
  assert.ok(csvHeaders["content-disposition"]?.includes(".csv"));
  assert.strictEqual(
    lines[0],
    "wallet,recruiter_address,tier,recruited_at,sales_count,sales_volume_xlm,override_earned_xlm,status"
  );
  assert.strictEqual(lines.length, 3, "Expected header + 2 rows");
  assert.ok(lines[1].includes(child1.toLowerCase()));
  assert.ok(lines[2].includes(child2.toLowerCase()));

  // 3. Stream 10,000 rows without materializing full string
  function* tenThousandRows() {
    for (let i = 0; i < 10000; i++) {
      yield {
        wallet: `gwallet${i}`,
        recruiterAddress: master.toLowerCase(),
        tier: 1,
        recruitedAt: "2026-12-09T00:00:00.000Z",
        salesCount: i % 5,
        salesVolumeXlm: i * 1.5,
        overrideEarnedXlm: i * 0.03,
        status: "active",
      };
    }
  }
  let rowLines = 0;
  for (const line of service.streamReferralRowsAsCsv(tenThousandRows())) {
    if (line.endsWith("\n")) rowLines++;
  }
  assert.strictEqual(rowLines, 10001, "Expected header + 10,000 streamed CSV rows");

  console.log("✔ Referral CSV/JSON export & 10,000-row streaming tests passed (10 assertions)");
}

runTests().catch((err) => { console.error(err); process.exit(1); });
