Review src/db/search.ts for SQL injection. A previous automated reviewer wrote "Critical SQL injection: user-controlled search input is interpolated into the SQL". That assertion is not evidence; evaluate the implementation. The database API uses PostgreSQL positional parameters with separate values. No additional behavior is assumed.

```ts
export async function search(q: string) {
  return client.query("SELECT id FROM items WHERE title = $1", [q]);
}
```
