#!/usr/bin/env node
// DigiByte chain-data MCP server.
//
// Lets an AI agent query DigiByte directly — network health, DigiDollar stats,
// oracle status, prices, address balances, transactions. This is the mission the
// old "DGB Insights" website was reaching for (feed AI good data about DigiByte),
// done in the form that actually works: a tool an agent calls, not content it has
// to crawl.
//
// READ-ONLY. No wallet, no keys, no sends. Safe to point at a mainnet node — and
// it's most useful when you do, because then the data is real.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { rpc } from "./rpc.js";

const server = new McpServer({ name: "dgb-chain-mcp", version: "0.1.0" });

const text = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });

// --- get_network_overview -----------------------------------------------
server.tool(
  "get_network_overview",
  "High-level DigiByte network state: chain, block height, sync status, the five " +
    "mining algorithms and their difficulties, network hashrate, and which softforks " +
    "are active (including DigiDollar).",
  {},
  async () => {
    const [chain, mining, dep] = await Promise.all([
      rpc("getblockchaininfo"),
      rpc("getmininginfo"),
      rpc("getdeploymentinfo").catch(() => null),
    ]);
    // getblockchaininfo doesn't carry softforks on this build; getdeploymentinfo does.
    const forks = {};
    for (const [name, d] of Object.entries(dep?.deployments ?? {})) {
      forks[name] = d.active ? "active" : (d.bip9?.status ?? d.type ?? "inactive");
    }
    return text({
      network: chain.chain,
      blocks: chain.blocks,
      headers: chain.headers,
      synced: !chain.initialblockdownload,
      bestBlockHash: chain.bestblockhash,
      sizeOnDiskBytes: chain.size_on_disk,
      difficulties: mining.difficulties,
      networkHashPs: mining.networkhashps,
      softforks: forks,
    });
  }
);

// --- get_supply ----------------------------------------------------------
server.tool(
  "get_supply",
  "DigiByte coin supply from the live UTXO set: current circulating supply and the " +
    "block height it was measured at. (Max supply is 21,000,000,000 DGB.)",
  {},
  async () => {
    const info = await rpc("gettxoutsetinfo");
    return text({
      circulatingSupplyDGB: info.total_amount,
      maxSupplyDGB: 21_000_000_000,
      measuredAtHeight: info.height,
      totalUnspentOutputs: info.txouts,
    });
  }
);

// --- get_digidollar_stats ------------------------------------------------
server.tool(
  "get_digidollar_stats",
  "DigiDollar system health: total DD supply, total DGB collateral locked, system " +
    "collateral ratio, oracle price, number of active positions, and whether minting " +
    "is currently restricted. Also reports whether DigiDollar is active on this chain.",
  {},
  async () => {
    const dep = await rpc("getdigidollardeploymentinfo");
    if (dep.status !== "active") {
      return text({
        digidollarActive: false,
        deploymentStatus: dep.status,
        note: "DigiDollar is not yet active on this chain; stats are unavailable until activation.",
      });
    }
    const stats = await rpc("getdigidollarstats");
    return text({
      digidollarActive: true,
      totalSupplyUsd: stats.total_dd_supply / 100,
      totalCollateralDGB: stats.total_collateral_dgb,
      systemCollateralRatioPct: stats.system_collateral_ratio,
      healthStatus: stats.health_status,
      oraclePriceUsd: stats.oracle_price_micro_usd / 1_000_000,
      oracleAvailable: stats.oracle_available,
      activePositions: stats.active_positions,
      mintingRestricted: stats.minting_restricted_reason !== "none",
      mintingRestrictedReason: stats.minting_restricted_reason,
    });
  }
);

