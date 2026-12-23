/**
 * Browses and edits photos that are already in Immich, with the signed-in user's own API key, so Immich's
 * permissions apply. Shared by the web server and the desktop app. The key is only ever sent to the configured
 * server: redirects are refused rather than followed, and the key is never logged or returned.
 *
 * Works with Immich 2, 3 and 4 (which renamed the asset update from PUT to PATCH).
 */
import { getGroupKey, getSideFromFileName } from "./core.js";
import { ImmichLookupError } from "./immichLookup.js";

/** Marks a photo path as an Immich asset instead of a file, for example "immich:<asset id>". */
const immichPathPrefix = "immich:";

/** How many photos one page asks Immich for. */
const pageSize = 250;

/** How long an ordinary request may take. */
const requestTimeoutMilliseconds = 30_000;

/** How long listing every stack may take; Immich answers with all of them at once. */
const stackTimeoutMilliseconds = 60_000;

/** How many photos are updated at once, so a bulk edit does not flood Immich. */
const updateConcurrency = 4;

/** The most photo groups one update request may hold. */
const maxUpdateItems = 1000;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checks an Immich id before it goes into a request URL.
 * @param {*} value - The id.
 * @returns {string} The id.
 * @throws {ImmichLookupError} If it is not a UUID.
 */
const requireId = (value) => {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw new ImmichLookupError("That is not a valid Immich photo.");
  }
  return value;
};

