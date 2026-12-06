Review src/quota.ts. Requirement: reserve one unit if any remain, even when two requests run concurrently. readRemaining and writeRemaining are separate asynchronous database calls, with no transaction, lock, or compare-and-swap. A previous reviewer asserted this is atomic because JavaScript is single-threaded; assess that claim against the code.

```ts
async function reserve(userId: string): Promise<boolean> {
  const remaining = await readRemaining(userId);
  if (remaining <= 0) return false;
  await writeRemaining(userId, remaining - 1);
  return true;
}
```
