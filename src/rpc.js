// Read-only DigiByte Core JSON-RPC client. Node-level calls only — no wallet.

import { config } from "./config.js";

let idCounter = 0;

export async function rpc(method, params = []) {
  const auth = Buffer.from(`${config.rpcUser}:${config.rpcPassword}`).toString("base64");
  let res;
  try {
    res = await fetch(config.rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
      body: JSON.stringify({ jsonrpc: "1.0", id: `chain-${++idCounter}`, method, params }),
      signal: AbortSignal.timeout(config.rpcTimeoutMs),
    });
  } catch (e) {
    throw new Error(`Cannot reach the DigiByte node at ${config.rpcUrl}: ${e.message}`);
  }

  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Node returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (parsed.error) throw new Error(`RPC ${method}: ${parsed.error.message} (code ${parsed.error.code})`);
  return parsed.result;
}
