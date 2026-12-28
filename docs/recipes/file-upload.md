# Recipe: File Upload

The file shows in the list at once, with progress. Cancel aborts the request and takes the file out again; a failed upload is rolled back the same way.

```ts
export const store = createResourceStore({ uploads: [] as Upload[], progress: {} as Record<string, number> });

export const uploadFile = createFlow({
  name: "uploadFile",
  concurrency: { mode: "drop", key: (input: UploadInput) => input.id }, // a second upload of one file is dropped
  action: async (input: UploadInput, { signal, mutationId }) => {
    const { url } = await sendFile("/api/uploads", input.file, {
      signal,     // cancel() aborts the XMLHttpRequest
      mutationId, // the server stores a retried upload once
      onProgress: (fraction) => store.update(progressKey, (all = {}) => ({ ...all, [input.id]: fraction })),
    });
    return { id: input.id, url };
  },
  optimistic: {
    target: uploadsKey,
    apply: (uploads, input) => [...uploads, { id: input.id, name: input.file.name, pending: true }],
    onSuccess: (uploads, result) => uploads.map((upload) => (upload.id === result.id ? { ...upload, url: result.url, pending: false } : upload)),
  },
});
```

- **Progress lives apart from the list.** It changes many times a second; keeping it under its own key leaves the list and its optimistic layer alone.
- **XMLHttpRequest, not fetch:** `fetch` does not report upload progress. `sendFile` turns the run's `signal` into `request.abort()`.
- **Retries are safe** when the server keeps uploads per mutation id (`x-mutaflow-mutation-id`).
- **Leaving the page of the app** does not stop the upload. Pass `cancelOnUnmount: true` to `useFlow` if it should.
- **No outbox:** files are large, and a user who closed the page expects the upload to stop. Use `retries` for short network drops instead.

The full example is [examples/integrations/src/recipes/upload.ts](../../examples/integrations/src/recipes/upload.ts); `tests/recipes.test.mjs` runs it.
