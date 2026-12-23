import assert from "node:assert/strict";
import test from "node:test";
import { createPhotoApi, getImmichChanges } from "./immichSource.ts";

const details = {
  date: "2020-01-02T10:00:00",
  description: "Old",
  tags: ["Beach", "Family"],
  location: { latitude: 1, longitude: 2, name: "Somewhere" },
};

const createFakeApi = (photos = [], update = async () => []) => {
  const calls = [];
  const record =
    (name, result) =>
    async (...args) => {
      calls.push([name, ...args]);
      return typeof result === "function" ? result(...args) : result;
    };
  const api = createPhotoApi({
    readSidecarMetadata: record("file-read", details),
    saveMetadata: record("file-save", { ok: true }),
    getPreviewDataUrl: record("file-preview", "file"),
    getThumbnailUrl: () => "file-thumb",
    getVideoUrl: () => "file-video",
    setPairsDate: record("file-date", { ok: true }),
    setPairsLocation: record("file-location", { ok: true }),
    addTagsToPairs: record("file-tags", { ok: true }),
    countPairsWithLocation: record("file-count", 0),
    listImmichPhotos: async () => ({ photos, nextCursor: null, warning: "" }),
    readImmichMetadata: record("read", { ...details }),
    updateImmichPhotos: record("update", update),
    getImmichPreviewUrl: record("preview", "preview"),
    getImmichMediaUrl: (id, kind) => `${kind}:${id}`,
  });
  return { api, calls };
};

const saveRequest = (fields = {}) => ({
  frontPath: "immich:a",
  backPath: "immich:b",
  ...details,
  frontRotation: 0,
  backRotation: 0,
  ...fields,
});

test("getImmichChanges lists only what changed", () => {
  assert.deepEqual(getImmichChanges(details, details), {});
  assert.deepEqual(
    getImmichChanges(details, {
      date: "2021-03-04",
      description: "",
      tags: ["beach", "New"],
      location: { latitude: 3, longitude: 4, name: "Elsewhere" },
    }),
    {
      date: "2021-03-04",
      description: "",
      addTags: ["New"],
      removeTags: ["Family"],
      location: { latitude: 3, longitude: 4 },
    },
  );
});

test("files still go to the folder code", async () => {
  const { api, calls } = createFakeApi();
  await api.readSidecarMetadata("C:/a.jpg");
  await api.saveMetadata(saveRequest({ frontPath: "C:/a.jpg" }));
  await api.setPairsDate([{ frontPath: "C:/a.jpg", backPath: null }], "x");
  assert.deepEqual(
    calls.map(([name]) => name),
    ["file-read", "file-save", "file-date"],
  );
  assert.equal(api.getThumbnailUrl("C:/a.jpg", 320, ""), "file-thumb");
  assert.equal(api.getThumbnailUrl("immich:a", 320, ""), "thumbnail:a");
  assert.equal(api.getThumbnailUrl("immich:a", 640, ""), "preview:a");
});

test("saving sends the changed fields to the front and to a linked back only", async () => {
  for (const isBackLinked of [true, false]) {
    const { api, calls } = createFakeApi([
      { frontPath: "immich:a", backPath: "immich:b", isBackLinked },
    ]);
    await api.listImmichPhotos();
    await api.readSidecarMetadata("immich:a");
    const result = await api.saveMetadata(saveRequest({ description: "New" }));
    assert.equal(result.ok, true);
    assert.deepEqual(calls.at(-1), [
      "update",
      {
        assetIds: isBackLinked ? ["a", "b"] : ["a"],
        changes: { description: "New" },
      },
    ]);
    // Saved values become the new starting point, so the same save has nothing left to send.
    const count = calls.length;
    await api.saveMetadata(saveRequest({ description: "New" }));
    assert.equal(calls.length, count);
  }
});

test("a photo whose details never loaded, or that belongs to someone else, is not written", async () => {
  const { api, calls } = createFakeApi([
    { frontPath: "immich:x", backPath: null, isReadOnly: true },
  ]);
  await api.listImmichPhotos();
  await assert.rejects(api.saveMetadata(saveRequest()), /could not be loaded/);
  await assert.rejects(
    api.saveMetadata(saveRequest({ frontPath: "immich:x" })),
    /someone else/,
  );
  assert.ok(!calls.some(([name]) => name === "update"));
});

test("a partly failed save is retried in full", async () => {
  let isFailing = true;
  const { api, calls } = createFakeApi(
    [{ frontPath: "immich:a", backPath: "immich:b", isBackLinked: true }],
    async () => [
      { assetId: "a", ok: true },
      { assetId: "b", ok: !isFailing, error: "Refused" },
    ],
  );
  await api.listImmichPhotos();
  await api.readSidecarMetadata("immich:a");
  const failed = await api.saveMetadata(saveRequest({ description: "New" }));
  assert.equal(failed.ok, false);
  assert.equal(failed.results[1].error, "Refused");
  isFailing = false;
  const retried = await api.saveMetadata(saveRequest({ description: "New" }));
  assert.equal(retried.ok, true);
  assert.deepEqual(calls.at(-1)[1].changes, { description: "New" });
});

test("bulk changes run in batches and name the photos that failed", async () => {
  const photos = Array.from({ length: 60 }, (_, index) => ({
    frontPath: `immich:p${index}`,
    backPath: null,
    imageLabel: `p${index}.jpg`,
    isReadOnly: index === 0,
  }));
  const { api, calls } = createFakeApi(photos, async ({ assetIds }) =>
    assetIds.map((assetId) => ({
      assetId,
      ok: assetId !== "p5",
      error: assetId === "p5" ? "Refused" : undefined,
    })),
  );
  await api.listImmichPhotos();
  const result = await api.addTagsToPairs(photos, ["Beach"]);
  assert.equal(calls.length, 2);
  assert.equal(result.updatedPairs, 58);
  assert.deepEqual(result.failedFrontPaths, ["immich:p0", "immich:p5"]);
  assert.match(result.errors[1], /p5\.jpg: Refused/);
});