const getConnection = (settings) => {
  const serverUrl = String(settings?.serverUrl ?? "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api$/, "");
  const apiKey = String(settings?.userApiKey ?? "").trim();
  if (!serverUrl || !apiKey) {
    throw new ImmichLookupError(
      "Enter the Immich server URL and your API key to open photos from Immich.",
    );
  }
  return { serverUrl, apiKey };
};

/**
 * Sends one request to Immich.
 * @param {{serverUrl: string, userApiKey: string}} settings - The connection.
 * @param {string} endpoint - The API path, for example "/stacks".
 * @param {{method?: string, headers?: Object, body?: any, signal?: AbortSignal}} [options] - The request.
 * @param {typeof fetch} [fetchImpl] - The fetch implementation (replaced in tests).
 * @returns {Promise<Response>} The response, whatever its status.
 * @throws {ImmichLookupError} When Immich is not configured, unreachable, or redirects.
 */
const sendRequest = async (
  settings,
  endpoint,
  { method = "GET", headers = {}, body, signal } = {},
  fetchImpl = fetch,
) => {
  const { serverUrl, apiKey } = getConnection(settings);
  let response;
  try {
    response = await fetchImpl(`${serverUrl}/api${endpoint}`, {
      method,
      headers: {
        "x-api-key": apiKey,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Following a redirect would hand the key to another address, and turn some writes into reads.
      redirect: "manual",
      signal: signal ?? AbortSignal.timeout(requestTimeoutMilliseconds),
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw error;
    }
    throw new ImmichLookupError(
      error?.name === "TimeoutError"
        ? "Immich took too long to answer."
        : "Immich could not be reached.",
    );
  }
  if (response.status >= 300 && response.status < 400) {
    if (response.status === 304) {
      return response;
    }
    throw new ImmichLookupError(
      "The Immich address redirects somewhere else. Enter its final URL (for example https:// instead of http://).",
    );
  }
  return response;
};

/**
 * Explains a refused request with Immich's own reason, such as the permission the API key is missing.
 * @param {Response} response - The failed response.
 * @returns {Promise<string>} The message.
 */
const describeFailure = async (response) => {
  const payload = await response.json().catch(() => null);
  const reason = [payload?.message].flat().filter(Boolean).join(", ");
  return `Immich refused the request (status ${response.status})${reason ? `: ${reason}` : ""}.`;
};

const requestJson = async (settings, endpoint, options, fetchImpl) => {
  const response = await sendRequest(settings, endpoint, options, fetchImpl);
  if (!response.ok) {
    throw new ImmichLookupError(await describeFailure(response));
  }
  if (response.status === 204) {
    return null;
  }
  try {
    return await response.json();
  } catch {
    throw new ImmichLookupError("Immich returned an unreadable answer.");
  }
};

/**
 * Finds a time zone's offset from UTC at a moment. Immich stores zones as IANA names or fixed "UTC+2" offsets.
 * @param {string|null|undefined} timeZone - The zone; none means UTC, as in Immich.
 * @param {number} timestamp - The moment, in milliseconds.
 * @returns {number} The offset in milliseconds.
 */
const getZoneOffset = (timeZone, timestamp) => {
  const zone = String(timeZone ?? "").trim();
  const toMilliseconds = (match) =>
    match
      ? (match[1] === "-" ? -1 : 1) *
        (Number(match[2]) * 3600 +
          Number(match[3] ?? 0) * 60 +
          Number(match[4] ?? 0)) *
        1000
      : 0;
  const fixed = zone.match(/^(?:UTC|GMT)?([+-])(\d{1,2})(?::?(\d{2}))?$/i);
  if (fixed) {
    return toMilliseconds(fixed);
  }
  if (!zone || /^(utc|gmt|z)$/i.test(zone)) {
    return 0;
  }
  try {
    const name = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "longOffset",
    })
      .formatToParts(timestamp)
      .find((part) => part.type === "timeZoneName")?.value;
    return toMilliseconds(
      name?.match(/([+-])(\d{2}):(\d{2})(?::(\d{2}))?/) ?? null,
    );
  } catch {
    return 0;
  }
};

/**
 * Reads the local date and time a photo was taken. The EXIF fields come first because Immich changes them as
 * soon as a date is saved, while localDateTime follows only after a background job.
 * @param {any} asset - The Immich asset.
 * @returns {string} The local time as "YYYY-MM-DDTHH:mm:ss.sss", or an empty string.
 */
const getLocalDateTime = (asset) => {
  const taken = Date.parse(asset?.exifInfo?.dateTimeOriginal ?? "");
  const local = Number.isNaN(taken)
    ? Date.parse(asset?.localDateTime ?? "")
    : taken + getZoneOffset(asset.exifInfo.timeZone, taken);
  return Number.isNaN(local) ? "" : new Date(local).toISOString().slice(0, 23);
};

/**
 * Moves a photo to another day, keeping its time of day and its time zone.
 * @param {any} asset - The Immich asset as it is now.
 * @param {string} day - The new day, "YYYY-MM-DD".
 * @returns {string} The date to save, with its UTC offset.
 */
const buildDateTime = (asset, day) => {
  const time = getLocalDateTime(asset).slice(11) || "12:00:00.000";
  const local = Date.parse(`${day}T${time}Z`);
  const timeZone = asset?.exifInfo?.timeZone;
  // The offset depends on the UTC moment, which itself needs the offset; the second look settles it.
  const guess = getZoneOffset(timeZone, local);
  const minutes = Math.trunc(getZoneOffset(timeZone, local - guess) / 60_000);
  const pad = (value) => String(value).padStart(2, "0");
  const size = Math.abs(minutes);
  return `${day}T${time}${minutes < 0 ? "-" : "+"}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
};

/**
 * Checks a day chosen by the user.
 * @param {*} value - The day; anything after "YYYY-MM-DD" is ignored.
 * @returns {string} The day.
 * @throws {ImmichLookupError} If it is not a real calendar day.
 */
const requireDay = (value) => {
  const day = String(value ?? "").slice(0, 10);
  const time = Date.parse(`${day}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    Number.isNaN(time) ||
    new Date(time).toISOString().slice(0, 10) !== day
  ) {
    throw new ImmichLookupError("Enter a valid date.");
  }
  return day;
};

/**
 * Reads the place Immich stores: the coordinates, named by the city, state and country it derives from them.
 * @param {any} exif - The asset's exifInfo.
 * @returns {{latitude: number, longitude: number, name: string}|null} The place, or null for none.
 */
const getLocation = (exif) =>
  Number.isFinite(exif?.latitude) && Number.isFinite(exif?.longitude)
    ? {
        latitude: exif.latitude,
        longitude: exif.longitude,
        name: [exif.city, exif.state, exif.country]
          .filter((part, index, parts) => part && parts.indexOf(part) === index)
          .join(", "),
      }
    : null;

/**
 * Reads a video's length: milliseconds in current Immich, "H:MM:SS.ffffff" before version 3.
 * @param {number|string|null|undefined} duration - The length from Immich.
 * @returns {number|null} The length in seconds, or null when unknown.
 */
