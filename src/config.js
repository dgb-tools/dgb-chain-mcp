// Configuration for the DigiByte chain-data MCP server.
//
// This server is READ-ONLY: it only reads public blockchain data, never touches
// a wallet, never sends anything. That's why — unlike the payment server — it is
// safe to point at a mainnet node. Chain data is most useful when it's real.

function req(name, fallback) {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

export const config = {
  rpcUrl: req("DGB_RPC_URL", "http://127.0.0.1:14026"),
  rpcUser: req("DGB_RPC_USER"),
  rpcPassword: req("DGB_RPC_PASSWORD"),
  rpcTimeoutMs: Number(req("DGB_RPC_TIMEOUT_MS", "20000")),
};
