import type { ImageSaveResult } from "./pairPersistence";
import type { PlaceLocation } from "./placeTypes";

/** Marks a photo path as an Immich asset; the rest of the path is its id. Matches immichLibrary.js. */
const IMMICH_PATH_PREFIX = "immich:";

/** Immich's small thumbnails have about this many pixels on their short side; larger uses get the preview. */
const IMMICH_THUMBNAIL_MAX_SIZE = 320;

/** How many photos one bulk request updates, so a large selection never runs into a request timeout. */
const UPDATE_BATCH_SIZE = 50;

/** How many photos are read at once when counting locations. */
const READ_BATCH_SIZE = 6;

/** The fields only photos from Immich have. */
export type ImmichPhotoFields = {
  /** The stack's other photos, after the main one and the one shown as its back. */
  stackedPhotos: { path: string; version: string; label: string }[];
  /** True when the back is the scanned back of the front (name_a and name_b), so both get the same details. */
  isBackLinked: boolean;
  /** True for another person's photo in a shared album, which Immich does not let the user change. */
  isReadOnly: boolean;
};

/** Where the next page starts; opaque to the browser. */
export type ImmichCursor = { takenAt: string; page: number };

export type ImmichOrder = "asc" | "desc";

export type ImmichPhotosRequest = {
  /** Null lists the whole library. */
  albumId: string | null;
  order: ImmichOrder;
  cursor: ImmichCursor | null;
};

/** What to change; a field left out keeps the value Immich has. */
export type ImmichChanges = {
  date?: string;
  description?: string;
  addTags?: string[];
  removeTags?: string[];
  location?: { latitude: number; longitude: number };
};

export type ImmichUpdateRequest = {
  assetIds: string[];
  changes: ImmichChanges;
};

export type ImmichUpdateResult = {
  assetId: string;
  ok: boolean;
  error?: string;
};

type Details = {
  date: string;
  description: string;
  tags: string[];
  location?: PlaceLocation | null;
};

export const isImmichPath = (path: string | null | undefined) =>
  Boolean(path?.startsWith(IMMICH_PATH_PREFIX));

export const getImmichAssetId = (path: string) =>
  path.slice(IMMICH_PATH_PREFIX.length);

/**
 * Works out which details the user changed, so saving never writes back a value that somebody changed in
 * Immich in the meantime.
 * @param before - The details as they were loaded.
 * @param after - The details to save.
 * @returns Only the changed fields; tags as the ones to add and to remove.
 */
export const getImmichChanges = (
  before: Details,
  after: Details,
): ImmichChanges => {
  const changes: ImmichChanges = {};
  if (after.date.slice(0, 10) !== before.date.slice(0, 10)) {
    changes.date = after.date.slice(0, 10);
  }
  if (after.description !== before.description) {
    changes.description = after.description;
  }
  const without = (tags: string[], others: string[]) => {
    const known = new Set(others.map((tag) => tag.toLocaleLowerCase()));
    return tags.filter((tag) => !known.has(tag.toLocaleLowerCase()));
  };
  const addTags = without(after.tags, before.tags);
  const removeTags = without(before.tags, after.tags);
  if (addTags.length) {
    changes.addTags = addTags;
  }
  if (removeTags.length) {
    changes.removeTags = removeTags;
  }
  if (
    after.location &&
    (after.location.latitude !== before.location?.latitude ||
      after.location.longitude !== before.location?.longitude)
  ) {
    changes.location = {
      latitude: after.location.latitude,
      longitude: after.location.longitude,
    };
  }
  return changes;
};

type PairPaths = { frontPath: string; backPath: string | null };

type ListedPhoto = PairPaths & {
  imageLabel: string;
} & Partial<ImmichPhotoFields>;

type BulkResult = {
  ok: boolean;
  updatedPairs: number;
  failedFrontPaths: string[];
  errors: string[];
};

type SaveResult = {
  ok: boolean;
  updatedFiles: number;
  sidecarFile: string;
  sidecarWritten: boolean;
  results: ImageSaveResult[];
};

type LoadedDetails = Details & { rotation: number; hasSidecar: boolean };

