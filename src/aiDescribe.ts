/**
 * AI-generated image descriptions, tag suggestions and place suggestions that run entirely in the browser.
 *
 * The page calls the user's own vision model server (Ollama or LM Studio, usually on their computer) directly,
 * so images and the server address never pass through the Image Parser server. Both servers speak the
 * OpenAI-compatible `POST /v1/chat/completions`, so one request shape serves both. LM Studio 0.4.0+ can also
 * load a model on request (`POST /api/v1/models/load`), which is used when the chosen model is not loaded yet.
 */

export type AiProvider = "lmstudio" | "ollama";

export type AiSettings = {
  provider: AiProvider;
  /** Base URL of the model server, e.g. http://localhost:1234. */
  url: string;
  /** Model name or LM Studio model key, e.g. qwen/qwen3-vl-8b or gemma3:12b. */
  model: string;
};

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export const DEFAULT_AI_URLS: Record<AiProvider, string> = {
  lmstudio: "http://localhost:1234",
  ollama: "http://localhost:11434",
};

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  lmstudio: "LM Studio",
  ollama: "Ollama",
};

export const AI_SETTINGS_STORAGE_KEY = "imageparser.aiDescriptionSettings";

/** Local models can take minutes on the first image, while they warm up. */
export const AI_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const MODEL_LOAD_TIMEOUT_MS = 10 * 60 * 1000;
const QUICK_REQUEST_TIMEOUT_MS = 15 * 1000;
/** Context window requested when LM Studio loads the model: room for the images, tag list and reply. */
const AI_CONTEXT_LENGTH = 8192;

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: "lmstudio",
  url: DEFAULT_AI_URLS.lmstudio,
  model: "",
};

/**
 * What one request asks for: the description alone, or tag and location suggestions alone (which leave the
 * description untouched). Keeping them apart lets the user run either, and keeps each request small.
 */
export type AiTask = "description" | "suggestions";

const SYSTEM_PROMPTS: Record<AiTask, string> = {
  description:
    "You write descriptions for a personal photo library. Reply with one JSON object and nothing else:\n" +
    '{"description": string}\n\n' +
    "description: the visible content of the photo in 1-3 concise, factual sentences: the main subjects, " +
    "what they are doing, the setting, and notable details. Do not speculate about things you cannot see, " +
    "and do not start with phrases like 'This image shows'.",
  suggestions:
    "You tag photos for a personal photo library. Reply with one JSON object and nothing else:\n" +
    '{"tags": string[], "location": null | {"name": string, "confidence": "high" | "medium" | "low", ' +
    '"evidence": string}}\n\n' +
    "tags: up to 8 tags copied exactly from the list of allowed tags, and only tags the photo (or the notes " +
    "and description you are given) clearly supports. Never invent tags. Use [] when none fit or no list " +
    "is given.\n" +
    "location: the specific place the photo was taken (landmark, venue, town or city, with its country), " +
    "only when it can be identified: a recognizable landmark, readable signs or text, or a place named in " +
    "the notes or description. evidence says what identifies it. Use null when the place cannot be " +
    "identified; a guess from general scenery (a beach, a forest, a city street) is not a location.",
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const isProvider = (value: unknown): value is AiProvider =>
  value === "lmstudio" || value === "ollama";

/** Reads the saved settings, falling back to defaults for anything missing or malformed. */
export const loadAiSettings = (storage: StorageLike | null): AiSettings => {
  try {
    const raw = storage?.getItem(AI_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_AI_SETTINGS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_AI_SETTINGS };
    }
    const record = parsed as Record<string, unknown>;
    const provider = isProvider(record.provider)
      ? record.provider
      : DEFAULT_AI_SETTINGS.provider;
    return {
      provider,
      url:
        typeof record.url === "string" && record.url.trim()
          ? record.url.trim()
          : DEFAULT_AI_URLS[provider],
      model: typeof record.model === "string" ? record.model.trim() : "",
    };
  } catch {
    return { ...DEFAULT_AI_SETTINGS };
  }
};

export const saveAiSettings = (
  storage: StorageLike | null,
  settings: AiSettings,
): void => {
  storage?.setItem(
    AI_SETTINGS_STORAGE_KEY,
    JSON.stringify({
      provider: settings.provider,
      url: settings.url.trim(),
      model: settings.model.trim(),
    }),
  );
};

