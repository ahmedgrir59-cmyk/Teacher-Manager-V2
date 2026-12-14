export type RelayDelivery = {
  id: string; channel: string; destination: string; recipientName: string | null;
  title: string | null; body: string; payloadJson: string;
};
export type RelayProviderResult = { ok: boolean; remoteMessageId?: string; providerStatus?: string; delivered?: boolean; error?: string; retryAfterSeconds?: number; retryable?: boolean };

function retryAfterSeconds(response: Response): number | undefined {
  const raw=response.headers.get("retry-after")?.trim();if(!raw)return undefined;
  if(/^\d+$/.test(raw))return Math.max(1,Number(raw));
  const at=Date.parse(raw);if(Number.isNaN(at))return undefined;
  return Math.max(1,Math.ceil((at-Date.now())/1000));
}
function isRetryableStatus(status:number){return status===408||status===425||status===429||status>=500;}
function normalizedProviderStatus(value:unknown){const status=String(value??"ACCEPTED").trim().toUpperCase();return status||"ACCEPTED";}

export async function sendWithConfiguredProvider(
  row: RelayDelivery,
  config: { relayProviderUrl?: string; relayProviderToken?: string }
): Promise<RelayProviderResult | null> {
  if (!config.relayProviderUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(config.relayProviderUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": row.id,
        ...(config.relayProviderToken ? { authorization: `Bearer ${config.relayProviderToken}` } : {})
      },
      body: JSON.stringify({
        messageId: row.id, channel: row.channel, destination: row.destination,
        recipientName: row.recipientName, title: row.title, body: row.body,
        payload: JSON.parse(row.payloadJson || "{}")
      }),
      signal: controller.signal
    });
    const payload = await response.json().catch(() => ({})) as any;
    if (!response.ok) return { ok: false, error: String(payload?.error ?? `PROVIDER_HTTP_${response.status}`), retryAfterSeconds: retryAfterSeconds(response) ?? 60, retryable: isRetryableStatus(response.status) };
    const providerStatus=normalizedProviderStatus(payload?.status),delivered=providerStatus==="DELIVERED"||providerStatus==="READ";
    return { ok: true, remoteMessageId: String(payload?.remoteMessageId ?? payload?.id ?? row.id), providerStatus, delivered };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "PROVIDER_UNAVAILABLE", retryAfterSeconds: 60, retryable: true };
  } finally { clearTimeout(timer); }
}