/** The part of the desktop or web API that is routed by where a photo is. */
type RoutableApi = {
  readSidecarMetadata: (path: string) => Promise<LoadedDetails>;
  saveMetadata: (
    request: PairPaths & {
      date: string;
      description: string;
      tags: string[];
      location: PlaceLocation | null;
      frontRotation: number;
      backRotation: number;
    },
  ) => Promise<SaveResult>;
  getPreviewDataUrl: (path: string, version: string) => Promise<string>;
  getThumbnailUrl: (path: string, size: number, version: string) => string;
  getVideoUrl: (path: string, version: string) => string;
  setPairsDate: (pairs: PairPaths[], date: string) => Promise<BulkResult>;
  setPairsLocation: (
    pairs: PairPaths[],
    location: PlaceLocation,
  ) => Promise<BulkResult>;
  addTagsToPairs: (pairs: PairPaths[], tags: string[]) => Promise<BulkResult>;
  countPairsWithLocation: (pairs: PairPaths[]) => Promise<number>;
  listImmichPhotos: (request: ImmichPhotosRequest) => Promise<{
    photos: ListedPhoto[];
    nextCursor: ImmichCursor | null;
    warning: string;
  }>;
  readImmichMetadata: (assetId: string) => Promise<LoadedDetails>;
  updateImmichPhotos: (
    request: ImmichUpdateRequest,
  ) => Promise<ImmichUpdateResult[]>;
  getImmichPreviewUrl: (assetId: string, version: string) => Promise<string>;
  getImmichMediaUrl: (assetId: string, kind: string, version: string) => string;
};

const READ_ONLY_MESSAGE =
  "This photo belongs to someone else, so it cannot be changed.";

/**
 * Wraps the desktop or web API so photos from Immich work wherever files do: every call is sent to Immich or to
 * the folder code by the photo's path. Everything else passes through unchanged.
 * @param base - The API to wrap.
 * @returns The same API, for both kinds of photo.
 */
