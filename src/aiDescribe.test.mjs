import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_SETTINGS_STORAGE_KEY,
  AiDescribeError,
  buildChatRequest,
  buildUserPrompt,
  cleanDescription,
  acceptLocation,
  analyzeImage,
  explainUnreachable,
  listAiModels,
  loadAiSettings,
  matchKnownTags,
  matchLmStudioModel,
  parseAnalysis,
  selectTagsForPrompt,
  normalizeBaseUrl,
  saveAiSettings,
} from "./aiDescribe.ts";

const memoryStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
};

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** A fake model server: routes are "METHOD /path" -> (body) => Response. Records every call. */
const fakeServer = (routes) => {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const route = routes[`${method} ${pathname}`];
    return route ? route(body) : new Response("not found", { status: 404 });
  };
  return { fetchFn, calls };
};

const lmSettings = {
  provider: "lmstudio",
  url: "http://localhost:1234",
  model: "gemma-4-12b",
};
const image = "data:image/jpeg;base64,AAAA";

test("loadAiSettings falls back to defaults and keeps saved values", () => {
  assert.deepEqual(loadAiSettings(memoryStorage()), {
    provider: "lmstudio",
    url: "http://localhost:1234",
    model: "",
  });
  assert.equal(
    loadAiSettings(memoryStorage({ [AI_SETTINGS_STORAGE_KEY]: "{bad" }))
      .provider,
    "lmstudio",
  );
  const storage = memoryStorage();
  saveAiSettings(storage, {
    provider: "ollama",
    url: " http://pc:11434/ ",
    model: " gemma3:12b ",
  });
  assert.deepEqual(loadAiSettings(storage), {
    provider: "ollama",
    url: "http://pc:11434/",
    model: "gemma3:12b",
  });
  // A provider without a URL gets that provider's default URL.
  const ollamaOnly = memoryStorage({
    [AI_SETTINGS_STORAGE_KEY]: JSON.stringify({ provider: "ollama" }),
  });
  assert.equal(loadAiSettings(ollamaOnly).url, "http://localhost:11434");
});

test("normalizeBaseUrl strips slashes and /v1", () => {
  assert.equal(normalizeBaseUrl("http://a:1234/"), "http://a:1234");
  assert.equal(normalizeBaseUrl("http://a:1234/v1/"), "http://a:1234");
  assert.equal(normalizeBaseUrl(" http://a:1234/V1 "), "http://a:1234");
});

test("cleanDescription removes reasoning, labels and quotes", () => {
  assert.equal(
    cleanDescription('<think>hmm</think>\n"A dog on a beach."'),
    "A dog on a beach.",
  );
  assert.equal(
    cleanDescription("Description: \u201cTwo kids.\u201d"),
    "Two kids.",
  );
  assert.equal(cleanDescription("half thought</think> A cat."), "A cat.");
  assert.equal(cleanDescription("  A  red\n car. "), "A red car.");
});

test("buildUserPrompt adds existing description, back-of-photo notes and tags", () => {
  assert.equal(buildUserPrompt("  ", false), "Describe this photo.");
  assert.match(
    buildUserPrompt("Grandma in Paris", false),
    /Grandma in Paris.*improved description/s,
  );
  assert.match(buildUserPrompt(null, true), /back of the printed photo/);
  // A description request never carries the tag list.
  assert.doesNotMatch(
    buildUserPrompt(null, false, ["Beach"], "description"),
    /Allowed tags/,
  );

  assert.match(
    buildUserPrompt(null, false, [], "suggestions"),
    /empty tags array/,
  );
  const suggestions = buildUserPrompt(
    "Grandma in Paris",
    false,
    ["Beach", "Pets/Dog"],
    "suggestions",
  );
  assert.match(suggestions, /^Suggest tags and a location/);
  assert.match(suggestions, /Grandma in Paris/);
  assert.doesNotMatch(suggestions, /improved description/);
  assert.match(
    suggestions,
    /Allowed tags \(one per line\):\nBeach\nPets\/Dog$/,
  );
});

test("buildChatRequest sends every image after the prompt", () => {
  const request = buildChatRequest("m", [image, image], {
    existing: "Old text",
  });
  const content = request.messages[1].content;
  assert.equal(request.model, "m");
  assert.equal(content.length, 3);
  assert.match(content[0].text, /Old text/);
  assert.match(content[0].text, /second image/);
  assert.deepEqual(content[1], {
    type: "image_url",
    image_url: { url: image },
  });
  assert.equal(request.response_format.type, "json_schema");
  assert.equal(
    buildChatRequest("m", [image], { structured: false }).response_format,
    undefined,
  );
});

test("selectTagsForPrompt skips chosen tags, duplicates, and stops at the budget", () => {
  assert.deepEqual(
    selectTagsForPrompt(["Beach", "beach", "Family", "Pets/Dog"], ["family"]),
    ["Beach", "Pets/Dog"],
  );
  assert.deepEqual(selectTagsForPrompt(["aaaa", "bbbb", "cc"], [], 10), [
    "aaaa",
    "bbbb",
  ]);
});