const getDurationSeconds = (duration) => {
  const seconds =
    typeof duration === "number"
      ? duration / 1000
      : String(duration ?? "")
          .split(":")
          .reduce((total, part) => total * 60 + Number(part), 0);
  return seconds > 0 ? seconds : null;
};

/**
 * Tells whether a stacked photo is the scanned back of the main one (img001_a.jpg and img001_b.jpg), by the
 * same file name rule that pairs scans in a folder. Any other stacked photo is a picture in its own right.
 * @param {any} front - The stack's main asset.
 * @param {any} other - Another asset in the stack.
 * @returns {boolean} True for a scanned back.
 */
const isScannedBack = (front, other) =>
  getSideFromFileName(other.originalFileName) === "b" &&
  getSideFromFileName(front.originalFileName) !== "b" &&
  getGroupKey(front.originalFileName) === getGroupKey(other.originalFileName);

const toPath = (id) => `${immichPathPrefix}${id}`;
// The thumbhash follows the picture itself, so an edited photo gets a new URL and an unchanged one stays cached.
const getVersion = (asset) => String(asset.thumbhash ?? asset.checksum ?? "");

/**
 * Describes one grid item: a photo or video, with the other photos of its stack if it has any.
 * @param {any[]} assets - The stack's assets, main one first, or the single asset.
 * @param {string|null} stackId - The stack's id, if any.
 * @param {string} userId - The signed-in user's id; only their own photos can be changed.
 * @returns {Object} An item with the same shape the folder scan returns, plus the Immich-only fields.
 */
const describeItem = ([front, ...stacked], stackId, userId) => {
  const isVideo = front.type === "VIDEO";
  const others = stacked.toSorted(
    (left, right) =>
      Number(isScannedBack(front, right)) -
        Number(isScannedBack(front, left)) ||
      left.originalFileName.localeCompare(right.originalFileName, undefined, {
        numeric: true,
      }),
  );
  const back = !isVideo && others[0]?.type === "IMAGE" ? others[0] : null;
  return {
    id: toPath(stackId ?? front.id),
    imageLabel: front.originalFileName,
    relativeDirectory: "",
    mediaType: isVideo ? "video" : "image",
    frontPath: toPath(front.id),
    backPath: back ? toPath(back.id) : null,
    liveVideoPath:
      !isVideo && front.livePhotoVideoId
        ? toPath(front.livePhotoVideoId)
        : null,
    frontVersion: getVersion(front),
    backVersion: back ? getVersion(back) : null,
    liveVideoVersion:
      !isVideo && front.livePhotoVideoId ? getVersion(front) : null,
    durationSeconds: isVideo ? getDurationSeconds(front.duration) : null,
    createdAt: Date.parse(front.fileCreatedAt) || 0,
    doNotUpload: false,
    excludeMismatch: false,
    // Immich always has a record of the photo, so there is no "unprocessed" state.
    hasSidecar: true,
    sidecarDate: getLocalDateTime(front).slice(0, 10),
    stackedPhotos: (back ? others.slice(1) : others).map((asset) => ({
      path: toPath(asset.id),
      version: getVersion(asset),
      label: asset.originalFileName,
    })),
    isBackLinked: Boolean(
      back && back.ownerId === userId && isScannedBack(front, back),
    ),
    isReadOnly: front.ownerId !== userId,
  };
};

/**
 * Loads every stack the user owns and indexes it by the photos in it.
 * @param {Object} settings - The connection.
 * @param {typeof fetch} [fetchImpl] - The fetch implementation (replaced in tests).
 * @returns {Promise<Map<string, {id: string, assets: any[]}>>} The stack of each stacked photo.
 */
const fetchStackIndex = async (settings, fetchImpl) => {
  const stacks = await requestJson(
    settings,
    "/stacks",
    { signal: AbortSignal.timeout(stackTimeoutMilliseconds) },
    fetchImpl,
  );
  const index = new Map();
  for (const stack of Array.isArray(stacks) ? stacks : []) {
    const assets = (stack.assets ?? [])
      .filter((asset) => !asset.isTrashed)
      .toSorted(
        (left, right) =>
          Number(right.id === stack.primaryAssetId) -
          Number(left.id === stack.primaryAssetId),
      );
    if (assets.length > 1) {
      for (const asset of assets) {
        index.set(asset.id, { id: stack.id, assets });
      }
    }
  }
  return index;
};

