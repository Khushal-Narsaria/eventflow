// Orchestrates the load benchmark end to end and records measured results only.
//   npm run test:load
// 1. builds the dataset in the disposable test database (prepare.js)
// 2. starts an API process on :4200 against it
// 3. runs each k6 scenario (local `k6` binary, or the grafana/k6 Docker image)
// 4. verifies correctness invariants in MySQL after every scenario
// 5. benchmarks queries with vs without indexes, then writes results + SVG charts
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const RESULTS = path.join(HERE, 'results');
const DOCS = path.join(ROOT, 'docs', 'architecture');
const PORT = 4200;
const LOAD_ENV = {
  NODE_ENV: 'development',
  API_PORT: String(PORT),
  DATABASE_NAME: process.env.LOAD_DATABASE_NAME || 'eventflow_test',
  REDIS_URL: 'redis://127.0.0.1:6379/3',
  RATE_LIMIT_ENABLED: 'false', // rate limiting is verified separately in the security tests
  LOG_LEVEL: 'warn',
  ACCESS_TOKEN_TTL_SECONDS: '7200',
  BCRYPT_COST: '4',
};
Object.assign(process.env, LOAD_ENV);

const { pool, closePool } = await import('../../apps/api/src/config/db.js');
const { getRedis, closeRedis } = await import('../../apps/api/src/config/redis.js');
const { migrate } = await import('../../database/migrate.js');
const { prepare, SIZES } = await import('./prepare.js');
const { runIndexBenchmark } = await import('./index-benchmark.js');

const hasLocalK6 = spawnSync('k6', ['version'], { stdio: 'ignore' }).status === 0;
function k6(script, extraEnv = {}) {
  const name = path.basename(script, '.js');
  const out = path.join(RESULTS, `${name}.json`);
  const envArgs = Object.entries({ TOKENS_FILE: hasLocalK6 ? path.join(HERE, '.tokens.json') : '/scripts/.tokens.json', ...extraEnv })
    .flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const trend = ['--summary-trend-stats', 'avg,min,med,p(95),p(99),max'];
  const cmd = hasLocalK6
    ? ['k6', ['run', '--quiet', ...trend, '--summary-export', out, '-e', `BASE_URL=http://localhost:${PORT}`, ...envArgs, path.join(HERE, script)]]
    : ['docker', ['run', '--rm', '--add-host=host.docker.internal:host-gateway', '-v', `${HERE}:/scripts`, 'grafana/k6:0.54.0', 'run', '--quiet',
      ...trend, '--summary-export', `/scripts/results/${name}.json`, '-e', `BASE_URL=http://host.docker.internal:${PORT}`, ...envArgs, `/scripts/${script}`]];
  console.log(`\n[load] k6 ${script} (${hasLocalK6 ? 'local binary' : 'grafana/k6 docker image'})`);
  const r = spawnSync(cmd[0], cmd[1], { stdio: 'inherit' });
  if (r.status !== 0 && r.status !== 99) throw new Error(`k6 ${script} exited with ${r.status}`); // 99 = thresholds crossed
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

const trend = (summary, key) => {
  const m = summary.metrics[key];
  if (!m) return null;
  const v = m.values || m;
  return { p50_ms: +v.med.toFixed(1), p95_ms: +v['p(95)'].toFixed(1), p99_ms: +v['p(99)'].toFixed(1), max_ms: +v.max.toFixed(1), avg_ms: +v.avg.toFixed(1) };
};
const count = (summary, key) => (summary.metrics[key] ? (summary.metrics[key].values || summary.metrics[key]).count : 0);
const rate = (summary, key) => (summary.metrics[key] ? (summary.metrics[key].values || summary.metrics[key]).value ?? (summary.metrics[key].values || summary.metrics[key]).rate : null);

async function invariants() {
  const [[c]] = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM capacity_counters WHERE confirmed_count + held_count > capacity) AS overbooked_events,
       (SELECT COUNT(*) FROM capacity_counters cc WHERE cc.confirmed_count <> (SELECT COUNT(*) FROM registrations r
          WHERE r.event_id = cc.event_id AND r.status IN ('CONFIRMED','CHECKED_IN'))) AS counter_mismatches,
       (SELECT COUNT(*) FROM (SELECT registration_id FROM checkins GROUP BY registration_id HAVING COUNT(*) > 1) d) AS double_checkins,
       (SELECT COUNT(*) FROM (SELECT event_id, user_id FROM registrations GROUP BY event_id, user_id HAVING COUNT(*) > 1) d) AS duplicate_registrations`,
  );
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Number(v)]));
}

function barChart(file, title, groups, seriesNames, unit = 'ms') {
  const W = 760, rowH = 34, left = 230, top = 48, barH = 12;
  const max = Math.max(...groups.flatMap((g) => g.values)) * 1.15 || 1;
  const H = top + groups.length * rowH + 40;
  const colors = ['#0f766e', '#94a3b8'];
  const x = (v) => left + (v / max) * (W - left - 70);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif" font-size="12">`;
  s += `<rect width="100%" height="100%" fill="#fff"/><text x="16" y="24" font-size="15" font-weight="600" fill="#0f172a">${title}</text>`;
  seriesNames.forEach((n, i) => { s += `<rect x="${left + i * 150}" y="32" width="10" height="10" fill="${colors[i]}"/><text x="${left + 14 + i * 150}" y="41" fill="#334155">${n}</text>`; });
  groups.forEach((g, gi) => {
    const y = top + gi * rowH;
    s += `<text x="${left - 8}" y="${y + barH + 4}" text-anchor="end" fill="#0f172a">${g.label}</text>`;
    g.values.forEach((v, i) => {
      const yy = y + i * (barH + 2);
      s += `<rect x="${left}" y="${yy}" width="${Math.max(1, x(v) - left)}" height="${barH}" fill="${colors[i]}"/>`;
      s += `<text x="${x(v) + 4}" y="${yy + barH - 2}" fill="#334155">${v} ${unit}</text>`;
    });
  });
  fs.writeFileSync(file, `${s}</svg>\n`);
}