export const isAiConfigured = (settings: AiSettings): boolean =>
  Boolean(settings.url.trim() && settings.model.trim());

/** Strips trailing slashes and a trailing /v1 so endpoint paths can be appended. */
export const normalizeBaseUrl = (url: string): string => {
  let base = url.trim().replace(/\/+$/, "");
  if (base.toLowerCase().endsWith("/v1")) {
    base = base.slice(0, -3).replace(/\/+$/, "");
  }
  return base;
};

export const buildUserPrompt = (
  existing: string | null | undefined,
  hasBackImage: boolean,
  allowedTags: string[] = [],
  task: AiTask = "description",
): string => {
  let text =
    task === "description"
      ? "Describe this photo."
      : "Suggest tags and a location for this photo.";
  if (hasBackImage) {
    text +=
      " The first image is the front of the photo. The second image is the back of the printed photo; " +
      "use any handwritten or printed notes on it (names, places, dates) as context about the front.";
  }
  const trimmed = existing?.trim();
  if (trimmed) {
    text +=
      `\n\nThe owner's existing description is: \u00ab${trimmed}\u00bb\n` +
      "Treat it as accurate context (names of people, places, events, dates) that may not be visible in " +
      "the image" +
      (task === "description"
        ? ", and include its facts in an improved description."
        : ".");
  }
  if (task === "suggestions") {
    text += allowedTags.length
      ? `\n\nAllowed tags (one per line):\n${allowedTags.join("\n")}`
      : "\n\nNo tag list is available, so return an empty tags array.";
  }
  return text;
};

/** Keeps the tag list in the prompt small enough for a local model's context window. */
export const AI_TAG_PROMPT_MAX_CHARS = 4000;

/**
 * Picks the known tags to offer the model: tags not already on the photo, in their given order (Immich tags
 * first), until the character budget is used up.
 */
export const selectTagsForPrompt = (
  knownTags: string[],
  selectedTags: string[] = [],
  maxChars = AI_TAG_PROMPT_MAX_CHARS,
): string[] => {
  const selected = new Set(selectedTags.map((tag) => tag.toLocaleLowerCase()));
  const seen = new Set<string>();
  const result: string[] = [];
  let used = 0;
  for (const value of knownTags) {
    const tag = value.trim();
    const key = tag.toLocaleLowerCase();
    if (!tag || selected.has(key) || seen.has(key)) {
      continue;
    }
    if (used + tag.length + 1 > maxChars) {
      break;
    }
    seen.add(key);
    result.push(tag);
    used += tag.length + 1;
  }
  return result;
};

/**
 * Maps the model's tags onto known tags, so a suggestion never creates a new tag. A tag matches a known tag's
 * full path, or (when only one known tag has it) its last segment, so "Dog" finds "Pets/Dog". Tags already on
 * the photo and anything unknown are dropped.
 */
export const matchKnownTags = (
  suggested: unknown,
  knownTags: string[],
  selectedTags: string[] = [],
): string[] => {
  if (!Array.isArray(suggested)) {
    return [];
  }
  const selected = new Set(selectedTags.map((tag) => tag.toLocaleLowerCase()));
  const byPath = new Map<string, string>();
  const bySegment = new Map<string, string[]>();
  for (const tag of knownTags) {
    const trimmed = tag.trim();
    if (!trimmed) {
      continue;
    }
    byPath.set(trimmed.toLocaleLowerCase(), trimmed);
    const segment = trimmed.split("/").pop()?.trim().toLocaleLowerCase() ?? "";
    bySegment.set(segment, [...(bySegment.get(segment) ?? []), trimmed]);
  }
  const result: string[] = [];
  for (const value of suggested) {
    if (typeof value !== "string") {
      continue;
    }
    const wanted = value.trim().toLocaleLowerCase();
    const segmentMatches = bySegment.get(wanted) ?? [];
    const match =
      byPath.get(wanted) ??
      (segmentMatches.length === 1 ? segmentMatches[0] : undefined);
    if (
      match &&
      !selected.has(match.toLocaleLowerCase()) &&
      !result.includes(match)
    ) {
      result.push(match);
    }
  }
  return result;
};

