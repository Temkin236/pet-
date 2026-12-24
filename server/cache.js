/** Read-through Redis cache with a TTL. Hits and misses are counted and sent as headers. */
export function createCache(redis) {
  return {
    /** group is what hits and misses are counted under, when many keys share one meaning. */
    async read(name, ttl, load, group = name) {
      const key = `cache:${name}`;
      const raw = await redis.get(key);
      let value;
      let left = ttl;
      if (raw) {
        value = JSON.parse(raw);
        left = Math.max(0, await redis.ttl(key));
      } else {
        value = await load();
        await redis.set(key, JSON.stringify(value), 'EX', ttl);
      }
      await redis.hincrby('cache:stats', `${group}:${raw ? 'hit' : 'miss'}`, 1);
      return { value, status: raw ? 'HIT' : 'MISS', left };
    },
    async through(res, name, ttl, load) {
      const { value, status, left } = await this.read(name, ttl, load);
      res.set({ 'X-Cache': status, 'X-Cache-TTL': String(left) });
      return { value, cache: { status, ttl: left, ...(await this.stats(name)) } };
    },
    async stats(name) {
      const [hits, misses] = await redis.hmget('cache:stats', `${name}:hit`, `${name}:miss`);
      return { hits: Number(hits ?? 0), misses: Number(misses ?? 0) };
    },
    purge: (name) => redis.del(`cache:${name}`),
  };
}
