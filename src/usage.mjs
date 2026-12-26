// src/usage.mjs
export function summarizeUsage(events) {
  const result = {
    calls: 0,
    input: 0,
    output: 0,
    gateway: 0
  };

  for (const event of events) {
    if (event.evidence === "model_response" || event.evidence === "acp_local_gateway") {
      result.calls += event.requests || 0;
      result.input += event.usage?.input || 0;
      result.output += event.usage?.output || 0;
      result.gateway += event.agentRequests || 0;
    }
  }

  return result;
}
