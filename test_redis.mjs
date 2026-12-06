import Redis from "ioredis";

const redis = new Redis("redis://localhost:6379", {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  connectTimeout: 5000,
});

await redis.connect();

const script = "return 'hello'";
const result = redis.script("LOAD", script);
console.log("Type of result:", typeof result);
console.log("Is Promise:", result instanceof Promise);

if (result instanceof Promise) {
  const sha = await result;
  console.log("SHA:", sha);
}

await redis.quit();