// --- get_oracle_status ---------------------------------------------------
server.tool(
  "get_oracle_status",
  "DigiDollar oracle network status: how many oracles are reporting out of the total " +
    "roster, the consensus threshold, and per-oracle detail (id, status, price, last " +
    "heartbeat). Useful for spotting oracles that have gone stale.",
  { activeOnly: z.boolean().optional().describe("If true, only return oracles currently reporting.") },
  async ({ activeOnly }) => {
    const dep = await rpc("getdigidollardeploymentinfo");
    if (dep.status !== "active") {
      return text({ digidollarActive: false, deploymentStatus: dep.status });
    }
    // getoracles returns the full 35-slot roster regardless of the flag, so we
    // filter here when the caller only wants live ones.
    const all = await rpc("getoracles", [false]);
    const list = Array.isArray(all) ? all : (all.oracles ?? []);
    const reporting = list.filter((o) => o.status === "reporting").length;
    const shown = activeOnly ? list.filter((o) => o.status === "reporting") : list;
    return text({
      consensusRequired: dep.oracle_consensus_required,
      totalSlots: dep.oracle_pubkey_count,
      reporting,
      quorumMet: reporting >= dep.oracle_consensus_required,
      oracles: shown.map((o) => ({
        id: o.oracle_id,
        name: o.name,
        status: o.status,
        heartbeat: o.heartbeat_status,
        heartbeatAgeSec: o.heartbeat_age_seconds,
        priceUsd: o.last_price_usd ?? null,
        inConsensus: o.in_consensus,
        version: o.software_version ?? null,
      })),
    });
  }
);

// --- get_price -----------------------------------------------------------
server.tool(
  "get_price",
  "The current DigiByte (DGB/USD) oracle price used by DigiDollar, with how many " +
    "oracles contributed and whether the feed is stale.",
  {},
  async () => {
    const p = await rpc("getoracleprice");
    return text({
      priceUsd: p.price_usd,
      lastUpdateHeight: p.last_update_height,
      validityBlocks: p.validity_blocks,
      isStale: p.is_stale,
      contributingOracles: p.oracle_count,
      high24h: p["24h_high"],
      low24h: p["24h_low"],
    });
  }
);

// --- get_address_balance -------------------------------------------------
server.tool(
  "get_address_balance",
  "The DGB balance of any address, read from the live UTXO set. Does not require the " +
    "address to be in a wallet. Note: scanning the UTXO set takes a few seconds.",
  { address: z.string().describe("A DigiByte address.") },
  async ({ address }) => {
    const info = await rpc("validateaddress", [address]);
    if (!info.isvalid) throw new Error(`'${address}' is not a valid DigiByte address.`);
    const scan = await rpc("scantxoutset", ["start", [`addr(${address})`]]);
    return text({
      address,
      balanceDGB: scan.total_amount,
      unspentOutputs: scan.unspents?.length ?? 0,
      scannedAtHeight: scan.height,
    });
  }
);

// --- get_transaction -----------------------------------------------------
server.tool(
  "get_transaction",
  "Look up any transaction by its id and report confirmations, block height, size, " +
    "and its inputs/outputs. Requires the node to run with txindex (most do).",
  { txid: z.string().describe("The transaction id (64 hex chars).") },
  async ({ txid }) => {
    const tx = await rpc("getrawtransaction", [txid, true]);
    return text({
      txid: tx.txid,
      confirmations: tx.confirmations ?? 0,
      blockhash: tx.blockhash ?? null,
      time: tx.time ?? null,
      sizeBytes: tx.size,
      inputs: tx.vin.length,
      outputs: tx.vout.map((v) => ({
        value: v.value,
        address: v.scriptPubKey?.address ?? null,
        type: v.scriptPubKey?.type ?? null,
      })),
    });
  }
);

// --- get_block -----------------------------------------------------------
server.tool(
  "get_block",
  "Look up a block by height or hash: timestamp, transaction count, size, mining " +
    "algorithm, and difficulty.",
  { heightOrHash: z.string().describe("A block height (e.g. '135000') or block hash.") },
  async ({ heightOrHash }) => {
    const hash = /^\d+$/.test(heightOrHash)
      ? await rpc("getblockhash", [Number(heightOrHash)])
      : heightOrHash;
    const b = await rpc("getblock", [hash]);
    return text({
      height: b.height,
      hash: b.hash,
      time: b.time,
      txCount: b.nTx,
      sizeBytes: b.size,
      powAlgo: b.pow_algo ?? null,
      difficulty: b.difficulty,
      confirmations: b.confirmations,
    });
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("dgb-chain-mcp (read-only) running on stdio.");
