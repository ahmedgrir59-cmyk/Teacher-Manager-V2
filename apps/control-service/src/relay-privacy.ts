export function deliveredRelayPurgeData(now = new Date()) {
  return {
    destination: "",
    recipientName: null,
    title: null,
    body: "",
    payloadJson: "{}",
    sensitivePurgedAt: now
  };
}