export const createPhotoApi = <Api extends RoutableApi>(base: Api): Api => {
  const listedPhotos = new Map<string, ListedPhoto>();
  // The details each photo was last loaded or saved with, to tell what the user changed.
  const loadedDetails = new Map<string, Details>();

  /** The photos a change to this group is written to: the front, and its scanned back. */
  const getLinkedPaths = ({ frontPath, backPath }: PairPaths) =>
    backPath && listedPhotos.get(frontPath)?.isBackLinked
      ? [frontPath, backPath]
      : [frontPath];

  const isReadOnly = (pair: PairPaths) =>
    listedPhotos.get(pair.frontPath)?.isReadOnly === true;

  const updatePairs = async (
    pairs: PairPaths[],
    changes: ImmichChanges,
  ): Promise<BulkResult> => {
    const failures = new Map<string, string>();
    for (const pair of pairs.filter(isReadOnly)) {
      failures.set(pair.frontPath, READ_ONLY_MESSAGE);
    }
    const editable = pairs.filter((pair) => !isReadOnly(pair));
    for (let start = 0; start < editable.length; start += UPDATE_BATCH_SIZE) {
      const batch = editable.slice(start, start + UPDATE_BATCH_SIZE);
      const errors = new Map<string, string>();
      try {
        const results = await base.updateImmichPhotos({
          assetIds: batch.flatMap((pair) =>
            getLinkedPaths(pair).map(getImmichAssetId),
          ),
          changes,
        });
        for (const result of results) {
          if (!result.ok) {
            errors.set(result.assetId, result.error ?? "Unknown error");
          }
        }
      } catch (error) {
        // Earlier batches are already saved, so report this one instead of losing their results.
        const message =
          error instanceof Error ? error.message : "Unknown error";
        for (const pair of batch) {
          errors.set(getImmichAssetId(pair.frontPath), message);
        }
      }
      for (const pair of batch) {
        const error = getLinkedPaths(pair)
          .map((path) => errors.get(getImmichAssetId(path)))
          .find(Boolean);
        if (error) {
          failures.set(pair.frontPath, error);
        }
      }
    }
    return {
      ok: failures.size === 0,
      updatedPairs: pairs.length - failures.size,
      failedFrontPaths: [...failures.keys()],
      errors: Array.from(
        failures,
        ([path, error]) =>
          `${listedPhotos.get(path)?.imageLabel ?? "Photo"}: ${error}`,
      ),
    };
  };

  const isImmichSelection = (pairs: PairPaths[]) =>
    isImmichPath(pairs[0]?.frontPath);

  const overrides: RoutableApi = {
    ...base,
    listImmichPhotos: async (request) => {
      const page = await base.listImmichPhotos(request);
      for (const photo of page.photos) {
        listedPhotos.set(photo.frontPath, photo);
      }
      return page;
    },
    readSidecarMetadata: async (path) => {
      if (!isImmichPath(path)) {
        return base.readSidecarMetadata(path);
      }
      // Forgotten first: after a failed load there is nothing safe to compare edits with.
      loadedDetails.delete(path);
      const details = await base.readImmichMetadata(getImmichAssetId(path));
      loadedDetails.set(path, details);
      return details;
    },
    saveMetadata: async (request) => {
      if (!isImmichPath(request.frontPath)) {
        return base.saveMetadata(request);
      }
      if (isReadOnly(request)) {
        throw new Error(READ_ONLY_MESSAGE);
      }
      const before = loadedDetails.get(request.frontPath);
      if (!before) {
        throw new Error("The photo's details could not be loaded from Immich.");
      }
      const changes = getImmichChanges(before, request);
      const paths = getLinkedPaths(request);
      const results = Object.keys(changes).length
        ? await base.updateImmichPhotos({
            assetIds: paths.map(getImmichAssetId),
            changes,
          })
        : [];
      const errors = new Map(
        results
          .filter((result) => !result.ok)
          .map((result) => [result.assetId, result.error]),
      );
      const saved = paths.map((path, index): ImageSaveResult => {
        const ok = !errors.has(getImmichAssetId(path));
        return {
          field: index === 0 ? "front" : "back",
          filePath: path,
          ok,
          dateWritten: ok && changes.date !== undefined,
          rotated: false,
          error: errors.get(getImmichAssetId(path)),
        };
      });
      const ok = saved.every((result) => result.ok);
      if (ok) {
        // A partly failed save keeps the old values, so retrying sends every change again.
        loadedDetails.set(request.frontPath, {
          date: request.date,
          description: request.description,
          tags: request.tags,
          location: request.location,
        });
      }
      return {
        ok,
        updatedFiles: saved.filter((result) => result.ok).length,
        sidecarFile: "",
        sidecarWritten: saved[0].ok,
        results: saved,
      };
    },
    getPreviewDataUrl: (path, version) =>
      isImmichPath(path)
        ? base.getImmichPreviewUrl(getImmichAssetId(path), version)
        : base.getPreviewDataUrl(path, version),
    getThumbnailUrl: (path, size, version) =>
      isImmichPath(path)
        ? base.getImmichMediaUrl(
            getImmichAssetId(path),
            size > IMMICH_THUMBNAIL_MAX_SIZE ? "preview" : "thumbnail",
            version,
          )
        : base.getThumbnailUrl(path, size, version),
    getVideoUrl: (path, version) =>
      isImmichPath(path)
        ? base.getImmichMediaUrl(getImmichAssetId(path), "video", version)
        : base.getVideoUrl(path, version),
    setPairsDate: (pairs, date) =>
      isImmichSelection(pairs)
        ? updatePairs(pairs, { date })
        : base.setPairsDate(pairs, date),
    setPairsLocation: (pairs, location) =>
      isImmichSelection(pairs)
        ? updatePairs(pairs, {
            location: {
              latitude: location.latitude,
              longitude: location.longitude,
            },
          })
        : base.setPairsLocation(pairs, location),
    addTagsToPairs: (pairs, tags) =>
      isImmichSelection(pairs)
        ? updatePairs(pairs, { addTags: tags })
        : base.addTagsToPairs(pairs, tags),
    countPairsWithLocation: async (pairs) => {
      if (!isImmichSelection(pairs)) {
        return base.countPairsWithLocation(pairs);
      }
      let count = 0;
      for (let start = 0; start < pairs.length; start += READ_BATCH_SIZE) {
        const details = await Promise.all(
          pairs
            .slice(start, start + READ_BATCH_SIZE)
            .map((pair) =>
              base.readImmichMetadata(getImmichAssetId(pair.frontPath)),
            ),
        );
        count += details.filter(({ location }) => location).length;
      }
      return count;
    },
  };
  return { ...base, ...overrides };
};

let photoApi: Window["electronAPI"];

/**
 * Returns the desktop or web API, working for both files and photos in Immich.
 * @returns The API, or undefined when the page runs without either.
 */
export const getPhotoApi = (): Window["electronAPI"] => {
  if (!photoApi && window.electronAPI) {
    photoApi = createPhotoApi(window.electronAPI);
  }
  return photoApi;
};
