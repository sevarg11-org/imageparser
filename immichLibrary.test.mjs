import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDateTime,
  getLocalDateTime,
  listImmichPhotos,
  openImmichMedia,
  readImmichMetadata,
  updateImmichPhotos,
} from "./immichLibrary.js";

const uuid = (number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const settings = {
  serverUrl: "http://immich.test/",
  userApiKey: "secret-key",
};

const asset = (number, fields = {}) => ({
  id: uuid(number),
  ownerId: "me",
  type: "IMAGE",
  originalFileName: `img${number}.jpg`,
  fileCreatedAt: `2020-01-${String(number).padStart(2, "0")}T10:00:00.000Z`,
  localDateTime: `2020-01-${String(number).padStart(2, "0")}T10:00:00.000Z`,
  thumbhash: `hash${number}`,
  visibility: "timeline",
  ...fields,
});

/** Answers "METHOD /path" with a value, a Response, or a function of the request. */
const fakeImmich = (routes) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const endpoint = String(url).replace("http://immich.test/api", "");
    const call = {
      route: `${init.method} ${endpoint}`,
      headers: init.headers,
      redirect: init.redirect,
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[call.route];
    if (route === undefined) {
      return Response.json(
        { message: `Cannot ${call.route}` },
        { status: 404 },
      );
    }
    const answer = typeof route === "function" ? route(call) : route;
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return { fetchImpl, calls };
};

const searchResult = (items, nextPage = null) => ({
  assets: { items, nextPage },
});

test("listImmichPhotos groups a stack with its main photo first and its scanned back second", async () => {
  const front = asset(1, { originalFileName: "scan_a.jpg" });
  const back = asset(2, { originalFileName: "scan_b.jpg" });
  const extra = asset(3, { originalFileName: "another.jpg" });
  const single = asset(4);
  const { fetchImpl, calls } = fakeImmich({
    "GET /users/me": { id: "me" },
    "GET /stacks": [
      { id: uuid(90), primaryAssetId: front.id, assets: [extra, back, front] },
    ],
    "POST /search/metadata": searchResult([back, single, front, extra]),
  });

  const { photos, nextCursor, warning } = await listImmichPhotos(
    settings,
    { albumId: uuid(50) },
    { fetchImpl },
  );

  assert.equal(photos.length, 2);
  assert.equal(photos[0].frontPath, `immich:${front.id}`);
  assert.equal(photos[0].backPath, `immich:${back.id}`);
  assert.equal(photos[0].isBackLinked, true);
  assert.deepEqual(
    photos[0].stackedPhotos.map(({ label }) => label),
    ["another.jpg"],
  );
  assert.equal(photos[1].backPath, null);
  assert.equal(photos[1].sidecarDate, "2020-01-04");
  assert.equal(nextCursor, null);
  assert.equal(warning, "");
  const search = calls.find(({ route }) => route.includes("search"));
  assert.deepEqual(search.body.albumIds, [uuid(50)]);
  assert.ok(calls.every(({ redirect }) => redirect === "manual"));
});

test("listImmichPhotos shows an ordinary stacked photo second without linking it", async () => {
  const front = asset(1);
  const { fetchImpl } = fakeImmich({
    "GET /users/me": { id: "me" },
    "GET /stacks": [
      { id: uuid(90), primaryAssetId: front.id, assets: [front, asset(2)] },
    ],
    "POST /search/metadata": searchResult([front]),
  });
  const { photos } = await listImmichPhotos(settings, {}, { fetchImpl });
  assert.equal(photos[0].backPath, `immich:${uuid(2)}`);
  assert.equal(photos[0].isBackLinked, false);
});

test("listImmichPhotos marks other people's photos read-only and hides live photo videos", async () => {
  const { fetchImpl } = fakeImmich({
    "GET /users/me": { id: "me" },
    "GET /stacks": [],
    "POST /search/metadata": searchResult([
      asset(1, { ownerId: "you", livePhotoVideoId: uuid(2) }),
      asset(2, { type: "VIDEO", visibility: "hidden" }),
      asset(3, { type: "VIDEO", duration: "0:01:05.500000" }),
      asset(4, { type: "VIDEO", duration: 2500 }),
    ]),
  });
  const { photos } = await listImmichPhotos(settings, {}, { fetchImpl });
  assert.deepEqual(
    photos.map(({ isReadOnly, durationSeconds }) => [
      isReadOnly,
      durationSeconds,
    ]),
    [
      [true, null],
      [false, 65.5],
      [false, 2.5],
    ],
  );
  assert.equal(photos[0].liveVideoPath, `immich:${uuid(2)}`);
});

test("listImmichPhotos keeps working, with a warning, when the key cannot read stacks", async () => {
  const { fetchImpl } = fakeImmich({
    "GET /users/me": { id: "me" },
    "GET /stacks": () =>
      Response.json(
        { message: "Missing required permission: stack.read" },
        { status: 403 },
      ),
    "POST /search/metadata": searchResult([asset(1)]),
  });
  const { photos, warning } = await listImmichPhotos(
    settings,
    {},
    { fetchImpl },
  );
  assert.equal(photos.length, 1);
  assert.match(warning, /stack\.read/);
});

test("changing dates between pages does not make listImmichPhotos skip photos", async () => {
  // A small Immich: sorted by date, with inclusive bounds and numbered pages of two.
  const library = [1, 2, 3, 4, 5, 6, 7].map((number) => asset(number));
  // Three photos share one date, so a page boundary falls inside the run.
  for (const index of [2, 3, 4]) {
    library[index].fileCreatedAt = "2020-01-04T10:00:00.000Z";
  }
  const { fetchImpl } = fakeImmich({
    "GET /users/me": { id: "me" },
    "GET /stacks": [],
    "POST /search/metadata": ({ body }) => {
      const matches = library
        .filter(
          ({ fileCreatedAt }) =>
            !body.takenBefore || fileCreatedAt <= body.takenBefore,
        )
        .sort((left, right) =>
          right.fileCreatedAt.localeCompare(left.fileCreatedAt),
        );
      const start = (body.page - 1) * 2;
      return searchResult(
        matches.slice(start, start + 2),
        matches.length > start + 2 ? String(body.page + 1) : null,
      );
    },
  });

  const seen = new Set();
  let cursor = null;
  let pages = 0;
  do {
    const page = await listImmichPhotos(settings, { cursor }, { fetchImpl });
    page.photos.forEach(({ id }) => seen.add(id));
    // The user moves every photo of the first page far back in time.
    if (pages === 0) {
      library[6].fileCreatedAt = "1980-01-01T10:00:00.000Z";
      library[5].fileCreatedAt = "1980-01-02T10:00:00.000Z";
    }
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor && pages < 20);

  assert.equal(seen.size, 7);
  assert.ok(pages < 20);
});

test("getLocalDateTime prefers the EXIF date in the photo's time zone", () => {
  const read = (dateTimeOriginal, timeZone) =>
    getLocalDateTime({
      exifInfo: { dateTimeOriginal, timeZone },
      localDateTime: "1999-01-01T00:00:00.000Z",
    });
  const taken = "2020-07-01T23:30:00.000Z";
  assert.equal(read(taken, "Europe/Berlin"), "2020-07-02T01:30:00.000");
  assert.equal(read(taken, "UTC-5"), "2020-07-01T18:30:00.000");
  assert.equal(read(taken, "UTC+05:30"), "2020-07-02T05:00:00.000");
  assert.equal(read(taken, null), "2020-07-01T23:30:00.000");
  assert.equal(read(null, null), "1999-01-01T00:00:00.000");
});

test("buildDateTime keeps the time of day and uses the offset of the new day", () => {
  const summer = {
    exifInfo: {
      dateTimeOriginal: "2020-07-01T10:15:30.000Z",
      timeZone: "Europe/Berlin",
    },
  };
  assert.equal(
    buildDateTime(summer, "2021-01-05"),
    "2021-01-05T12:15:30.000+01:00",
  );
  assert.equal(
    buildDateTime(summer, "2021-08-05"),
    "2021-08-05T12:15:30.000+02:00",
  );
});

test("readImmichMetadata returns the details the editor shows", async () => {
  const { fetchImpl } = fakeImmich({
    [`GET /assets/${uuid(1)}`]: asset(1, {
      tags: [{ id: uuid(70), value: "Places/Paris" }],
      exifInfo: {
        description: "A tower",
        dateTimeOriginal: "2019-05-06T07:08:09.000Z",
        latitude: 48.85,
        longitude: 2.29,
        city: "Paris",
        state: "Paris",
        country: "France",
      },
    }),
  });
  assert.deepEqual(await readImmichMetadata(settings, uuid(1), fetchImpl), {
    date: "2019-05-06T07:08:09",
    description: "A tower",
    tags: ["Places/Paris"],
    location: { latitude: 48.85, longitude: 2.29, name: "Paris, France" },
    rotation: 0,
    hasSidecar: true,
  });
});

test("updateImmichPhotos writes only the given fields and reuses existing tags", async () => {
  const id = uuid(1);
  const { fetchImpl, calls } = fakeImmich({
    [`GET /assets/${id}`]: asset(1, {
      tags: [
        { id: uuid(71), value: "Old" },
        { id: uuid(72), value: "Keep" },
      ],
    }),
    [`PUT /assets/${id}`]: {},
    "GET /tags": [{ id: uuid(70), value: "Beach" }],
    "PUT /tags": [{ id: uuid(73), value: "New" }],
    "PUT /tags/assets": { count: 2 },
    [`DELETE /tags/${uuid(71)}/assets`]: [{ id, success: true }],
  });
  const results = await updateImmichPhotos(
    settings,
    {
      assetIds: [id],
      changes: {
        date: "1985-06-07",
        addTags: ["beach", "New"],
        removeTags: ["old"],
      },
    },
    fetchImpl,
  );
  assert.deepEqual(results, [{ assetId: id, ok: true }]);
  const bodyOf = (route) => calls.find((call) => call.route === route)?.body;
  assert.deepEqual(bodyOf(`PUT /assets/${id}`), {
    dateTimeOriginal: "1985-06-07T10:00:00.000+00:00",
  });
  assert.deepEqual(bodyOf("PUT /tags"), { tags: ["New"] });
  assert.deepEqual(bodyOf("PUT /tags/assets"), {
    assetIds: [id],
    tagIds: [uuid(70), uuid(73)],
  });
  assert.equal(calls.filter(({ route }) => /^DELETE/.test(route)).length, 1);
});

test("updateImmichPhotos falls back to PATCH for Immich 4 and remembers it", async () => {
  const id = uuid(1);
  const { fetchImpl, calls } = fakeImmich({ [`PATCH /assets/${id}`]: {} });
  const request = { assetIds: [id], changes: { description: "New" } };
  assert.equal(
    (await updateImmichPhotos(settings, request, fetchImpl))[0].ok,
    true,
  );
  await updateImmichPhotos(settings, request, fetchImpl);
  assert.deepEqual(
    calls.map(({ route }) => route.split(" ")[0]),
    ["PUT", "PATCH", "PATCH"],
  );
});

test("updateImmichPhotos reports one photo's failure without stopping the others", async () => {
  const other = { serverUrl: "http://immich.test", userApiKey: "k" };
  const { fetchImpl } = fakeImmich({
    [`PATCH /assets/${uuid(1)}`]: () =>
      Response.json({ message: "No asset.update access" }, { status: 400 }),
    [`PATCH /assets/${uuid(2)}`]: {},
  });
  const results = await updateImmichPhotos(
    other,
    { assetIds: [uuid(1), uuid(2)], changes: { description: "x" } },
    fetchImpl,
  );
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /asset\.update/);
  assert.equal(results[1].ok, true);
});