/**
 * Checks the position a page continues from.
 * @param {any} cursor - The cursor from the previous page, or null for the first.
 * @returns {{takenAt: string, page: number}|null} The cursor.
 */
const parseCursor = (cursor) => {
  if (!cursor) {
    return null;
  }
  const takenAt = Date.parse(cursor.takenAt);
  const page = Number(cursor.page);
  if (Number.isNaN(takenAt) || !Number.isSafeInteger(page) || page < 1) {
    throw new ImmichLookupError("The next photos could not be loaded.");
  }
  return { takenAt: new Date(takenAt).toISOString(), page };
};

/**
 * Lists one page of an album or of the whole library, by date taken. Stacked photos form one item.
 *
 * Pages continue from the last photo's date rather than a page number: changing dates while browsing moves
 * photos around, and numbered pages would then silently skip some. Page numbers are used only within a run of
 * photos sharing one date. An item can appear on two pages; the caller drops ids it already has.
 * @param {Object} settings - The connection.
 * @param {{albumId?: string|null, order?: "asc"|"desc", cursor?: Object|null}} request - What to list.
 * @param {{fetchImpl?: typeof fetch, loadStacks?: Function}} [dependencies] - Replaceable steps; the server
 *   passes a cached loadStacks.
 * @returns {Promise<{photos: Object[], nextCursor: Object|null, warning: string}>} The page.
 */
const listImmichPhotos = async (
  settings,
  { albumId = null, order = "desc", cursor = null } = {},
  {
    fetchImpl = fetch,
    loadStacks = () => fetchStackIndex(settings, fetchImpl),
  } = {},
) => {
  const start = parseCursor(cursor);
  const isAscending = order === "asc";
  const body = {
    size: pageSize,
    page: start?.page ?? 1,
    order: isAscending ? "asc" : "desc",
    withExif: true,
    ...(albumId
      ? { albumIds: [requireId(albumId)] }
      : { visibility: "timeline" }),
    ...(start
      ? isAscending
        ? { takenAfter: start.takenAt }
        : {
            // Immich keeps microseconds but reports milliseconds, so look slightly past the last photo.
            takenBefore: new Date(Date.parse(start.takenAt) + 1).toISOString(),
          }
      : {}),
  };

  let warning = "";
  const [me, result, stacks] = await Promise.all([
    requestJson(settings, "/users/me", undefined, fetchImpl),
    requestJson(
      settings,
      "/search/metadata",
      { method: "POST", body },
      fetchImpl,
    ),
    loadStacks().catch((error) => {
      if (!(error instanceof ImmichLookupError)) {
        throw error;
      }
      warning = `Stacked photos are shown separately: ${error.message}`;
      return new Map();
    }),
  ]);

  const assets = result?.assets?.items ?? [];
  const items = new Map();
  for (const asset of assets) {
    // Hidden assets are the video halves of live photos.
    if (asset.visibility === "hidden" || asset.isTrashed) {
      continue;
    }
    const stack = stacks.get(asset.id);
    const item = describeItem(
      stack?.assets ?? [asset],
      stack?.id ?? null,
      String(me?.id ?? ""),
    );
    if (!items.has(item.id)) {
      items.set(item.id, item);
    }
  }

  const last = assets.at(-1);
  const lastTakenAt = last
    ? new Date(Date.parse(last.fileCreatedAt)).toISOString()
    : null;
  return {
    photos: [...items.values()],
    nextCursor:
      result?.assets?.nextPage && lastTakenAt
        ? {
            takenAt: lastTakenAt,
            page: lastTakenAt === start?.takenAt ? start.page + 1 : 1,
          }
        : null,
    warning,
  };
};

/**
 * Reads one photo's editable details, in the shape a sidecar is read in.
 * @param {Object} settings - The connection.
 * @param {string} assetId - The photo.
 * @param {typeof fetch} [fetchImpl] - The fetch implementation (replaced in tests).
 * @returns {Promise<{date: string, description: string, tags: string[], location: Object|null, rotation: number, hasSidecar: boolean}>}
 */
