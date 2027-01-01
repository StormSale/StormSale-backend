-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "brand" TEXT,
ADD COLUMN     "productUrl" TEXT,
ADD COLUMN     "txHash" TEXT,
ALTER COLUMN "tags" SET DEFAULT '';

-- AlterTable
ALTER TABLE "WebhookEndpoint" ADD COLUMN     "description" TEXT,
ADD COLUMN     "ownerAddress" TEXT,
ALTER COLUMN "organizationId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "deliveryId" TEXT,
    "event" TEXT NOT NULL,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "httpStatus" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "attempts" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthChallenge" (
    "nonce" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthChallenge_pkey" PRIMARY KEY ("nonce")
);

-- CreateIndex
CREATE INDEX "WebhookDelivery_webhookId_idx" ON "WebhookDelivery"("webhookId");

-- CreateIndex
CREATE INDEX "AuthChallenge_address_idx" ON "AuthChallenge"("address");

-- CreateIndex
CREATE INDEX "WebhookEndpoint_ownerAddress_idx" ON "WebhookEndpoint"("ownerAddress");

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_webhookId_fkey" FOREIGN KEY ("webhookId") REFERENCES "WebhookEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Restore canonical (uppercase) Stellar StrKeys. Earlier versions lowercased
-- addresses before storing them; G.../C... StrKeys are uppercase base32, so
-- upper() is lossless and makes stored values usable with the Stellar SDK again.
UPDATE "User" SET "walletAddress" = upper("walletAddress");
UPDATE "Organization" SET "ownerAddress" = upper("ownerAddress");
UPDATE "TeamMember" SET "walletAddress" = upper("walletAddress"), "addedBy" = upper("addedBy");
UPDATE "Click" SET "affiliateWallet" = upper("affiliateWallet");
UPDATE "ReferralRelation" SET "recruiterAddress" = upper("recruiterAddress"), "childAddress" = upper("childAddress");
UPDATE "FraudRecord" SET "affiliateAddress" = upper("affiliateAddress");
UPDATE "ShortLink" SET "affiliateWallet" = upper("affiliateWallet");

-- Click.ipHash previously stored raw client IPs (PII). Replace any value that
-- is not already a 64-char hex digest with its SHA-256 digest.
UPDATE "Click" SET "ipHash" = encode(sha256(convert_to("ipHash", 'UTF8')), 'hex')
WHERE "ipHash" !~ '^[0-9a-f]{64}$';
