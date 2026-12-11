// Recipe: file upload with progress and cancel. The file shows in the list at
// once, progress comes from the request, Cancel aborts it and takes the file
// out again, and a failed upload is rolled back too.
import { createFlow, createResourceStore, type ResourceKey } from "mutaflow";

export type Upload = { id: string; name: string; url?: string; pending?: boolean };

export const store = createResourceStore({
  uploads: [] as Upload[],
  // Progress apart from the list: it changes many times a second, the list does not.
  progress: {} as Record<string, number>,
});

export const uploadsKey = "uploads" as ResourceKey<Upload[]>;
export const progressKey = "progress" as ResourceKey<Record<string, number>>;
const setProgress = (id: string, fraction: number) => store.update(progressKey, (all = {}) => ({ ...all, [id]: fraction }));

/** XMLHttpRequest, because fetch does not report upload progress. */
export function sendFile(
  url: string,
  file: Blob,
  options: { signal: AbortSignal; mutationId: string; onProgress: (fraction: number) => void },
): Promise<{ url: string }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", url);
    // The server keeps uploads per mutation id: a retry does not store the file twice.
    request.setRequestHeader("x-mutaflow-mutation-id", options.mutationId);
    request.upload.onprogress = (event) => event.lengthComputable && options.onProgress(event.loaded / event.total);
    request.onload = () =>
      request.status < 300 ? resolve(JSON.parse(request.responseText)) : reject(new Error(`Upload failed: ${request.status}`));
    request.onerror = () => reject(new TypeError("Failed to fetch"));
    request.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    options.signal.addEventListener("abort", () => request.abort(), { once: true });
    request.send(file);
  });
}

export type UploadInput = { id: string; file: Pick<File, "name"> & Blob };
type Send = (
  file: Blob,
  options: { signal: AbortSignal; mutationId: string; onProgress: (fraction: number) => void },
) => Promise<{ url: string }>;

/** The flow, given how to send a file (tests pass their own). */
export function createUploadFlow(send: Send) {
  return createFlow({
    name: "uploadFile",
    // Several files at once; a second upload of the same id is dropped.
    concurrency: { mode: "drop", key: (input: UploadInput) => input.id },
    action: async (input: UploadInput, { signal, mutationId }) => {
      const { url } = await send(input.file, { signal, mutationId, onProgress: (fraction) => setProgress(input.id, fraction) });
      return { id: input.id, url };
    },
    optimistic: {
      target: uploadsKey,
      apply: (uploads: Upload[], input: UploadInput): Upload[] => [...uploads, { id: input.id, name: input.file.name, pending: true }],
      onSuccess: (uploads: Upload[], result: { id: string; url: string }) =>
        uploads.map((upload) => (upload.id === result.id ? { ...upload, url: result.url, pending: false } : upload)),
    },
  });
}

export const uploadFile = createUploadFlow((file, options) => sendFile("/api/uploads", file, options));

// In a component:
//   const upload = useFlow(uploadFile, { store, retries: 1 });
//   const uploads = useResource(uploadsKey, store) ?? [];
//   const progress = useResource(progressKey, store) ?? {};
//   <input type="file" onChange={(event) => upload.run({ id: crypto.randomUUID(), file: event.target.files![0] })} />
//   {uploads.map((file) => <Row key={file.id} file={file} progress={progress[file.id]} onCancel={() => upload.cancelAll()} />)}