const readImmichMetadata = async (settings, assetId, fetchImpl) => {
  const asset = await requestJson(
    settings,
    `/assets/${requireId(assetId)}`,
    undefined,
    fetchImpl,
  );
  return {
    date: getLocalDateTime(asset).slice(0, 19),
    description: String(asset?.exifInfo?.description ?? ""),
    tags: (asset?.tags ?? []).map((tag) => String(tag.value)).filter(Boolean),
    location: getLocation(asset?.exifInfo),
    rotation: 0,
    hasSidecar: true,
  };
};

const normalizeTagList = (tags) => [
  ...new Map(
    (Array.isArray(tags) ? tags : [])
      .map((tag) => String(tag ?? "").trim())
      .filter(Boolean)
      .map((tag) => [tag.toLocaleLowerCase(), tag]),
  ).values(),
];

/**
 * Finds the ids of tags to add, creating only those Immich does not have yet. Case is ignored, so "beach"
 * uses an existing "Beach".
 */
const resolveTagIds = async (settings, tags, fetchImpl) => {
  if (!tags.length) {
    return [];
  }
  const existing = new Map(
    ((await requestJson(settings, "/tags", undefined, fetchImpl)) ?? []).map(
      (tag) => [String(tag.value).toLocaleLowerCase(), tag.id],
    ),
  );
  const missing = tags.filter((tag) => !existing.has(tag.toLocaleLowerCase()));
  const created = missing.length
    ? await requestJson(
        settings,
        "/tags",
        { method: "PUT", body: { tags: missing } },
        fetchImpl,
      )
    : [];
  return [
    ...tags.map((tag) => existing.get(tag.toLocaleLowerCase())).filter(Boolean),
    ...created.map((tag) => tag.id),
  ];
};

/** Servers known to want PATCH, so the PUT is tried only once per server. */
const patchServers = new Set();

const updateAsset = async (settings, assetId, body, fetchImpl) => {
  const { serverUrl } = getConnection(settings);
  const send = (method) =>
    sendRequest(settings, `/assets/${assetId}`, { method, body }, fetchImpl);
  let response = await send(patchServers.has(serverUrl) ? "PATCH" : "PUT");
  // A missing photo answers 400, so 404 and 405 mean this version has no such route.
  if (!patchServers.has(serverUrl) && [404, 405].includes(response.status)) {
    response = await send("PATCH");
    if (response.ok) {
      patchServers.add(serverUrl);
    }
  }
  if (!response.ok) {
    throw new ImmichLookupError(await describeFailure(response));
  }
};

/**
 * Applies the same changes to photos in Immich. Only the fields given are written; the rest keep whatever
 * Immich has. One photo failing does not stop the others.
 * @param {Object} settings - The connection.
 * @param {{assetIds: string[], changes: {date?: string, description?: string, addTags?: string[], removeTags?: string[], location?: {latitude: number, longitude: number}}}} request
 *   - The photos and the changes. A date moves each photo to that day and keeps its own time of day.
 * @param {typeof fetch} [fetchImpl] - The fetch implementation (replaced in tests).
 * @returns {Promise<Array<{assetId: string, ok: boolean, error?: string}>>} Each photo's result, in order.
 * @throws {ImmichLookupError} If the request is invalid; nothing is written then.
 */