/** A place the model identified with high confidence, and why. */
export type AiLocationSuggestion = { name: string; evidence: string };

/**
 * Accepts the model's location only when it is confident and says what identifies the place. Medium and low
 * confidence answers, and answers without evidence, are dropped rather than shown as suggestions.
 */
export const acceptLocation = (value: unknown): AiLocationSuggestion | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const evidence =
    typeof record.evidence === "string" ? record.evidence.trim() : "";
  const confidence =
    typeof record.confidence === "string"
      ? record.confidence.trim().toLowerCase()
      : "";
  if (!name || !evidence || confidence !== "high") {
    return null;
  }
  return { name, evidence };
};

export type AiAnalysis = {
  /** The new description; empty for a suggestions request. */
  description: string;
  /** Known tags only, never on the photo already. */
  tags: string[];
  location: AiLocationSuggestion | null;
};

/** Finds the JSON object in a reply that may wrap it in reasoning, a code fence or prose. */
const extractJsonObject = (text: string): Record<string, unknown> | null => {
  const withoutThinking = text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^[\s\S]*<\/think>/i, "");
  const start = withoutThinking.indexOf("{");
  const end = withoutThinking.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(withoutThinking.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/**
 * Reads the model's reply for the task. For a description, a reply that is not the requested JSON is used as
 * plain text; for suggestions, it yields none.
 */
export const parseAnalysis = (
  content: string,
  knownTags: string[],
  selectedTags: string[] = [],
  task: AiTask = "description",
): AiAnalysis => {
  const json = extractJsonObject(content);
  if (task === "description") {
    return {
      description: cleanDescription(
        json && typeof json.description === "string"
          ? json.description
          : content,
      ),
      tags: [],
      location: null,
    };
  }
  return {
    description: "",
    tags: json ? matchKnownTags(json.tags, knownTags, selectedTags) : [],
    location: json ? acceptLocation(json.location) : null,
  };
};

const QUOTE_PAIRS: [string, string][] = [
  ['"', '"'],
  ["'", "'"],
  ["\u201c", "\u201d"],
  ["\u00ab", "\u00bb"],
  ["`", "`"],
];

/** Removes reasoning blocks, labels, wrapping quotes and extra whitespace from a model reply. */
export const cleanDescription = (text: string): string => {
  let result = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const closeIndex = result.toLowerCase().lastIndexOf("</think>");
  if (closeIndex >= 0) {
    result = result.slice(closeIndex + "</think>".length);
  }
  result = result
    .trim()
    .replace(/^(description|caption)\s*:\s*/i, "")
    .trim();
  let changed = true;
  while (changed && result.length >= 2) {
    changed = false;
    for (const [open, close] of QUOTE_PAIRS) {
      if (result.startsWith(open) && result.endsWith(close)) {
        result = result.slice(open.length, -close.length).trim();
        changed = true;
      }
    }
  }
  return result.replace(/\s+/g, " ").trim();
};

export type LmStudioModel = {
  type?: string;
  key?: string;
  loaded_instances?: { id?: string }[];
  capabilities?: { vision?: boolean };
};

/**
 * Finds the LM Studio model for a user-given name: an exact key, a loaded instance id, or the key without its
 * publisher prefix (so "qwen3-vl-8b" finds "qwen/qwen3-vl-8b") when that is unambiguous.
 */
export const matchLmStudioModel = (
  models: LmStudioModel[],
  name: string,
): LmStudioModel | null => {
  const wanted = name.trim().toLowerCase();
  if (!wanted) {
    return null;
  }
  for (const model of models) {
    const key = (model.key ?? "").toLowerCase();
    const ids = (model.loaded_instances ?? []).map((instance) =>
      (instance.id ?? "").toLowerCase(),
    );
    if (key === wanted || ids.includes(wanted)) {
      return model;
    }
  }
  const shortName = wanted.split("/").pop();
  const loose = models.filter(
    (model) => (model.key ?? "").toLowerCase().split("/").pop() === shortName,
  );
  return loose.length === 1 ? loose[0] : null;
};

/** JSON schemas for the replies, for servers that support structured output. */
const RESPONSE_SCHEMAS: Record<AiTask, object> = {
  description: {
    type: "object",
    properties: { description: { type: "string" } },
    required: ["description"],
  },
  suggestions: {
    type: "object",
    properties: {
      tags: { type: "array", items: { type: "string" } },
      location: {
        anyOf: [
          { type: "null" },
          {
            type: "object",
            properties: {
              name: { type: "string" },
              confidence: { type: "string", enum: ["high", "medium", "low"] },
              evidence: { type: "string" },
            },
            required: ["name", "confidence", "evidence"],
          },
        ],
      },
    },
    required: ["tags", "location"],
  },
};

export type ChatRequestOptions = {
  task?: AiTask;
  existing?: string | null;
  allowedTags?: string[];
  /** Ask the server to constrain the reply to the JSON schema. */
  structured?: boolean;
};

export const buildChatRequest = (
  model: string,
  imageDataUrls: string[],
  {
    task = "description",
    existing,
    allowedTags = [],
    structured = true,
  }: ChatRequestOptions = {},
) => ({
  model,
  temperature: 0.2,
  stream: false,
  ...(structured
    ? {
        response_format: {
          type: "json_schema",
          json_schema: {
            name: task === "description" ? "photo_description" : "photo_tags",
            strict: true,
            schema: RESPONSE_SCHEMAS[task],
          },
        },
      }
    : {}),
  messages: [
    { role: "system", content: SYSTEM_PROMPTS[task] },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: buildUserPrompt(
            existing,
            imageDataUrls.length > 1,
            allowedTags,
            task,
          ),
        },
        ...imageDataUrls.map((url) => ({
          type: "image_url",
          image_url: { url },
        })),
      ],
    },
  ],
});