test("matchKnownTags only returns existing tags", () => {
  const known = ["Beach", "Pets/Dog", "People/Anna", "Family/Anna"];
  assert.deepEqual(
    matchKnownTags(
      ["beach", "Dog", "Sunset", "Anna", 7, "BEACH", "pets/dog"],
      known,
    ),
    // "Anna" is ambiguous (two paths end in it), "Sunset" does not exist.
    ["Beach", "Pets/Dog"],
  );
  assert.deepEqual(matchKnownTags(["Beach"], known, ["beach"]), []);
  assert.deepEqual(matchKnownTags("Beach", known), []);
});

test("acceptLocation needs high confidence and evidence", () => {
  const place = {
    name: "Eiffel Tower, Paris, France",
    confidence: "high",
    evidence: "The Eiffel Tower is in view",
  };
  assert.deepEqual(acceptLocation(place), {
    name: "Eiffel Tower, Paris, France",
    evidence: "The Eiffel Tower is in view",
  });
  assert.equal(acceptLocation({ ...place, confidence: "medium" }), null);
  assert.equal(acceptLocation({ ...place, evidence: " " }), null);
  assert.equal(acceptLocation(null), null);
});

test("parseAnalysis reads JSON, even wrapped, and falls back to plain text", () => {
  const reply = `<think>x</think>\n\`\`\`json\n${JSON.stringify({
    description: "Two kids on a beach.",
    tags: ["Beach", "Invented"],
    location: { name: "Brighton", confidence: "low", evidence: "sand" },
  })}\n\`\`\``;
  assert.deepEqual(parseAnalysis(reply, ["Beach"]), {
    description: "Two kids on a beach.",
    tags: [],
    location: null,
  });
  assert.deepEqual(parseAnalysis(reply, ["Beach"], [], "suggestions"), {
    description: "",
    tags: ["Beach"],
    location: null,
  });
  assert.deepEqual(parseAnalysis('"Just text."', ["Beach"]), {
    description: "Just text.",
    tags: [],
    location: null,
  });
  assert.deepEqual(parseAnalysis("Just text.", ["Beach"], [], "suggestions"), {
    description: "",
    tags: [],
    location: null,
  });
});

test("matchLmStudioModel accepts keys, instance ids and short names", () => {
  const models = [
    { key: "google/gemma-4-12b", loaded_instances: [] },
    { key: "qwen/qwen3-vl-8b", loaded_instances: [{ id: "qwen-a" }] },
  ];
  assert.equal(matchLmStudioModel(models, "google/gemma-4-12b"), models[0]);
  assert.equal(matchLmStudioModel(models, "gemma-4-12b"), models[0]);
  assert.equal(matchLmStudioModel(models, "qwen-a"), models[1]);
  assert.equal(matchLmStudioModel(models, "nope"), null);
});

test("analyzeImage loads an unloaded LM Studio model, then suggests tags and a place", async () => {
  let loaded = false;
  const server = fakeServer({
    "GET /api/v1/models": () =>
      jsonResponse({
        models: [
          {
            type: "llm",
            key: "google/gemma-4-12b",
            loaded_instances: loaded ? [{ id: "google/gemma-4-12b" }] : [],
            capabilities: { vision: true },
          },
        ],
      }),
    "POST /api/v1/models/load": (body) => {
      loaded = true;
      return jsonResponse({ instance_id: body.model, status: "loaded" });
    },
    "POST /v1/chat/completions": () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                tags: ["Pets/Dog", "Beach", "Ocean"],
                location: {
                  name: "Cannon Beach, Oregon, USA",
                  confidence: "high",
                  evidence: "Haystack Rock is visible",
                },
              }),
            },
          },
        ],
      }),
  });
  const statuses = [];
  const analysis = await analyzeImage({
    settings: lmSettings,
    task: "suggestions",
    imageDataUrls: [image],
    existingDescription: "Rex at the coast",
    knownTags: ["Beach", "Pets/Dog", "Family"],
    selectedTags: ["Beach"],
    fetchFn: server.fetchFn,
    pageOrigin: "https://photos.example.com",
    onStatus: (status) => statuses.push(status),
  });
  assert.deepEqual(analysis, {
    description: "",
    tags: ["Pets/Dog"],
    location: {
      name: "Cannon Beach, Oregon, USA",
      evidence: "Haystack Rock is visible",
    },
  });
  const load = server.calls.find((c) => c.url.endsWith("/load"));
  assert.deepEqual(load.body, {
    model: "google/gemma-4-12b",
    context_length: 8192,
  });
  const chat = server.calls.at(-1);
  assert.equal(chat.body.model, "google/gemma-4-12b");
  assert.match(chat.body.messages[1].content[0].text, /Rex at the coast/);
  // The tag already on the photo is not offered to the model.
  assert.match(chat.body.messages[1].content[0].text, /:\nPets\/Dog\nFamily$/);
  assert.equal(chat.body.response_format.json_schema.name, "photo_tags");
  assert.match(chat.body.messages[0].content, /tags: up to 8 tags/);
  assert.equal(statuses.length, 2);

  // Already loaded: no second load request. A description request sends no tag list and ignores tags in
  // the reply.
  const described = await analyzeImage({
    settings: lmSettings,
    imageDataUrls: [image],
    knownTags: ["Beach", "Pets/Dog"],
    fetchFn: server.fetchFn,
  });
  assert.equal(server.calls.filter((c) => c.url.endsWith("/load")).length, 1);
  const describeCall = server.calls.at(-1);
  assert.doesNotMatch(
    describeCall.body.messages[1].content[0].text,
    /Allowed tags/,
  );
  assert.equal(
    describeCall.body.response_format.json_schema.name,
    "photo_description",
  );
  // The fake reply has no "description", so the raw reply text is used as the description.
  assert.deepEqual(described.tags, []);
});

