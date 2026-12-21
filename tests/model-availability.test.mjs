import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
import {
  AVAILABILITY_SCHEMA,
  createModelAvailability,
  parseAntigravityUsage,
  parseCodexRateLimits,
  probeAntigravityUsage,
  probeCodexUsage,
} from "../server/model-availability.mjs";
import {
  availabilityBadge,
  availabilityTooltip,
  formatResetCountdown,
} from "../src/utils/modelOptions.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

test("parseAntigravityUsage normalizes shared pools, picks tightest window, and strips PII/raw fields", () => {
  const sample = JSON.stringify({
    session_id: "550e8400-e29b-41d4-a716-446655440000",
    conversation_id: "acct_secret123456",
    status: "SUCCESS",
    response: "user@example.com secret raw response",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models user@example.com acct_99999999",
            description: "Models within this group: Gemini 3.1 Pro, Gemini 3 Flash",
            buckets: [
              {window: "weekly", remaining_fraction: 0.42, reset_time: "2026-12-19T22:20:49Z"},
              {window: "5h", remaining_fraction: 0.12, reset_time: "2026-12-17T07:44:41Z"},
            ],
          },
          {
            name: "Claude and GPT models",
            description: "Models within this group: Claude Opus 4.6, GPT-OSS 120B",
            buckets: [
              {window: "weekly", remaining_fraction: 0, reset_time: "2026-12-20T00:00:00Z"},
              {window: "5h", remaining_fraction: 1, reset_time: null},
            ],
          },
        ],
      },
    },
  });

  const parsed = parseAntigravityUsage(sample);
  assert.ok(parsed);
  assert.equal(parsed.pools.length, 2);

  const gemini = parsed.pools[0];
  assert.equal(gemini.id, "gemini-models");
  assert.equal(gemini.label, "Gemini Models");
  assert.equal(gemini.state, "low");
  assert.equal(gemini.exhausted, false);
  assert.equal(gemini.remainingPct, 12);
  assert.equal(gemini.usedPct, 88);
  assert.equal(gemini.limitingWindow, "5h");
  assert.equal(gemini.resetAt, "2026-12-17T07:44:41Z");

  const claude = parsed.pools[1];
  assert.equal(claude.state, "exhausted");
  assert.equal(claude.exhausted, true);
  assert.equal(claude.remainingPct, 0);
  assert.equal(claude.limitingWindow, "weekly");

  const serialized = JSON.stringify(parsed.pools);
  assert.doesNotMatch(serialized, /user@example\.com|acct_|550e8400|secret raw response/);
});

test("parseAntigravityUsage detects signedOut and rejects malformed JSON safely", () => {
  assert.deepEqual(
    parseAntigravityUsage(JSON.stringify({status: "ERROR", error: "User is signed out; run login"})),
    {signedOut: true}
  );
  assert.equal(parseAntigravityUsage("{not json"), null);
  assert.equal(parseAntigravityUsage(""), null);
  assert.equal(parseAntigravityUsage(JSON.stringify({status: "SUCCESS", command: {}})), null);
});

test("parseCodexRateLimits maps plan + model-specific overrides, overflow credits, and strips sensitive fields", () => {
  const result = {
    ordinaryUsageAllowed: true,
    accountId: "acct_live_sensitive_987654",
    rateLimitUpsell: {url: "https://private.example/upgrade"},
    rateLimits: {
      limitId: "codex",
      limitName: null,
      primary: {usedPercent: 33, windowDurationMins: 300, resetsAt: 1797494400},
      secondary: {usedPercent: 88, windowDurationMins: 10080, resetsAt: 1798047972},
      credits: {hasCredits: false, unlimited: false, balance: "$42.50"},
      planType: "pro",
    },
    rateLimitsByLimitId: {
      codex: {
        limitId: "codex",
        limitName: null,
        primary: {usedPercent: 33, windowDurationMins: 300, resetsAt: 1797494400},
        secondary: {usedPercent: 88, windowDurationMins: 10080, resetsAt: 1798047972},
        credits: {hasCredits: false, unlimited: false, balance: "$42.50"},
        planType: "pro",
      },
      codex_spark: {
        limitId: "codex_spark",
        limitName: "GPT-5.3-Codex-Spark",
        normalModelSlug: "gpt-5.3-codex-spark",
        primary: {usedPercent: 100, windowDurationMins: 300, resetsAt: 1797494400},
        secondary: null,
        credits: {hasCredits: true, unlimited: false, balance: "$42.50"},
        rateLimitReachedType: "primary",
      },
    },
  };

  const parsed = parseCodexRateLimits(result);
  assert.ok(parsed);
  assert.equal(parsed.pools.length, 2);

  const plan = parsed.pools.find(p => p.id === "codex");
  assert.equal(plan.scope, "plan");
  assert.equal(plan.state, "low");
  assert.equal(plan.remainingPct, 12);
  assert.equal(plan.limitingWindow, "weekly");
  assert.equal(plan.windows.length, 2);

  // Overflow credits keep ordinaryUsageAllowed=true usable (not hard exhausted).
  const spark = parsed.pools.find(p => p.id === "codex-spark");
  assert.equal(spark.scope, "model");
  assert.equal(spark.exhausted, false);
  assert.equal(spark.state, "low");
  assert.equal(spark.remainingPct, 0);

  const serialized = JSON.stringify(parsed.pools);
  assert.doesNotMatch(serialized, /acct_live|\$42\.50|balance|planType|rateLimitUpsell/);
});

