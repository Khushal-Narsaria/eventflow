import { createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { getRedis } from '../config/redis.js';

// Short-lived public catalog cache. Invalidation bumps a version key, so every cached page
// becomes unreachable at once after a publish or edit. Never used to authorize admission.
const VERSION_KEY = 'catalog:version';

async function version() {
  return (await getRedis().get(VERSION_KEY)) || '0';
}

export async function getCatalogPage(params, loader) {
  const redis = getRedis();
  let key;
  try {
    const digest = createHash('sha1').update(JSON.stringify(params)).digest('hex');
    key = `catalog:${await version()}:${digest}`;
    const hit = await redis.get(key);
    if (hit) return { ...JSON.parse(hit), cache: 'HIT' };
  } catch {
    return { ...(await loader()), cache: 'BYPASS' }; // Redis down: serve from MySQL
  }
  const fresh = await loader();
  try {
    await redis.set(key, JSON.stringify(fresh), 'EX', env.CATALOG_CACHE_TTL_SECONDS);
  } catch {
    /* ignore cache write failures */
  }
  return { ...fresh, cache: 'MISS' };
}

export async function invalidateCatalog() {
  try {
    await getRedis().incr(VERSION_KEY);
  } catch {
    /* TTL bounds staleness if Redis is briefly unavailable */
  }
}