test("analyzeImage works with older LM Studio and with Ollama", async () => {
  const server = fakeServer({
    "POST /v1/chat/completions": () =>
      jsonResponse({ choices: [{ message: { content: "A cat." } }] }),
  });
  // No /api/v1/models (404): the configured model name is used as-is. A plain-text reply is the description.
  assert.deepEqual(
    await analyzeImage({
      settings: lmSettings,
      imageDataUrls: [image],
      fetchFn: server.fetchFn,
    }),
    { description: "A cat.", tags: [], location: null },
  );
  assert.equal(server.calls.at(-1).body.model, "gemma-4-12b");

  const ollama = fakeServer({
    "POST /v1/chat/completions": () =>
      jsonResponse({ choices: [{ message: { content: "A cat." } }] }),
  });
  await analyzeImage({
    settings: {
      provider: "ollama",
      url: "http://localhost:11434/v1",
      model: "gemma3:12b",
    },
    imageDataUrls: [image],
    fetchFn: ollama.fetchFn,
  });
  assert.deepEqual(
    ollama.calls.map((c) => c.url),
    ["http://localhost:11434/v1/chat/completions"],
  );
});

test("analyzeImage retries without structured output when the server rejects it", async () => {
  const server = fakeServer({
    "POST /v1/chat/completions": (body) =>
      body.response_format
        ? jsonResponse({ error: "response_format is not supported" }, 400)
        : jsonResponse({
            choices: [
              {
                message: {
                  content: '{"description":"A cat.","tags":[],"location":null}',
                },
              },
            ],
          }),
  });
  const analysis = await analyzeImage({
    settings: { provider: "ollama", url: "http://localhost:11434", model: "m" },
    imageDataUrls: [image],
    fetchFn: server.fetchFn,
  });
  assert.equal(analysis.description, "A cat.");
  assert.equal(server.calls.length, 2);
});

test("analyzeImage reports readable errors", async () => {
  await assert.rejects(
    analyzeImage({
      settings: { ...lmSettings, model: "" },
      imageDataUrls: [image],
    }),
    /AI settings/,
  );

  const unknownModel = fakeServer({
    "GET /api/v1/models": () =>
      jsonResponse({
        models: [{ type: "llm", key: "a/b", loaded_instances: [] }],
      }),
  });
  await assert.rejects(
    analyzeImage({
      settings: lmSettings,
      imageDataUrls: [image],
      fetchFn: unknownModel.fetchFn,
    }),
    (error) =>
      error instanceof AiDescribeError &&
      /no downloaded model matching "gemma-4-12b"\. Available models: a\/b/.test(
        error.message,
      ),
  );

  const notLoaded = fakeServer({
    "POST /v1/chat/completions": () =>
      jsonResponse({ error: "No models loaded. Please load a model." }, 400),
  });
  await assert.rejects(
    analyzeImage({
      settings: lmSettings,
      imageDataUrls: [image],
      fetchFn: notLoaded.fetchFn,
    }),
    /No models loaded.*Just-in-Time/,
  );

  const offline = async () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(
    analyzeImage({
      settings: lmSettings,
      imageDataUrls: [image],
      fetchFn: offline,
      pageOrigin: "https://photos.example.com",
    }),
    /Could not reach LM Studio.*Enable CORS/,
  );
});

test("explainUnreachable flags HTTPS pages calling plain-HTTP network addresses", () => {
  const lan = { ...lmSettings, url: "http://192.168.1.5:1234" };
  assert.match(
    explainUnreachable(lan, "https://photos.example.com"),
    /does not let|do not let HTTPS/,
  );
  assert.match(
    explainUnreachable(lan, "http://192.168.1.2:8080"),
    /Could not reach/,
  );
  assert.match(
    explainUnreachable(
      { provider: "ollama", url: "http://localhost:11434", model: "x" },
      "https://photos.example.com",
    ),
    /OLLAMA_ORIGINS environment variable to https:\/\/photos\.example\.com/,
  );
  assert.match(
    explainUnreachable({ ...lmSettings, url: "not a url" }, null),
    /not a valid URL/,
  );
});

test("listAiModels returns sorted model ids", async () => {
  const server = fakeServer({
    "GET /v1/models": () =>
      jsonResponse({ data: [{ id: "b" }, { id: "a" }, { nope: 1 }] }),
  });
  assert.deepEqual(await listAiModels(lmSettings, server.fetchFn, null), [
    "a",
    "b",
  ]);
});