test("parseCodexRateLimits marks hard exhausted when ordinaryUsageAllowed is false or spendControlReached", () => {
  const parsed = parseCodexRateLimits({
    ordinaryUsageAllowed: false,
    rateLimits: {
      limitId: "codex",
      primary: {usedPercent: 100, windowDurationMins: 300, resetsAt: 1797494400},
      credits: {hasCredits: false, unlimited: false},
      spendControlReached: true,
    },
  });
  assert.ok(parsed);
  assert.equal(parsed.pools[0].exhausted, true);
  assert.equal(parsed.pools[0].state, "exhausted");
  assert.equal(parsed.pools[0].remainingPct, 0);
});

test("createModelAvailability caches within TTL, refreshes on force/resetAt, dedupes in-flight, and falls back to bounded stale", async () => {
  let clock = Date.parse("2026-12-17T05:00:00Z");
  let probeCalls = 0;
  let nextResult = () =>
    parseAntigravityUsage(JSON.stringify({
      status: "SUCCESS",
      command: {
        data: {
          groups: [
            {
              name: "Gemini Models",
              description: "Models within this group: Gemini 3.1 Pro",
              buckets: [{window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-17T05:00:30Z"}],
            },
          ],
        },
      },
    }));

  const av = createModelAvailability({
    ttlMs: 60_000,
    staleMaxMs: 300_000,
    now: () => clock,
    probeAntigravity: async () => {
      probeCalls += 1;
      await new Promise(r => setTimeout(r, 15));
      return nextResult();
    },
  });

  const models = [
    {id: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)"},
    {id: "mystery-model", name: "Mystery Model"},
  ];

  // 1. Concurrent requests deduplicate into a single CLI probe.
  const parallel = await Promise.all([
    av.lookup("Antigravity", {file: "/bin/agy", models}),
    av.lookup("Antigravity", {file: "/bin/agy", models}),
    av.lookup("Antigravity", {file: "/bin/agy", models}),
  ]);
  assert.equal(probeCalls, 1);
  for (const res of parallel) {
    assert.equal(res.schema, AVAILABILITY_SCHEMA);
    assert.equal(res.state, "ready");
    assert.equal(res.stale, false);
    assert.equal(res.byModel["gemini-3.1-pro-high"].remainingPct, 75);
    assert.equal(res.byModel["mystery-model"].state, "unknown");
    assert.equal(res.byModel["mystery-model"].remainingPct, null);
  }

  // 2. Within TTL and before resetAt -> cache hit (no new probe).
  clock += 10_000;
  const cached = await av.lookup("Antigravity", {file: "/bin/agy", models});
  assert.equal(probeCalls, 1);
  assert.equal(cached.stale, false);

  // 3. Past resetAt (even within 60s TTL!) -> refreshes automatically.
  clock += 25_000;
  const afterReset = await av.lookup("Antigravity", {file: "/bin/agy", models});
  assert.equal(probeCalls, 2);
  assert.equal(afterReset.stale, false);

  // 4. force: true bypasses TTL; transient failure returns bounded stale: true.
  nextResult = () => {throw new Error("boom");};
  const staleRes = await av.lookup("Antigravity", {file: "/bin/agy", models, force: true});
  assert.equal(probeCalls, 3);
  assert.equal(staleRes.state, "ready");
  assert.equal(staleRes.stale, true);
  assert.equal(staleRes.byModel["gemini-3.1-pro-high"].stale, true);

  // 5. Beyond staleMaxMs -> degrades cleanly to unavailable.
  clock += 400_000;
  const expiredRes = await av.lookup("Antigravity", {file: "/bin/agy", models});
  assert.equal(probeCalls, 4);
  assert.equal(expiredRes.state, "unavailable");
  assert.equal(expiredRes.stale, false);

  // 6. signedOut clears cache and reports signedOut.
  nextResult = () => ({signedOut: true});
  const signedOut = await av.lookup("Antigravity", {file: "/bin/agy", models});
  assert.equal(signedOut.state, "signedOut");
  assert.deepEqual(signedOut.pools, []);
});

test("createModelAvailability maps Codex plan + model-specific overrides and never probes unsupported providers", async () => {
  let codexCalls = 0;
  const av = createModelAvailability({
    probeCodex: async () => {
      codexCalls += 1;
      return parseCodexRateLimits({
        ordinaryUsageAllowed: true,
        rateLimitsByLimitId: {
          codex: {
            limitId: "codex",
            primary: {usedPercent: 20, windowDurationMins: 10080, resetsAt: 1798047972},
          },
          codex_spark: {
            limitId: "codex_spark",
            limitName: "GPT-5.3-Codex-Spark",
            normalModelSlug: "gpt-5.3-codex-spark",
            primary: {usedPercent: 95, windowDurationMins: 300, resetsAt: 1797494400},
          },
        },
      });
    },
  });

  const res = await av.lookup("Codex", {
    file: "/bin/codex",
    models: [
      {id: "gpt-5.4", name: "GPT-5.4"},
      {id: "gpt-5.3-codex-spark", name: "GPT-5.3-Codex-Spark"},
    ],
  });
  assert.equal(codexCalls, 1);
  assert.equal(res.byModel["gpt-5.4"].poolId, "codex");
  assert.equal(res.byModel["gpt-5.4"].remainingPct, 80);
  assert.equal(res.byModel["gpt-5.3-codex-spark"].poolId, "codex-spark");
  assert.equal(res.byModel["gpt-5.3-codex-spark"].remainingPct, 5);
  assert.equal(res.byModel["gpt-5.3-codex-spark"].state, "low");

  for (const [provider, expectedReason] of [
    ["Claude Code", "no_official_quota_cli"],
    ["Grok Build", "no_official_quota_cli"],
    ["Gemini", "no_official_quota_api"],
    ["Grok", "no_official_quota_cli"],
    ["Cursor Agent", "no_official_quota_cli"],
  ]) {
    const u = await av.lookup(provider, {file: "/bin/fake", models: [{id: "m1", name: "M1"}]});
    assert.equal(u.supported, false);
    assert.equal(u.state, "unsupported");
    assert.equal(u.reason, expectedReason);
    assert.deepEqual(u.pools, []);
    assert.deepEqual(u.byModel, {});
  }
  assert.equal(codexCalls, 1);
});

test("probeAntigravityUsage and probeCodexUsage enforce hard timeouts and parse stdio JSON-RPC cleanly", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bd-avail-test-"));
  try {
    const hangScript = path.join(tmp, "hang.sh");
    fs.writeFileSync(hangScript, "#!/bin/sh\nsleep 10\n", {mode: 0o755});
    const t0 = Date.now();
    const timedOut = await probeAntigravityUsage(hangScript, {timeoutMs: 250});
    assert.equal(timedOut, null);
    assert.ok(Date.now() - t0 < 2000, "hung agy probe must abort near timeoutMs");

    const codexStub = path.join(tmp, "fake-codex.sh");
    fs.writeFileSync(
      codexStub,
      `#!/bin/sh
exec "${process.execPath}" -e '
const rl = require("node:readline").createInterface({input: process.stdin});
rl.on("line", line => {
  const msg = JSON.parse(line);
  if (msg.id === 1) {
    process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:1,result:{userAgent:"fake"}}) + "\\n");
  } else if (msg.id === 2 && msg.method === "account/rateLimits/read") {
    process.stdout.write(JSON.stringify({
      jsonrpc:"2.0",id:2,
      result:{ordinaryUsageAllowed:true,rateLimits:{limitId:"codex",primary:{usedPercent:25,windowDurationMins:10080,resetsAt:1798047972}}}
    }) + "\\n");
  }
});
'`,
      {mode: 0o755}
    );
    const rpcRes = await probeCodexUsage(codexStub, {timeoutMs: 3000});
    assert.ok(rpcRes);
    assert.equal(rpcRes.pools[0].remainingPct, 75);
    assert.equal(rpcRes.pools[0].limitingWindow, "weekly");
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test("UI formatting helpers render compact accessible labels and reset countdowns", () => {
  const now = Date.parse("2026-12-17T05:00:00Z");
  assert.equal(formatResetCountdown("2026-12-17T07:15:00Z", now), "2h 15m");
  assert.equal(formatResetCountdown("2026-12-19T08:00:00Z", now), "2d 3h");
  assert.equal(formatResetCountdown("2026-12-17T05:00:20Z", now), "1m");
  assert.equal(formatResetCountdown("2026-12-17T04:59:00Z", now), "soon");
  assert.equal(formatResetCountdown(null, now), "");

  const ok = {
    scope: "shared_pool", poolId: "gemini-models", poolLabel: "Gemini Models",
    state: "available", exhausted: false, remainingPct: 42, usedPct: 58,
    limitingWindow: "weekly", resetAt: "2026-12-19T08:00:00Z", stale: false,
    windows: [
      {window: "weekly", remainingPct: 42, usedPct: 58, exhausted: false, resetAt: "2026-12-19T08:00:00Z"},
      {window: "5h", remainingPct: 94, usedPct: 6, exhausted: false, resetAt: "2026-12-17T07:15:00Z"},
    ],
  };
  assert.equal(availabilityBadge(ok), "42% left");
  const tip = availabilityTooltip(ok, now);
  assert.match(tip, /Shared pool \(Gemini Models\)/);
  assert.match(tip, /42% remaining \(58% used\)/);
  assert.match(tip, /weekly/);
  assert.match(tip, /resets in 2d 3h/);

  const low = {...ok, state: "low", remainingPct: 12, usedPct: 88};
  assert.equal(availabilityBadge(low), "Low · 12%");

  const exhausted = {...ok, state: "exhausted", exhausted: true, remainingPct: 0, usedPct: 100};
  assert.equal(availabilityBadge(exhausted), "Limit reached");

  const stale = {...ok, stale: true};
  assert.match(availabilityTooltip(stale, now), /saved snapshot/);
  assert.equal(availabilityBadge({...ok, state: "unknown", remainingPct: null}), "Unknown");
  assert.equal(availabilityBadge(undefined), "");
  assert.equal(availabilityTooltip(null, now), "");
});

test("Closing Companion drains unresponsive account probes and their worker groups", {skip:process.platform==="win32"}, async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"bd-probe-quit-"));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  for(const provider of ["Codex","Antigravity"]){
    const file=path.join(root,provider);
    fs.writeFileSync(file,"#!"+process.execPath+"\n"+[
      'process.on("SIGTERM",()=>{});',
      'const worker=require("node:child_process").spawn("/bin/sleep",["25"],{stdio:"ignore"});',
      'require("node:fs").writeFileSync(__filename+".pid",JSON.stringify([process.pid,worker.pid]));',
      'setInterval(()=>{},1000);'
    ].join("\n"),{mode:0o700});
    const service=createModelAvailability({timeoutMs:12000});
    const inflight=service.lookup(provider,{file});
    try{
      for(let i=0;i<100&&!fs.existsSync(file+".pid");i++)await new Promise(r=>setTimeout(r,30));
      const pids=JSON.parse(fs.readFileSync(file+".pid","utf8"));
      const start=Date.now();
      await service.close();
      assert.equal((await inflight).state,"unavailable");
      assert(Date.now()-start<1900);
      const alive=pid=>{try{process.kill(pid,0);return true}catch{return false}};
      for(let i=0;i<20&&pids.some(alive);i++)await new Promise(r=>setTimeout(r,25));
      assert.deepEqual(pids.filter(alive),[]);
    }finally{await service.close()}
  }
});