test("updateImmichPhotos rejects bad requests before contacting Immich", async () => {
  const { fetchImpl, calls } = fakeImmich({});
  const reject = (request, message) =>
    assert.rejects(updateImmichPhotos(settings, request, fetchImpl), message);
  await reject({ assetIds: [], changes: {} }, /Choose between/);
  await reject({ assetIds: ["../users"], changes: {} }, /valid Immich photo/);
  await reject(
    { assetIds: [uuid(1)], changes: { date: "2021-02-30" } },
    /valid date/,
  );
  await reject(
    {
      assetIds: [uuid(1)],
      changes: { location: { latitude: 91, longitude: 0 } },
    },
    /coordinates/,
  );
  assert.equal(calls.length, 0);
});

test("openImmichMedia passes ranges on and refuses anything but pictures and videos", async () => {
  const id = uuid(1);
  const media = (contentType, init = {}) =>
    new Response("data", {
      ...init,
      headers: { "Content-Type": contentType, "Set-Cookie": "a=b" },
    });
  const { fetchImpl, calls } = fakeImmich({
    [`GET /assets/${id}/video/playback`]: () =>
      media("video/mp4", { status: 206 }),
    [`GET /assets/${id}/thumbnail?size=preview`]: () => media("text/html"),
    [`GET /assets/${id}/thumbnail?size=thumbnail`]: () =>
      media("image/svg+xml"),
  });
  const open = (kind, range) =>
    openImmichMedia(settings, { assetId: id, kind, range }, fetchImpl);
  const video = await open("video", "bytes=0-3");
  assert.equal(video.status, 206);
  assert.deepEqual(video.headers, { "content-type": "video/mp4" });
  assert.equal(calls[0].headers.Range, "bytes=0-3");
  await assert.rejects(open("preview"), /image or video/);
  await assert.rejects(open("thumbnail"), /image or video/);
  await assert.rejects(open("original"), /Unknown kind/);
});

test("a redirect is refused, so the API key never reaches another address", async () => {
  const fetchImpl = async () =>
    new Response(null, {
      status: 302,
      headers: { Location: "https://elsewhere.test" },
    });
  await assert.rejects(
    readImmichMetadata(settings, uuid(1), fetchImpl),
    /redirects/,
  );
});