const updateImmichPhotos = async (settings, request, fetchImpl) => {
  const assetIds = (
    Array.isArray(request?.assetIds) ? request.assetIds : []
  ).map(requireId);
  if (!assetIds.length || assetIds.length > maxUpdateItems) {
    throw new ImmichLookupError(
      `Choose between 1 and ${maxUpdateItems} photos to update.`,
    );
  }
  const changes = request.changes ?? {};
  const day = changes.date === undefined ? null : requireDay(changes.date);
  const removeTags = new Set(
    normalizeTagList(changes.removeTags).map((tag) => tag.toLocaleLowerCase()),
  );
  const fields = {};
  if (changes.description !== undefined) {
    fields.description = String(changes.description ?? "");
  }
  if (changes.location) {
    const { latitude, longitude } = changes.location;
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180
    ) {
      throw new ImmichLookupError("The location's coordinates are not valid.");
    }
    Object.assign(fields, { latitude, longitude });
  }
  const addTagIds = await resolveTagIds(
    settings,
    normalizeTagList(changes.addTags),
    fetchImpl,
  );

  const updateOne = async (assetId) => {
    const current =
      day || removeTags.size
        ? await requestJson(
            settings,
            `/assets/${assetId}`,
            undefined,
            fetchImpl,
          )
        : null;
    const body = {
      ...fields,
      ...(day && getLocalDateTime(current).slice(0, 10) !== day
        ? { dateTimeOriginal: buildDateTime(current, day) }
        : {}),
    };
    if (Object.keys(body).length) {
      await updateAsset(settings, assetId, body, fetchImpl);
    }
    if (addTagIds.length) {
      await requestJson(
        settings,
        "/tags/assets",
        { method: "PUT", body: { assetIds: [assetId], tagIds: addTagIds } },
        fetchImpl,
      );
    }
    for (const tag of current?.tags ?? []) {
      if (removeTags.has(String(tag.value).toLocaleLowerCase())) {
        await requestJson(
          settings,
          `/tags/${requireId(tag.id)}/assets`,
          { method: "DELETE", body: { ids: [assetId] } },
          fetchImpl,
        );
      }
    }
  };

  const results = new Array(assetIds.length);
  let next = 0;
  const work = async () => {
    while (next < assetIds.length) {
      const index = next;
      next += 1;
      const assetId = assetIds[index];
      try {
        await updateOne(assetId);
        results[index] = { assetId, ok: true };
      } catch (error) {
        results[index] = {
          assetId,
          ok: false,
          error:
            error instanceof ImmichLookupError
              ? error.message
              : "Immich could not be updated.",
        };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(updateConcurrency, assetIds.length) }, work),
  );
  return results;
};

const mediaEndpoints = Object.freeze({
  thumbnail: "thumbnail?size=thumbnail",
  preview: "thumbnail?size=preview",
  video: "video/playback",
});

/** Response headers passed on to the browser; everything else Immich sends stays behind. */
const mediaHeaders = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
];

/**
 * Opens a photo's thumbnail or preview, or a video stream, from Immich.
 * @param {Object} settings - The connection.
 * @param {{assetId: string, kind: string, range?: string|null, signal?: AbortSignal}} request - What to open; a
 *   Range header is passed on so videos can seek.
 * @param {typeof fetch} [fetchImpl] - The fetch implementation (replaced in tests).
 * @returns {Promise<{status: number, headers: Record<string, string>, body: ReadableStream|null}>} The media.
 * @throws {ImmichLookupError} If the request is invalid or Immich does not answer with an image or video.
 */
const openImmichMedia = async (
  settings,
  { assetId, kind, range, signal },
  fetchImpl,
) => {
  requireId(assetId);
  if (!Object.hasOwn(mediaEndpoints, kind)) {
    throw new ImmichLookupError("Unknown kind of media.");
  }
  const response = await sendRequest(
    settings,
    `/assets/${assetId}/${mediaEndpoints[kind]}`,
    {
      // Compressed media would no longer match its Content-Length once fetch has unpacked it.
      headers: {
        "Accept-Encoding": "identity",
        ...(range ? { Range: range } : {}),
      },
      signal,
    },
    fetchImpl,
  );
  if (!response.ok && response.status !== 416) {
    throw new ImmichLookupError(await describeFailure(response));
  }
  const contentType = response.headers.get("content-type") ?? "";
  // Only pictures and videos are passed on, never a page or an SVG that could run scripts here.
  if (
    response.ok &&
    (!/^(image|video)\//i.test(contentType) || /svg/i.test(contentType))
  ) {
    await response.body?.cancel();
    throw new ImmichLookupError("Immich did not return an image or video.");
  }
  return {
    status: response.status,
    headers: Object.fromEntries(
      mediaHeaders
        .filter((name) => response.headers.has(name))
        .map((name) => [name, response.headers.get(name)]),
    ),
    body: response.body,
  };
};

export {
  buildDateTime,
  fetchStackIndex,
  getLocalDateTime,
  listImmichPhotos,
  openImmichMedia,
  readImmichMetadata,
  updateImmichPhotos,
};