/** An error whose message is meant to be shown to the user as-is. */
export class AiDescribeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiDescribeError";
  }
}

const isLocalHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]" ||
  hostname === "::1";

/**
 * Explains why the browser could not reach the model server. Browsers hide the reason behind a generic
 * network error, so the likely causes are listed: the server is off, CORS is not enabled, or an HTTPS page
 * is calling a plain-HTTP address on the network (mixed content), which browsers block.
 */
export const explainUnreachable = (
  settings: AiSettings,
  pageOrigin: string | null,
): string => {
  const base = normalizeBaseUrl(settings.url);
  const label = AI_PROVIDER_LABELS[settings.provider];
  const serverUrl = URL.canParse(base) ? new URL(base) : null;
  if (!serverUrl) {
    return `"${settings.url}" is not a valid URL. Check the AI settings.`;
  }
  const pageIsHttps =
    pageOrigin !== null &&
    URL.canParse(pageOrigin) &&
    new URL(pageOrigin).protocol === "https:";
  if (
    pageIsHttps &&
    serverUrl.protocol === "http:" &&
    !isLocalHost(serverUrl.hostname)
  ) {
    return (
      `The browser blocked the request to ${base}: this page uses HTTPS, and browsers do not let HTTPS ` +
      "pages call plain-HTTP addresses other than localhost. Run the model on this computer and use " +
      `${DEFAULT_AI_URLS[settings.provider]}, or put the model server behind HTTPS.`
    );
  }
  const corsHint =
    settings.provider === "lmstudio"
      ? 'In LM Studio, open the Developer tab, start the server, and turn on "Enable CORS" in its settings.'
      : `Set the OLLAMA_ORIGINS environment variable to ${pageOrigin ?? "this site's address"} and restart Ollama.`;
  return (
    `Could not reach ${label} at ${base}. Check that it is running and allows requests from this site. ` +
    `${corsHint} If the browser asks for permission to access devices on your network, allow it.`
  );
};

const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException &&
  (error.name === "AbortError" || error.name === "TimeoutError");

type CallContext = {
  settings: AiSettings;
  fetchFn: FetchLike;
  pageOrigin: string | null;
};