async function main() {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.mkdirSync(DOCS, { recursive: true });
  await migrate({ database: LOAD_ENV.DATABASE_NAME, log: () => {} });
  console.log('[load] building dataset…');
  const prep = await prepare();
  console.log('[load] dataset', prep.dataset, `in ${prep.seconds}s`);
  await getRedis().flushdb();

  const api = spawn(process.execPath, ['apps/api/src/server.js'], { cwd: ROOT, env: { ...process.env, ...LOAD_ENV }, stdio: ['ignore', 'inherit', 'inherit'] });
  try {
    for (let i = 0; i < 60; i += 1) {
      try { if ((await fetch(`http://localhost:${PORT}/health`)).ok) break; } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    const results = { scenarios: {} };

    const rush = k6('registration-rush.js');
    const [rushRows] = await pool.query('SELECT status, COUNT(*) AS n FROM registrations WHERE event_id = ? GROUP BY status', [prep.ids.rushEvent]);
    results.scenarios.registration_rush = {
      description: '200 users register for a 100-seat event at the same instant',
      requests: count(rush, 'http_reqs'), error_rate: rate(rush, 'http_req_failed'), latency: trend(rush, 'http_req_duration{name:register}'),
      outcome: { confirmed: count(rush, 'outcome_confirmed'), waitlisted: count(rush, 'outcome_waitlisted'), transport_errors: count(rush, 'transport_errors') },
      database: Object.fromEntries(rushRows.map((r) => [r.status, Number(r.n)])), invariants: await invariants(),
    };

    const scans = k6('duplicate-scans.js');
    const [[dup]] = await pool.query(
      `SELECT COUNT(*) AS checkins, COUNT(DISTINCT c.registration_id) AS tickets FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = ?`,
      [prep.ids.scanEvent]);
    results.scenarios.duplicate_scans = {
      description: '50 devices scan one ticket simultaneously; 100 tickets are each scanned by two devices at once',
      requests: count(scans, 'http_reqs'), error_rate: rate(scans, 'http_req_failed'), latency: trend(scans, 'http_req_duration{name:scan}'),
      outcome: { admitted: count(scans, 'admitted'), duplicates_detected: count(scans, 'duplicates_detected'), transport_errors: count(scans, 'transport_errors') },
      database: { checkins: Number(dup.checkins), distinct_tickets: Number(dup.tickets) }, invariants: await invariants(),
    };

    const mixed = k6('mixed-traffic.js', { RATE: process.env.LOAD_RATE || '100', DURATION: process.env.LOAD_DURATION || '60s' });
    results.scenarios.mixed_traffic = {
      description: `Constant ${process.env.LOAD_RATE || 100} requests/s for ${process.env.LOAD_DURATION || '60s'}: 40% catalog, 20% event detail, 10% my registrations, 10% organizer analytics, 20% registrations`,
      requests: count(mixed, 'http_reqs'), error_rate: rate(mixed, 'http_req_failed'), throughput_rps: +(rate(mixed, 'http_reqs') || 0).toFixed(1),
      dropped_iterations: count(mixed, 'dropped_iterations'),
      latency: Object.fromEntries(['catalog', 'event_detail', 'my_registrations', 'analytics', 'register'].map((n) => [n, trend(mixed, `http_req_duration{name:${n}}`)])),
      invariants: await invariants(),
    };

    const cache = k6('catalog-cache.js');
    results.scenarios.catalog_cache = {
      description: 'Public catalog at 100 requests/s for 30 s each: identical query (Redis HIT) vs distinct query per request (MISS -> MySQL)',
      with_cache: trend(cache, 'http_req_duration{scenario:with_cache}'), without_cache: trend(cache, 'http_req_duration{scenario:without_cache}'),
      cache_hits: count(cache, 'cache_hit'), cache_misses: count(cache, 'cache_miss'), error_rate: rate(cache, 'http_req_failed'),
    };

    console.log('\n[load] index benchmark…');
    results.index_benchmark = await runIndexBenchmark();
    results.environment = {
      measured_at: new Date().toISOString(),
      host: `${os.type()} ${os.release()} ${os.arch()}`, cpus: `${os.cpus().length} x ${os.cpus()[0]?.model}`,
      memory_gb: +(os.totalmem() / 2 ** 30).toFixed(1), node: process.version,
      mysql: (await pool.query('SELECT VERSION() AS v'))[0][0].v, redis: (await getRedis().info('server')).match(/redis_version:(\S+)/)?.[1],
      k6: hasLocalK6 ? 'local binary' : 'grafana/k6:0.54.0 (Docker)', api_processes: 1, db_pool_size: process.env.DATABASE_POOL_SIZE || 20,
      note: 'Single laptop: load generator, API, MySQL and Redis share the same machine (MySQL/Redis in Docker).',
      listen_backlog: spawnSync('sysctl', ['-n', 'kern.ipc.somaxconn'], { encoding: 'utf8' }).stdout?.trim() || null,
    };
    results.dataset = { ...prep.dataset, sizes: SIZES };
    fs.writeFileSync(path.join(RESULTS, 'summary.json'), `${JSON.stringify(results, null, 2)}\n`);

    const m = results.scenarios.mixed_traffic.latency;
    barChart(path.join(DOCS, 'perf-mixed-latency.svg'), 'Mixed traffic latency by endpoint (measured)',
      Object.entries(m).filter(([, v]) => v).map(([k, v]) => ({ label: k, values: [v.p50_ms, v.p95_ms] })), ['p50', 'p95']);
    barChart(path.join(DOCS, 'perf-index-benchmark.svg'), 'Query p95 with vs without index (measured)',
      results.index_benchmark.map((b) => ({ label: b.name, values: [b.with_index.p95_ms, b.without_index.p95_ms] })), ['with index', 'without index']);
    const cc = results.scenarios.catalog_cache;
    barChart(path.join(DOCS, 'perf-catalog-cache.svg'), 'Public catalog latency with vs without Redis cache (measured)',
      [{ label: 'p50', values: [cc.with_cache.p50_ms, cc.without_cache.p50_ms] }, { label: 'p95', values: [cc.with_cache.p95_ms, cc.without_cache.p95_ms] }],
      ['cache hit', 'cache miss']);
    console.log(`\n[load] results written to ${path.relative(ROOT, path.join(RESULTS, 'summary.json'))}`);
    const bad = Object.values(results.scenarios).flatMap((s) => Object.entries(s.invariants || {}).filter(([, v]) => v !== 0));
    if (bad.length) {
      console.error('[load] INVARIANT VIOLATIONS', bad);
      process.exitCode = 1;
    }
  } finally {
    api.kill('SIGTERM');
    await closeRedis();
    await closePool();
  }
}

await main();
