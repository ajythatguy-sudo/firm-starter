import { Redis } from '@upstash/redis'

interface CacheProvider {
  get<T>(key: string): Promise<T | null>
  set<T>(key: string, data: T, ttlMs: number): Promise<void>
  invalidate(key: string): Promise<void>
  invalidatePrefix(prefix: string): Promise<void>
}

class RedisCache implements CacheProvider {
  private redis: Redis

  constructor() {
    this.redis = new Redis({
      url: (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL)!,
      token: (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN)!,
    })
  }

  async get<T>(key: string): Promise<T | null> {
    try {
      return await this.redis.get<T>(key)
    } catch (error) {
      console.error('[CACHE] Redis get error:', error)
      return null
    }
  }

  async set<T>(key: string, data: T, ttlMs: number): Promise<void> {
    try {
      await this.redis.set(key, data, { px: ttlMs })
    } catch (error) {
      console.error('[CACHE] Redis set error:', error)
    }
  }

  async invalidate(key: string): Promise<void> {
    try {
      await this.redis.del(key)
    } catch (error) {
      console.error('[CACHE] Redis invalidate error:', error)
    }
  }

  async invalidatePrefix(prefix: string): Promise<void> {
    try {
      const keys = await this.redis.keys(`${prefix}*`)
      if (keys.length > 0) await this.redis.del(...keys)
    } catch (error) {
      console.error('[CACHE] Redis invalidatePrefix error:', error)
    }
  }
}

interface MemoryCacheEntry<T> {
  data: T
  timestamp: number
  ttl: number
}

class MemoryCache implements CacheProvider {
  private store = new Map<string, MemoryCacheEntry<any>>()

  async get<T>(key: string): Promise<T | null> {
    const entry = this.store.get(key)
    if (!entry) return null

    const age = Date.now() - entry.timestamp
    if (age > entry.ttl) {
      this.store.delete(key)
      return null
    }

    return entry.data as T
  }

  async set<T>(key: string, data: T, ttlMs: number): Promise<void> {
    this.store.set(key, { data, timestamp: Date.now(), ttl: ttlMs })

    if (this.store.size > 5000) {
      this.evictExpired()
    }
  }

  async invalidate(key: string): Promise<void> {
    this.store.delete(key)
  }

  async invalidatePrefix(prefix: string): Promise<void> {
    const keysToDelete: string[] = []
    this.store.forEach((_, key) => {
      if (key.startsWith(prefix)) {
        keysToDelete.push(key)
      }
    })
    keysToDelete.forEach(key => this.store.delete(key))
  }

  private evictExpired(): void {
    const now = Date.now()
    const keysToDelete: string[] = []
    this.store.forEach((entry, key) => {
      if (now - entry.timestamp > entry.ttl) {
        keysToDelete.push(key)
      }
    })
    keysToDelete.forEach(key => this.store.delete(key))
  }
}

const useRedis = !!(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL)

export const cache: CacheProvider = useRedis ? new RedisCache() : new MemoryCache()

export const CACHE_TTL = {
  ACCOUNT_DATA: 30_000,
  ACCOUNT_STALE: 60_000,
} as const