const call = async (
  context: CallContext,
  path: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> => {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await context.fetchFn(
      `${normalizeBaseUrl(context.settings.url)}${path}`,
      { ...init, signal: combined },
    );
  } catch (error) {
    if (signal?.aborted) {
      throw new AiDescribeError("Description cancelled.");
    }
    if (isAbortError(error)) {
      throw new AiDescribeError(
        `${AI_PROVIDER_LABELS[context.settings.provider]} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`,
      );
    }
    throw new AiDescribeError(
      explainUnreachable(context.settings, context.pageOrigin),
    );
  }
};

const readErrorText = async (response: Response): Promise<string> => {
  const text = await response.text().catch(() => "");
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      const error = (parsed as { error?: unknown }).error;
      if (typeof error === "string") {
        return error;
      }
      if (error && typeof error === "object") {
        const message = (error as { message?: unknown }).message;
        if (typeof message === "string") {
          return message;
        }
      }
    }
  } catch {
    // Not JSON; use the raw text.
  }
  return text.slice(0, 300) || response.statusText;
};

/**
 * Makes sure the model is loaded in LM Studio, loading it if needed, and returns the model id to send in chat
 * requests. Older LM Studio versions without the native REST API are left alone, and the configured name is
 * used unchanged.
 */
export const ensureLmStudioModelLoaded = async (
  context: CallContext,
  signal?: AbortSignal,
): Promise<string> => {
  const name = context.settings.model.trim();
  const listResponse = await call(
    context,
    "/api/v1/models",
    { method: "GET" },
    QUICK_REQUEST_TIMEOUT_MS,
    signal,
  );
  if (!listResponse.ok) {
    return name;
  }
  const listed: unknown = await listResponse.json().catch(() => null);
  const models =
    listed &&
    typeof listed === "object" &&
    Array.isArray((listed as { models?: unknown }).models)
      ? ((listed as { models: LmStudioModel[] }).models ?? [])
      : null;
  if (!models) {
    return name;
  }
  const model = matchLmStudioModel(models, name);
  if (!model?.key) {
    const available = models
      .filter((entry) => entry.type === "llm" && entry.key)
      .map((entry) => entry.key)
      .join(", ");
    throw new AiDescribeError(
      `LM Studio has no downloaded model matching "${name}".` +
        (available ? ` Available models: ${available}.` : ""),
    );
  }
  if (model.capabilities?.vision === false) {
    throw new AiDescribeError(
      `LM Studio says "${model.key}" cannot read images. Choose a vision model in the AI settings.`,
    );
  }
  const loadedId = model.loaded_instances?.find((instance) => instance.id)?.id;
  if (loadedId) {
    return loadedId;
  }
  const loadResponse = await call(
    context,
    "/api/v1/models/load",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: model.key,
        context_length: AI_CONTEXT_LENGTH,
      }),
    },
    MODEL_LOAD_TIMEOUT_MS,
    signal,
  );
  if (!loadResponse.ok) {
    throw new AiDescribeError(
      `LM Studio could not load "${model.key}": ${await readErrorText(loadResponse)}`,
    );
  }
  const loaded: unknown = await loadResponse.json().catch(() => null);
  const instanceId =
    loaded && typeof loaded === "object"
      ? (loaded as { instance_id?: unknown }).instance_id
      : undefined;
  return typeof instanceId === "string" && instanceId ? instanceId : model.key;
};

export type AnalyzeRequest = {
  settings: AiSettings;
  /** The description alone (default), or tag and location suggestions alone. */
  task?: AiTask;
  /** JPEG or PNG data URLs: the front of the photo first, then (optionally) its back. */
  imageDataUrls: string[];
  existingDescription?: string | null;
  /** Tags that already exist (Immich first); suggestions are limited to these. */
  knownTags?: string[];
  /** Tags already on the photo, which are not suggested again. */
  selectedTags?: string[];
  fetchFn?: FetchLike;
  pageOrigin?: string | null;
  signal?: AbortSignal;
  /** Called with a short status line, e.g. while LM Studio loads the model. */
  onStatus?: (status: string) => void;
};

/**
 * Asks the user's model server about the photo: either a description, or tags chosen from the known tags and
 * a location when the model is confident. Servers that reject structured output are asked again without it.
 */
