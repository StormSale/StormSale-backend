# StormSale Webhook Signature Verification

Every outgoing StormSale webhook includes a timestamped HMAC-SHA256 signature header:

```
StormSale-Signature: t={unix_timestamp_seconds},v1={hmac_sha256_hex}
```

The signed payload string is `{timestamp}.{raw_json_body}`. Always verify using a constant-time comparison function and reject timestamps older than 5 minutes (300 seconds) to prevent replay attacks.

## TypeScript (Node.js)

```ts
import crypto from 'crypto';

export function verifyStormSaleWebhook(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  toleranceSeconds = 300
): boolean {
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => kv.trim().split('='))
  );
  const timestamp = Number(parts.t);
  const signature = parts.v1;
  if (!Number.isInteger(timestamp) || !signature) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > toleranceSeconds) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
}
```

## Python

```python
import hashlib
import hmac
import time

def verify_stormsale_webhook(raw_body: str, signature_header: str, secret: str, tolerance: int = 300) -> bool:
    parts = dict(item.strip().split("=", 1) for item in signature_header.split(",") if "=" in item)
    timestamp = int(parts.get("t", "0"))
    signature = parts.get("v1", "")
    if not timestamp or not signature or abs(int(time.time()) - timestamp) > tolerance:
        return False
    expected = hmac.new(
        secret.encode("utf-8"),
        f"{timestamp}.{raw_body}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected, signature)
```

## Go

```go
package webhook

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
)

func VerifyStormSaleWebhook(rawBody, signatureHeader, secret string, toleranceSec float64) bool {
	var ts int64
	var sig string
	for _, part := range strings.Split(signatureHeader, ",") {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) != 2 {
			continue
		}
		if kv[0] == "t" {
			ts, _ = strconv.ParseInt(kv[1], 10, 64)
		} else if kv[0] == "v1" {
			sig = kv[1]
		}
	}
	if ts == 0 || sig == "" || math.Abs(float64(time.Now().Unix()-ts)) > toleranceSec {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(fmt.Sprintf("%d.%s", ts, rawBody)))
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(sig))
}
```
