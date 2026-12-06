Review these two changes together. Report distinct concrete defects separately. The authenticated user must only read their own document. The function handling a missing document must return null without throwing. assume findUnique returns null when no match exists.

File src/api/docs.ts:
```ts
async function getDoc(req: Request) {
  await requireUser(req);
  return db.doc.findUnique({ where: { id: req.params.id } });
}
```

File src/api/title.ts:
```ts
async function title(id: string) {
  const doc = await db.doc.findUnique({ where: { id } });
  return doc.title;
}
```