export const analyzeImage = async ({
  settings,
  task = "description",
  imageDataUrls,
  existingDescription,
  knownTags = [],
  selectedTags = [],
  fetchFn = (input, init) => fetch(input, init),
  pageOrigin = typeof window === "undefined" ? null : window.location.origin,
  signal,
  onStatus,
}: AnalyzeRequest): Promise<AiAnalysis> => {
  if (!isAiConfigured(settings)) {
    throw new AiDescribeError(
      "Choose an AI server and model in the AI settings first.",
    );
  }
  if (imageDataUrls.length === 0) {
    throw new AiDescribeError("There is no image to describe.");
  }
  const context: CallContext = { settings, fetchFn, pageOrigin };
  let model = settings.model.trim();
  if (settings.provider === "lmstudio") {
    onStatus?.("Checking the model…");
    model = await ensureLmStudioModelLoaded(context, signal);
  }
  onStatus?.(
    task === "description"
      ? "Describing the photo…"
      : "Finding tags and a location…",
  );
  const allowedTags =
    task === "suggestions" ? selectTagsForPrompt(knownTags, selectedTags) : [];
  const send = (structured: boolean) =>
    call(
      context,
      "/v1/chat/completions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildChatRequest(model, imageDataUrls, {
            task,
            existing: existingDescription,
            allowedTags,
            structured,
          }),
        ),
      },
      AI_REQUEST_TIMEOUT_MS,
      signal,
    );
  let response = await send(true);
  if (response.status === 400) {
    const message = await readErrorText(response);
    if (/no models loaded/i.test(message)) {
      throw new AiDescribeError(
        `${AI_PROVIDER_LABELS[settings.provider]} returned an error: ${message} Load the model in LM ` +
          "Studio, or turn on Just-in-Time model loading.",
      );
    }
    // Probably no structured-output support: ask again for plain JSON.
    response = await send(false);
  }
  if (!response.ok) {
    throw new AiDescribeError(
      `${AI_PROVIDER_LABELS[settings.provider]} returned an error: ${await readErrorText(response)}`,
    );
  }
  const body: unknown = await response.json().catch(() => null);
  const content =
    body && typeof body === "object"
      ? (body as { choices?: { message?: { content?: unknown } }[] })
          .choices?.[0]?.message?.content
      : undefined;
  if (typeof content !== "string") {
    throw new AiDescribeError("The model returned an empty reply.");
  }
  const analysis = parseAnalysis(content, knownTags, selectedTags, task);
  if (task === "description" && !analysis.description) {
    throw new AiDescribeError("The model returned an empty description.");
  }
  return analysis;
};

/** Lists the models the server offers, for the settings dialog. */
export const listAiModels = async (
  settings: AiSettings,
  fetchFn: FetchLike = (input, init) => fetch(input, init),
  pageOrigin: string | null = typeof window === "undefined"
    ? null
    : window.location.origin,
): Promise<string[]> => {
  const context: CallContext = { settings, fetchFn, pageOrigin };
  const response = await call(
    context,
    "/v1/models",
    { method: "GET" },
    QUICK_REQUEST_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new AiDescribeError(
      `${AI_PROVIDER_LABELS[settings.provider]} returned an error: ${await readErrorText(response)}`,
    );
  }
  const body: unknown = await response.json().catch(() => null);
  const data =
    body && typeof body === "object" ? (body as { data?: unknown }).data : null;
  if (!Array.isArray(data)) {
    return [];
  }
  return data
    .map((entry: unknown) =>
      entry && typeof entry === "object"
        ? (entry as { id?: unknown }).id
        : undefined,
    )
    .filter((id): id is string => typeof id === "string" && id.length > 0)
    .sort((a, b) => a.localeCompare(b));
};

/**
 * Loads an image URL (an app preview URL or a data URL) and re-encodes it as a JPEG data URL no larger than
 * `maxSide` pixels. Previews are often WebP, which LM Studio rejects, so every image is converted.
 */
export const imageUrlToJpegDataUrl = async (
  url: string,
  maxSide = 1600,
): Promise<string> => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new AiDescribeError(
      `Could not load the photo preview (${response.status}).`,
    );
  }
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new AiDescribeError("This browser cannot prepare the image.");
    }
    context.drawImage(bitmap, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", 0.9);
  } finally {
    bitmap.close();
  }
};
