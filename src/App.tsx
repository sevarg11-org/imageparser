import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type SyntheticEvent,
} from "react";
import "./App.css";
import { chooseDirectory } from "./chooseDirectory";
import {
  completeDateSegment,
  parseDateSegments,
  toIsoDate,
  type DateSegments,
} from "./dateEntry";
import type { DirectoryListing } from "./DirectoryBrowser";
import {
  describeFolderState,
  unprocessedFolderState,
  type FolderState,
  type SetFolderProcessedResult,
} from "./folderState";
import {
  describeSaveFailure,
  describeUnsavedImages,
  getRemainingRotations,
  getRotatedImageBox,
  getUpdatedImageVersions,
  mapRotatedPointToImage,
  needsSaveOnLeave,
  rotatePoint,
  type ImageSaveResult,
  type PairRotationState,
  type RotationField,
} from "./pairPersistence";
import {
  countImageFilterMatches,
  filterImagePairs,
  getEmptyFilterMessage,
  imageFilterOptions,
  isImageFilter,
  isPairProcessed,
  type ImageFilter,
} from "./imageFilters";
import { AddTagsModal } from "./AddTagsModal";
import { AiSettingsDialog } from "./AiSettingsDialog";
import {
  AiDescribeError,
  analyzeImage,
  imageUrlToJpegDataUrl,
  isAiConfigured,
  loadAiSettings,
  saveAiSettings,
  type AiLocationSuggestion,
  type AiSettings,
  type AiTask,
} from "./aiDescribe";
import AlbumCombobox from "./AlbumCombobox";
import LocationPicker from "./LocationPicker";
import {
  describePlace,
  toPlaceLocation,
  type Place,
  type PlaceLocation,
} from "./placeTypes";
import { SetLocationModal } from "./SetLocationModal";
import { SetFolderDateModal } from "./SetFolderDateModal";
import { LoadMorePhotos } from "./LoadMorePhotos";
import { ThumbnailGrid } from "./ThumbnailGrid";
import {
  GRID_THUMBNAIL_SIZE,
  type ThumbnailGridCell,
} from "./thumbnailGridModel";
import TagInput from "./TagInput";
import { mergeTagSources } from "./tagSuggestions";
import VideoPlayer from "./VideoPlayer";
import {
  applyVideoCompressionProgress,
  DEFAULT_VIDEO_COMPRESSION,
  VIDEO_COMPRESSION_LIMITS,
  VIDEO_COMPRESSION_STATUS_LABELS,
  type VideoCompressionItem,
  type VideoCompressionProgressEvent,
  type VideoCompressionSettings,
  type VideoCompressionSummary,
} from "./videoModel";
import { CompressionSummaryDialog } from "./CompressionSummaryDialog";
import { useConfirm } from "./useConfirm";
import {
  fetchCurrentUser,
  isWebApp,
  loadImmichTags,
  type CurrentUser,
  type ImmichAlbum,
} from "./webApi";
import {
  getPhotoApi,
  isImmichPath,
  type ImmichCursor,
  type ImmichOrder,
  type ImmichPhotoFields,
  type ImmichPhotosRequest,
  type ImmichUpdateRequest,
  type ImmichUpdateResult,
} from "./immichSource";
import {
  ImmichSourceDialog,
  type ImmichConnection,
  type ImmichSelection,
} from "./ImmichSourceDialog";

type ImagePair = Partial<ImmichPhotoFields> & {
  id: string;
  /** The A-file name, prefixed with its folder relative to the loaded folder in nested mode. */
  imageLabel: string;
  /** The pair's folder relative to the loaded folder, with forward slashes; "" for the loaded folder itself. */
  relativeDirectory: string;
  /** "video" for a standalone video; its frontPath is the video file and it never has a back. */
  mediaType: "image" | "video";
  frontPath: string;
  backPath: string | null;
  /** A live photo's video: same folder and stem as the A image, which has no side suffix. */
  liveVideoPath: string | null;
  frontVersion: string;
  backVersion: string | null;
  liveVideoVersion: string | null;
  /** A standalone video's length, or null when it is unknown or the item is an image. */
  durationSeconds: number | null;
  createdAt: number;
  doNotUpload: boolean;
  excludeMismatch: boolean;
  hasSidecar: boolean;
  /** The A-file XMP date as YYYY-MM-DD when the folder was read, or an empty string. */
  sidecarDate: string;
};

type ViewMode = "grid" | "review" | "upload";

type SetDoNotUploadResult = Pick<
  ImagePair,
  | "id"
  | "imageLabel"
  | "frontPath"
  | "backPath"
  | "frontVersion"
  | "backVersion"
  | "liveVideoPath"
  | "liveVideoVersion"
  | "doNotUpload"
  | "excludeMismatch"
> & {
  ok: boolean;
  renamed: Array<{ from: string; to: string }>;
};

type SidecarValues = {
  date: string;
  description: string;
  tags: string[];
  location?: PlaceLocation | null;
  rotation: number;
  hasSidecar: boolean;
};

type UnsavedPairEdits = {
  imageLabel: string;
  formValues: MetadataForm;
  rotations: PairRotationState;
};

type SortField = "createdAt" | "dateTaken" | "fileName";
type SortDirection = "asc" | "desc";
type SortOption = `${SortField}-${SortDirection}`;

type MetadataForm = {
  date: string;
  description: string;
  tags: string[];
  location: PlaceLocation | null;
};

/** Immich settings the web server provides (environment or sign-in), which the user cannot edit. */
type ImmichManagedFields = {
  serverUrl: boolean;
  userApiKey: boolean;
  adminApiKey: boolean;
};

type ImmichSettings = {
  serverUrl: string;
  userApiKey: string;
  adminApiKey: string;
  albumName: string;
  tags: string;
  pauseImmichJobs: boolean;
  concurrentTasks: number;
  /** Compresses standalone videos in place (replacing the originals) before the upload. */
  videoCompression: VideoCompressionSettings;
  /** Set by the web server only; managed keys are never sent to the browser. */
  managed?: ImmichManagedFields;
};

type SetFolderDateResult = {
  ok: boolean;
  updatedPairs: number;
  skippedPairs: number;
  excludedPairs: number;
  errors: string[];
};

type ImmichUploadResult = {
  ok: boolean;
  exitCode: number;
  output: string;
  /** How many videos were compressed in place (renamed to .mp4) before the upload. */
  compressedVideos?: number;
  /** What the compression before the upload did, when it ran. */
  compressionSummary?: VideoCompressionSummary;
};

/** The result of compressing a folder's videos without uploading them. */
type VideoCompressionResult = {
  ok: boolean;
  output: string;
  /** How many videos were compressed in place (renamed to .mp4). */
  compressedVideos: number;
  /** Each video's result and the sizes before and after. */
  summary: VideoCompressionSummary;
};

type ImmichUploadProgress = {
  phase: "compressing" | "uploading";
  /** Replaces the activity log when present; per-video compression updates leave it alone. */
  output?: string;
  /** The list of videos to compress, or one video's new state. */
  compression?: VideoCompressionProgressEvent;
};

type ImageRotationResult = {
  field: RotationField;
  filePath: string;
  ok: boolean;
  version?: string;
  error?: string;
};

type SaveMetadataResult = {
  ok: boolean;
  updatedFiles: number;
  sidecarFile: string;
  sidecarWritten: boolean;
  results: ImageSaveResult[];
};

type ApplyImageRotationsResult = {
  ok: boolean;
  updatedFiles: number;
  results: ImageRotationResult[];
};

declare global {
  interface Window {
    electronAPI?: {
      browseDirectory: (
        directoryPath: string | null,
      ) => Promise<DirectoryListing>;
      readDirectory: (
        directoryPath: string,
        sortBy: SortOption,
        recursive: boolean,
      ) => Promise<{
        directoryPath: string;
        /** Whether nested folders were included. */
        recursive: boolean;
        /** The number of folders scanned, including the loaded folder. */
        folderCount: number;
        files: ImagePair[];
        recentTags: string[];
        folderState: FolderState;
        hasSubfolders: boolean;
      }>;
      readSidecarMetadata: (filePath: string) => Promise<SidecarValues>;
      saveMetadata: (metadata: {
        frontPath: string;
        backPath: string | null;
        date: string;
        description: string;
        tags: string[];
        location: PlaceLocation | null;
        frontRotation: number;
        backRotation: number;
      }) => Promise<SaveMetadataResult>;
      searchPlaces: (query: string) => Promise<Place[]>;
      getRecentPlaces: () => Promise<Place[]>;
      rememberPlace: (place: Place) => Promise<Place>;
      countPairsWithLocation: (
        pairs: { frontPath: string; backPath: string | null }[],
      ) => Promise<number>;
      setPairsLocation: (
        pairs: { frontPath: string; backPath: string | null }[],
        location: PlaceLocation,
      ) => Promise<{
        ok: boolean;
        updatedPairs: number;
        failedFrontPaths: string[];
        errors: string[];
      }>;
      getPreviewDataUrl: (filePath: string, version: string) => Promise<string>;
      getThumbnailUrl: (
        filePath: string,
        size: number,
        version: string,
      ) => string;
      /** Streams a video with Range support; never transcoded. */
      getVideoUrl: (filePath: string, version: string) => string;
      /** A video's seek-bar sprite, laid out as videoModel.ts SEEK_SPRITE_LAYOUT. */
      getVideoSpriteUrl: (filePath: string, version: string) => string;
      applyImageRotations: (request: {
        frontPath: string;
        backPath: string | null;
        frontRotation: number;
        backRotation: number;
      }) => Promise<ApplyImageRotationsResult>;
      setFolderDate: (
        directoryPath: string,
        date: string,
        recursive: boolean,
      ) => Promise<SetFolderDateResult>;
      setPairsDate: (
        pairs: { frontPath: string; backPath: string | null }[],
        date: string,
      ) => Promise<{
        ok: boolean;
        updatedPairs: number;
        failedFrontPaths: string[];
        errors: string[];
      }>;
      addTagsToPairs: (
        pairs: { frontPath: string; backPath: string | null }[],
        tags: string[],
      ) => Promise<{
        ok: boolean;
        updatedPairs: number;
        failedFrontPaths: string[];
        errors: string[];
      }>;
      resetFolderMetadata: (
        directoryPath: string,
        recursive: boolean,
      ) => Promise<{
        ok: boolean;
        deletedFiles: number;
        resetPairs: number;
        errors: string[];
      }>;
      setDoNotUpload: (request: {
        frontPath: string;
        backPath: string | null;
        value: boolean;
        relativeDirectory: string;
      }) => Promise<SetDoNotUploadResult>;
      setFolderProcessed: (
        directoryPath: string,
        value: boolean,
        includeSubfolders: boolean,
      ) => Promise<SetFolderProcessedResult>;
      loadImmichSettings: () => Promise<ImmichSettings>;
      /** With connectionOnly, the upload album may still be blank. */
      saveImmichSettings: (
        settings: ImmichSettings & { connectionOnly?: boolean },
      ) => Promise<ImmichSettings>;
      /** The calls below use the saved Immich connection. */
      listImmichAlbums: () => Promise<ImmichAlbum[]>;
      listImmichTags: () => Promise<string[]>;
      listImmichPhotos: (request: ImmichPhotosRequest) => Promise<{
        photos: ImagePair[];
        nextCursor: ImmichCursor | null;
        /** Why stacks could not be loaded, or an empty string. */
        warning: string;
      }>;
      readImmichMetadata: (assetId: string) => Promise<SidecarValues>;
      updateImmichPhotos: (
        request: ImmichUpdateRequest,
      ) => Promise<ImmichUpdateResult[]>;
      /** A preview the page may draw to a canvas. */
      getImmichPreviewUrl: (
        assetId: string,
        version: string,
      ) => Promise<string>;
      getImmichMediaUrl: (
        assetId: string,
        kind: string,
        version: string,
      ) => string;
      uploadToImmich: (
        settings: ImmichSettings,
        directoryPath: string,
        recursive: boolean,
      ) => Promise<ImmichUploadResult>;
      compressVideos: (
        settings: VideoCompressionSettings,
        directoryPath: string,
        recursive: boolean,
      ) => Promise<VideoCompressionResult>;
      onImmichUploadProgress: (
        listener: (progress: ImmichUploadProgress) => void,
      ) => () => void;
    };
  }
}

/**
 * Normalizes a rotation value to a multiple of 90 degrees within the range [0, 360).
 * @param value - The rotation value in degrees.
 * @returns The normalized rotation value in degrees.
 */
const normalizeRotation = (value: number) =>
  (((Math.round(value / 90) % 4) + 4) % 4) * 90;

/**
 * Formats elapsed time in seconds into a human-readable string (e.g., "1m 30s").
 * @param elapsedSeconds - The elapsed time in seconds.
 * @returns A formatted time string.
 */
const formatElapsedTime = (elapsedSeconds: number) => {
  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = elapsedSeconds % 60;
  return minutes > 0
    ? `${minutes}m ${seconds.toString().padStart(2, "0")}s`
    : `${seconds}s`;
};

/**
 * Formats an image status message for display in the UI.
 * @param index - The current image index (0-based).
 * @param total - The total number of images.
 * @param label - The image label.
 * @returns A formatted status string.
 */
const formatImageStatus = (index: number, total: number, label: string) =>
  `Image ${index + 1} of ${total}: ${label}.`;

/**
 * Formats a metadata save confirmation message for display in the UI.
 * @param label - The image label whose metadata was saved.
 * @returns A formatted status string.
 */
const formatSavedStatus = (label: string) => `Saved changes to ${label}.`;

/**
 * Formats the status shown after a folder loads, naming the folder count in nested mode.
 * @param result - The number of groups found, whether nested folders were included, and how many folders were scanned.
 * @returns A formatted status string.
 */
const describeLoadedGroups = ({
  files,
  recursive,
  folderCount,
}: {
  files: readonly unknown[];
  recursive: boolean;
  folderCount: number;
}) =>
  `Loaded ${files.length} photo group${files.length === 1 ? "" : "s"}${
    recursive
      ? ` from ${folderCount} folder${folderCount === 1 ? "" : "s"}`
      : ""
  }.`;

/**
 * Moves a map entry to a new key, for example after a "Do not upload" rename changes a group's ID.
 * @param map - The map to update.
 * @param from - The old key.
 * @param to - The new key.
 * @returns The updated map, or the same map when there is nothing to move.
 */
const renameMapKey = <Value,>(
  map: ReadonlyMap<string, Value>,
  from: string,
  to: string,
): ReadonlyMap<string, Value> => {
  if (from === to || !map.has(from)) {
    return map;
  }
  const next = new Map(map);
  next.set(to, next.get(from) as Value);
  next.delete(from);
  return next;
};

/**
 * Input props that select the whole value when the field gains focus, so typing replaces it.
 * A mouse click would normally collapse the selection on mouseup, so that default is suppressed
 * only for the click that focused the field; later clicks still position the caret normally.
 */
const selectAllOnFocusProps = {
  onFocus: (event: ReactFocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    event.currentTarget.select();
  },
  onMouseDown: (
    event: ReactMouseEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (document.activeElement !== event.currentTarget) {
      event.currentTarget.dataset.selectOnMouseUp = "true";
    }
  },
  onMouseUp: (
    event: ReactMouseEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (event.currentTarget.dataset.selectOnMouseUp) {
      delete event.currentTarget.dataset.selectOnMouseUp;
      event.preventDefault();
    }
  },
};

/**
 * Sizes a textarea to fit its text, so a long description is shown in full instead of scrolling. The CSS
 * max-height still applies, and the box scrolls beyond it.
 * @param textarea - The textarea to size.
 */
const fitTextareaToContent = (textarea: HTMLTextAreaElement) => {
  // Measure without a scrollbar: while collapsed, one would narrow the box and add a wrapped line.
  textarea.style.overflowY = "hidden";
  textarea.style.height = "auto";
  const borders = textarea.offsetHeight - textarea.clientHeight;
  textarea.style.height = `${textarea.scrollHeight + borders}px`;
  textarea.style.overflowY = "";
};

/**
 * Reports whether two paths name the same image, treating a "Do not upload" rename as the same file.
 * Flagging inserts the _exclude marker before the side suffix or extension (img001_exclude_a.jpg).
 * @param previousPath - The path of the shown image.
 * @param nextPath - The path of the image to show.
 * @returns True when the paths differ at most by the _exclude marker.
 */
const isSameImageFile = (previousPath: string, nextPath: string) => {
  const withoutExcludeMarker = (filePath: string) =>
    filePath.replace(/_exclude(?=[_.][^\\/]*$)/, "");
  return (
    previousPath === nextPath ||
    withoutExcludeMarker(previousPath) === withoutExcludeMarker(nextPath)
  );
};

type DisplayedPreview = {
  filePath: string;
  version: string;
  src: string;
  rotation: number;
  naturalWidth: number;
  naturalHeight: number;
};

/**
 * Resolves the preview shown for one version of an image.
 * The web app builds the URL locally; Electron renders TIFF files in the main process.
 * When a save rewrites the shown file (a new date or an applied rotation gives it a new version), or a
 * "Do not upload" toggle renames it, the new preview is downloaded and decoded before it replaces the old
 * one, together with its size. Until then the old image stays, with the rotation it was shown with, so the
 * picture never shrinks, blanks, or flips.
 * @param filePath - The path to the image file.
 * @param version - The file's version; it changes whenever the file is rewritten.
 * @param rotation - The CSS rotation for the current version, in degrees.
 * @returns The shown source URL, the rotation to show it with, its natural size (0 until known), and a load handler for the image element.
 */
const useDisplayedPreview = (
  filePath: string,
  version: string,
  rotation: number,
) => {
  const [shown, setShown] = useState<DisplayedPreview>({
    filePath: "",
    version: "",
    src: "",
    rotation: 0,
    naturalWidth: 0,
    naturalHeight: 0,
  });
  const rotationRef = useRef(rotation);
  const shownRef = useRef(shown);
  const isCurrentVersion =
    shown.filePath === filePath && shown.version === version;

  // While the shown version is current, it keeps the latest rotation, ready for the next version swap.
  if (isCurrentVersion && shown.rotation !== rotation) {
    setShown({ ...shown, rotation });
  }

  useEffect(() => {
    rotationRef.current = rotation;
    shownRef.current = shown;
  });

  useEffect(() => {
    let isActive = true;

    const resolvePreview = async () => {
      let src = "";
      if (filePath) {
        try {
          const electronApi = getPhotoApi();
          src = electronApi
            ? (await electronApi.getPreviewDataUrl(filePath, version)) ||
              toFileUrl(filePath)
            : toFileUrl(filePath);
        } catch {
          src = toFileUrl(filePath);
        }
      }
      if (!isActive) {
        return;
      }

      let naturalWidth = 0;
      let naturalHeight = 0;
      const previous = shownRef.current;
      if (
        src &&
        isSameImageFile(previous.filePath, filePath) &&
        previous.src &&
        previous.src !== src
      ) {
        const preloadedImage = new Image();
        preloadedImage.src = src;
        try {
          await preloadedImage.decode();
          naturalWidth = preloadedImage.naturalWidth;
          naturalHeight = preloadedImage.naturalHeight;
        } catch {
          // Show the new version anyway; the image element reports its own loading errors.
        }
        if (!isActive) {
          return;
        }
      }

      setShown({
        filePath,
        version,
        src,
        rotation: rotationRef.current,
        naturalWidth,
        naturalHeight,
      });
    };

    void resolvePreview();

    return () => {
      isActive = false;
    };
  }, [filePath, version]);

  /**
   * Records the natural size of the shown image once the element has loaded it.
   * @param event - The image element's load event.
   */
  const handleImageLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    const loadedSrc = event.currentTarget.getAttribute("src");
    setShown((current) =>
      current.src === loadedSrc
        ? { ...current, naturalWidth, naturalHeight }
        : current,
    );
  };

  return {
    src: shown.src,
    rotation: isCurrentVersion ? rotation : shown.rotation,
    naturalWidth: shown.naturalWidth,
    naturalHeight: shown.naturalHeight,
    handleImageLoad,
  };
};

const MAGNIFIER_LENS_SIZE = 160;
const MAGNIFIER_ZOOM = 2.5;
const MAGNIFIER_EDGE_BUFFER = 32;

/** The poster size for a standalone video in Review; the largest thumbnail the server renders. */
const VIDEO_POSTER_SIZE = 640;

/**
 * Plays the selected standalone video, or a live photo's video when its Video view is chosen. Live photo
 * videos are a few seconds long, so they autoplay and skip the poster and seek-bar previews.
 */
const SelectedVideo = ({
  pair,
  isLiveVideo,
  imageVersions,
}: {
  pair: ImagePair;
  isLiveVideo: boolean;
  /** File versions changed since the folder was read, by path. */
  imageVersions: Record<string, string>;
}) => {
  const electronApi = getPhotoApi();
  const videoPath = isLiveVideo ? pair.liveVideoPath : pair.frontPath;
  if (!electronApi || !videoPath) {
    return null;
  }
  const version =
    imageVersions[videoPath] ??
    (isLiveVideo ? pair.liveVideoVersion : pair.frontVersion) ??
    "";
  return (
    <VideoPlayer
      filePath={videoPath}
      src={electronApi.getVideoUrl(videoPath, version)}
      posterUrl={
        isLiveVideo
          ? undefined
          : electronApi.getThumbnailUrl(videoPath, VIDEO_POSTER_SIZE, version)
      }
      spriteUrl={
        // Immich has no seek-bar previews.
        isLiveVideo || isImmichPath(videoPath)
          ? undefined
          : electronApi.getVideoSpriteUrl(videoPath, version)
      }
      durationSeconds={isLiveVideo ? null : pair.durationSeconds}
      autoPlay={isLiveVideo}
      title={`${pair.imageLabel}${isLiveVideo ? " (live photo video)" : ""}`}
    />
  );
};

const MagnifiedImage = ({
  filePath,
  version,
  altText,
  rotation: requestedRotation,
  isExpanded,
  collapsedHeight,
}: {
  filePath: string;
  version: string;
  altText: string;
  rotation: number;
  isExpanded: boolean;
  collapsedHeight: number;
}) => {
  // The rotation that matches the shown image, which lags the requested one only while a new version loads.
  const { src, rotation, naturalWidth, naturalHeight, handleImageLoad } =
    useDisplayedPreview(filePath, version, requestedRotation);
  const [isLoading, setIsLoading] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [lensStyle, setLensStyle] = useState<{
    left: number;
    top: number;
    backgroundSize: string;
    backgroundPosition: string;
  } | null>(null);

  /**
   * Tracks the width available to the image, so quarter-turned images can be fitted to it.
   */
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const observer = new ResizeObserver(() => {
      const style = window.getComputedStyle(container);
      setAvailableWidth(
        container.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
      );
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // A quarter turn swaps the visible width and height, so the image is sized and centred in a frame
  // that has the rotated proportions.
  const rotatedBox =
    rotation % 180 !== 0 && naturalWidth > 0 && availableWidth > 0
      ? getRotatedImageBox({
          naturalWidth,
          naturalHeight,
          rotation,
          availableWidth,
          targetHeight: isExpanded ? null : collapsedHeight,
        })
      : null;
  const frameStyle: CSSProperties | undefined = rotatedBox
    ? {
        position: "relative",
        width: rotatedBox.width,
        height: rotatedBox.height,
        marginInline: "auto",
      }
    : undefined;
  const imageStyle: CSSProperties | undefined = rotatedBox
    ? {
        position: "absolute",
        left: (rotatedBox.width - rotatedBox.height) / 2,
        top: (rotatedBox.height - rotatedBox.width) / 2,
        width: rotatedBox.height,
        height: rotatedBox.width,
        maxWidth: "none",
        margin: 0,
        transform: `rotate(${rotation}deg)`,
      }
    : rotation
      ? { transform: `rotate(${rotation}deg)` }
      : undefined;

  /**
   * Handles mouse movement events to update the magnifier lens position and style.
   * The lens samples the unrotated image and rotates its contents to match the displayed image.
   * @param event - The React mouse event object containing mouse position information.
   */
  const handleMouseMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    const container = containerRef.current;
    const image = imageRef.current;
    if (!container || !image || !src) {
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const imageRect = image.getBoundingClientRect();
    if (imageRect.width === 0 || imageRect.height === 0) {
      return;
    }

    const imageX = event.clientX - imageRect.left;
    const imageY = event.clientY - imageRect.top;
    const isOutsideImage =
      imageX < -MAGNIFIER_EDGE_BUFFER ||
      imageX > imageRect.width + MAGNIFIER_EDGE_BUFFER ||
      imageY < -MAGNIFIER_EDGE_BUFFER ||
      imageY > imageRect.height + MAGNIFIER_EDGE_BUFFER;
    if (isOutsideImage) {
      setLensStyle(null);
      return;
    }

    const halfLens = MAGNIFIER_LENS_SIZE / 2;
    const pointerX = event.clientX - containerRect.left;
    const pointerY = event.clientY - containerRect.top;
    const imageLeft = imageRect.left - containerRect.left;
    const imageTop = imageRect.top - containerRect.top;
    const hoverLeft = imageLeft - MAGNIFIER_EDGE_BUFFER;
    const hoverTop = imageTop - MAGNIFIER_EDGE_BUFFER;
    const hoverWidth = imageRect.width + MAGNIFIER_EDGE_BUFFER * 2;
    const hoverHeight = imageRect.height + MAGNIFIER_EDGE_BUFFER * 2;
    const sampledImageX = Math.min(Math.max(imageX, 0), imageRect.width);
    const sampledImageY = Math.min(Math.max(imageY, 0), imageRect.height);
    const lensLeft =
      hoverWidth >= MAGNIFIER_LENS_SIZE
        ? Math.min(
            Math.max(pointerX - halfLens, hoverLeft),
            hoverLeft + hoverWidth - MAGNIFIER_LENS_SIZE,
          )
        : hoverLeft + (hoverWidth - MAGNIFIER_LENS_SIZE) / 2;
    const lensTop =
      hoverHeight >= MAGNIFIER_LENS_SIZE
        ? Math.min(
            Math.max(pointerY - halfLens, hoverTop),
            hoverTop + hoverHeight - MAGNIFIER_LENS_SIZE,
          )
        : hoverTop + (hoverHeight - MAGNIFIER_LENS_SIZE) / 2;

    // offsetWidth/offsetHeight ignore the CSS rotation, giving the unrotated layout size.
    const layoutSize = { width: image.offsetWidth, height: image.offsetHeight };
    const sample = mapRotatedPointToImage(
      { x: sampledImageX, y: sampledImageY },
      { width: imageRect.width, height: imageRect.height },
      layoutSize,
      rotation,
    );
    const pointerInLens = rotatePoint(
      { x: pointerX - lensLeft - halfLens, y: pointerY - lensTop - halfLens },
      -rotation,
    );

    setLensStyle({
      left: lensLeft,
      top: lensTop,
      backgroundSize: `${layoutSize.width * MAGNIFIER_ZOOM}px ${layoutSize.height * MAGNIFIER_ZOOM}px`,
      backgroundPosition: `${halfLens + pointerInLens.x - sample.x * MAGNIFIER_ZOOM}px ${
        halfLens + pointerInLens.y - sample.y * MAGNIFIER_ZOOM
      }px`,
    });
  };

  return (
    <div
      className="magnifier-container"
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => setLensStyle(null)}
    >
      <div className="magnifier-frame" style={frameStyle}>
        <img
          ref={imageRef}
          src={src}
          alt={altText}
          style={imageStyle}
          onLoad={(event) => {
            setIsLoading(false);
            handleImageLoad(event);
          }}
        />
      </div>
      {!isLoading && lensStyle && src ? (
        <div
          className="magnifier-lens"
          style={{
            left: lensStyle.left,
            top: lensStyle.top,
            width: MAGNIFIER_LENS_SIZE,
            height: MAGNIFIER_LENS_SIZE,
          }}
        >
          <div
            className="magnifier-lens-image"
            style={{
              backgroundImage: `url("${src.replace(/"/g, '\\"')}")`,
              backgroundRepeat: "no-repeat",
              backgroundSize: lensStyle.backgroundSize,
              backgroundPosition: lensStyle.backgroundPosition,
              transform: rotation ? `rotate(${rotation}deg)` : undefined,
            }}
          />
        </div>
      ) : null}
    </div>
  );
};

/**
 * Converts a file system path to a file:// URL for preview display.
 * Handles Windows paths, absolute/relative URLs, and properly encodes special characters.
 * @param filePath - The file system path to convert.
 * @returns A file:// URL string or an empty string if the path is empty.
 */
const toFileUrl = (filePath: string) => {
  if (!filePath) {
    return "";
  }

  const normalizedPath = filePath.replace(/\\/g, "/");
  const encodedPath = encodeURI(normalizedPath);

  if (/^([a-zA-Z]:)/.test(normalizedPath)) {
    return `file:///${encodedPath}`;
  }

  return `file://${normalizedPath.startsWith("/") ? "" : "/"}${encodedPath}`;
};

const defaultDate = new Date().toISOString().slice(0, 10);
const METADATA_ENTRY_SESSION_KEY = "imageparser.metadata-entry-expanded";
const COLLAPSED_IMAGE_HEIGHT_STORAGE_KEY = "imageparser.collapsed-image-height";
const MIN_COLLAPSED_IMAGE_HEIGHT = 200;
const MAX_COLLAPSED_IMAGE_HEIGHT = 1000;
const COLLAPSED_IMAGE_HEIGHT_STEP = 20;
const DEFAULT_COLLAPSED_IMAGE_HEIGHT = 600;

type ImageStackStyle = CSSProperties & { "--collapsed-image-height": string };

/**
 * Clamps a collapsed image height to the slider range and step.
 * @param value - The requested height in pixels.
 * @returns A valid height in pixels, or the default when the value is not a finite number.
 */
const clampCollapsedImageHeight = (value: number) => {
  if (!Number.isFinite(value)) {
    return DEFAULT_COLLAPSED_IMAGE_HEIGHT;
  }
  const stepped =
    Math.round(value / COLLAPSED_IMAGE_HEIGHT_STEP) *
    COLLAPSED_IMAGE_HEIGHT_STEP;
  return Math.min(
    Math.max(stepped, MIN_COLLAPSED_IMAGE_HEIGHT),
    MAX_COLLAPSED_IMAGE_HEIGHT,
  );
};
/** The upload status shown before any upload or compression runs in the current folder. */
const DEFAULT_IMMICH_STATUS =
  "Immich settings are saved when an upload starts.";

const defaultImmichSettings: ImmichSettings = {
  serverUrl: "",
  userApiKey: "",
  adminApiKey: "",
  albumName: "",
  tags: "",
  pauseImmichJobs: true,
  concurrentTasks: 2,
  videoCompression: DEFAULT_VIDEO_COMPRESSION,
};

/**
 * Reads the sidecar metadata of both images in a pair.
 * @param electronApi - The desktop or web API.
 * @param pair - The pair to read.
 * @returns The front and back sidecar values (null without a back image).
 */
const readPairSidecars = (
  electronApi: NonNullable<Window["electronAPI"]>,
  pair: ImagePair,
) =>
  Promise.all([
    electronApi.readSidecarMetadata(pair.frontPath),
    pair.backPath
      ? electronApi.readSidecarMetadata(pair.backPath)
      : Promise.resolve(null),
  ]);

function App() {
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [directoryPath, setDirectoryPath] = useState("");
  // The open Immich album or library; null while a folder (or nothing) is open.
  const [immichSource, setImmichSource] = useState<ImmichSelection | null>(
    null,
  );
  const [immichOrder, setImmichOrder] = useState<ImmichOrder>("desc");
  const [immichCursor, setImmichCursor] = useState<ImmichCursor | null>(null);
  const [isImmichDialogOpen, setIsImmichDialogOpen] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState("");
  // Why stacks are missing. Kept out of the status line, which each selected photo replaces.
  const [immichWarning, setImmichWarning] = useState("");
  // Changes with every newly opened source, so a page that arrives late is not added to another one.
  const sourceRevisionRef = useRef(0);
  const isLoadingMoreRef = useRef(false);
  // The Immich photo whose details could not be read; it stays locked, as saving would overwrite them.
  const [unreadablePairId, setUnreadablePairId] = useState<string | null>(null);
  // Immich can replace a location but not remove one, so a stored one cannot be cleared.
  const [hasStoredLocation, setHasStoredLocation] = useState(false);
  // Set from the folder browser on each load; sorting, set-date, and upload keep using it.
  const [includeNested, setIncludeNested] = useState(false);
  const [folderCount, setFolderCount] = useState(0);
  const [folderState, setFolderState] = useState<FolderState>(
    unprocessedFolderState,
  );
  const [hasSubfolders, setHasSubfolders] = useState(false);
  const [includeSubfoldersInProcessed, setIncludeSubfoldersInProcessed] =
    useState(false);
  const [isSettingFolderProcessed, setIsSettingFolderProcessed] =
    useState(false);
  const [folderProcessedError, setFolderProcessedError] = useState("");
  // Set after a successful upload of the open folder, to offer marking it processed.
  const [hasUploadedFolder, setHasUploadedFolder] = useState(false);
  const [pairs, setPairs] = useState<ImagePair[]>([]);
  const [selectedPairId, setSelectedPairId] = useState<string | null>(null);
  const [savedPairIds, setSavedPairIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Saved IDs as they were when the filter was chosen or the folder loaded.
  const [filterSnapshotPairIds, setFilterSnapshotPairIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [gridFocusPairId, setGridFocusPairId] = useState<string | null>(null);
  // Dates saved since the folder was read, so the grid shows them without reloading.
  // Kept apart from `pairs` because replacing the selected pair would reload it in Review.
  const [savedDates, setSavedDates] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [imageNumberInput, setImageNumberInput] = useState("1");
  const [sortBy, setSortBy] = useState<SortOption>("createdAt-asc");
  const [metadata, setMetadata] = useState<MetadataForm>({
    date: defaultDate,
    description: "",
    tags: [],
    location: null,
  });
  const [dateSegments, setDateSegments] = useState(() =>
    parseDateSegments(defaultDate),
  );
  const [isMetadataEntryExpanded, setIsMetadataEntryExpanded] = useState(() => {
    if (typeof window === "undefined") {
      return false;
    }
    return window.sessionStorage.getItem(METADATA_ENTRY_SESSION_KEY) === "true";
  });
  const [recentTags, setRecentTags] = useState<string[]>([]);
  const [immichTags, setImmichTags] = useState<string[]>([]);
  const [immichTagError, setImmichTagError] = useState("");
  const [imageFilter, setImageFilter] = useState<ImageFilter>("all");
  const [status, setStatus] = useState(
    "Choose a directory to begin reviewing images.",
  );
  const [isBusy, setIsBusy] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [rotations, setRotations] = useState<PairRotationState>({
    front: 0,
    back: 0,
  });
  const [isPersistingRotation, setIsPersistingRotation] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [collapsedImageHeight, setCollapsedImageHeight] = useState(() => {
    try {
      const savedHeight = window.localStorage.getItem(
        COLLAPSED_IMAGE_HEIGHT_STORAGE_KEY,
      );
      return savedHeight === null
        ? DEFAULT_COLLAPSED_IMAGE_HEIGHT
        : clampCollapsedImageHeight(Number(savedHeight));
    } catch {
      return DEFAULT_COLLAPSED_IMAGE_HEIGHT;
    }
  });
  const [immichSettings, setImmichSettings] = useState<ImmichSettings>(
    defaultImmichSettings,
  );
  const [immichStatus, setImmichStatus] = useState(DEFAULT_IMMICH_STATUS);
  const [immichOutput, setImmichOutput] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  /** Which job holds isUploading: an Immich upload, or compressing videos without uploading. */
  const [uploadTask, setUploadTask] = useState<"upload" | "compress">("upload");
  const uploadTaskRef = useRef<"upload" | "compress">("upload");
  /** Each video of the current (or last) compression run, with its status and progress. */
  const [compressionItems, setCompressionItems] = useState<
    VideoCompressionItem[]
  >([]);
  /** In-page confirmations (instead of window.confirm, which phones and embedded views handle poorly). */
  const { confirm, confirmDialog } = useConfirm();
  /** The finished compression run shown in the summary overlay, or null when it is closed. */
  const [compressionSummary, setCompressionSummary] = useState<{
    summary: VideoCompressionSummary;
    isCompressOnly: boolean;
  } | null>(null);
  const [isSettingFolderDate, setIsSettingFolderDate] = useState(false);
  const [selectedGridIds, setSelectedGridIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [isSelectedDateModalOpen, setIsSelectedDateModalOpen] = useState(false);
  const [isSetLocationModalOpen, setIsSetLocationModalOpen] = useState(false);
  const [isSettingLocation, setIsSettingLocation] = useState(false);
  const [setLocationFailures, setSetLocationFailures] = useState<string[]>([]);
  const [isAddTagsModalOpen, setIsAddTagsModalOpen] = useState(false);
  const [isAddingTags, setIsAddingTags] = useState(false);
  const [addTagsFailures, setAddTagsFailures] = useState<string[]>([]);
  const [isSetFolderDateModalOpen, setIsSetFolderDateModalOpen] =
    useState(false);
  const [isTogglingDoNotUpload, setIsTogglingDoNotUpload] = useState(false);
  const [doNotUploadError, setDoNotUploadError] = useState<{
    pairId: string;
    message: string;
  } | null>(null);
  const [uploadElapsedSeconds, setUploadElapsedSeconds] = useState(0);
  // Versions of files rewritten since the directory was listed, so their previews are reloaded.
  const [imageVersions, setImageVersions] = useState<Record<string, string>>(
    {},
  );
  // The pair whose pending save has finished, so its images can be shown without stale orientation.
  const [readyPairId, setReadyPairId] = useState<string | null>(null);
  const [pairReloadToken, setPairReloadToken] = useState(0);
  const [pendingSaveCount, setPendingSaveCount] = useState(0);
  const hasUserChangedRef = useRef(false);
  // Incremented on every edit, so a save only marks the form clean if nothing changed meanwhile.
  const editRevisionRef = useRef(0);
  const pairHasSidecarRef = useRef(false);
  const selectedPairIdRef = useRef<string | null>(null);
  const displayPairCountRef = useRef(0);
  // A bulk edit's result, shown instead of the image status when the edited photo is reloaded after it.
  const bulkStatusRef = useRef<string | null>(null);
  const pendingSavesRef = useRef(new Map<string, Promise<boolean>>());
  const unsavedEditsRef = useRef(new Map<string, UnsavedPairEdits>());
  const sidecarPrefetchRef = useRef(
    new Map<string, Promise<[SidecarValues, SidecarValues | null]>>(),
  );
  const leavingSaveRef = useRef<{
    pairId: string;
    operation: Promise<boolean>;
  } | null>(null);
  // A-image rotations chosen in the grid that are not on disk yet, by group ID. The grid and
  // Review show them until the file is rotated.
  const [gridRotations, setGridRotations] = useState<
    ReadonlyMap<string, number>
  >(new Map());
  const gridRotationsRef = useRef(new Map<string, number>());
  // Groups whose grid rotation is queued behind another save and has not started yet.
  const queuedGridRotationsRef = useRef(new Set<string>());
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const dayInputRef = useRef<HTMLInputElement | null>(null);
  const yearInputRef = useRef<HTMLInputElement | null>(null);
  const dateSegmentsRef = useRef(dateSegments);
  const descriptionInputRef = useRef<HTMLTextAreaElement | null>(null);
  // AI descriptions: settings live in this browser only, and the browser calls the user's model server.
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => {
    try {
      return loadAiSettings(window.localStorage);
    } catch {
      return loadAiSettings(null);
    }
  });
  const [isAiSettingsOpen, setIsAiSettingsOpen] = useState(false);
  const [aiGeneration, setAiGeneration] = useState<{
    pairId: string;
    task: AiTask;
    status: string;
  } | null>(null);
  // An AI error or notice is kept with the photo it was about, and shown only while that photo is selected.
  const [aiMessageState, setAiMessageState] = useState<{
    pairId: string | null;
    message: string;
    kind: "error" | "info";
  } | null>(null);
  const setAiDescribeError = (
    message: string | null,
    pairId?: string,
    kind: "error" | "info" = "error",
  ) =>
    setAiMessageState(
      message === null
        ? null
        : { pairId: pairId ?? selectedPairIdRef.current, message, kind },
    );
  const aiAbortRef = useRef<AbortController | null>(null);
  // Tags and a place the AI suggested for one photo; nothing is applied until the user accepts it.
  const [aiSuggestions, setAiSuggestions] = useState<{
    pairId: string;
    tags: string[];
    location: {
      suggestion: AiLocationSuggestion;
      /** The place search's match for the suggested name, or null when it found none. */
      place: Place | null;
    } | null;
  } | null>(null);
  const tagInputRef = useRef<HTMLInputElement | null>(null);
  const immichOutputRef = useRef<HTMLPreElement | null>(null);
  const isImmichOutputFollowingRef = useRef(true);

  // Mirrors savedPairIds synchronously, so a filter change can snapshot a save
  // that finished in the same callback before React re-renders.
  const savedPairIdsRef = useRef<ReadonlySet<string>>(new Set());

  /**
   * Records that the given groups now have a sidecar. The filtered list keeps
   * its snapshot; only the option counts update.
   * @param ids - IDs of the groups that were saved.
   */
  const markPairsSaved = useCallback((ids: readonly string[]) => {
    const current = savedPairIdsRef.current;
    if (ids.every((id) => current.has(id))) {
      return;
    }
    const next = new Set(current);
    for (const id of ids) {
      next.add(id);
    }
    savedPairIdsRef.current = next;
    setSavedPairIds(next);
  }, []);

  /**
   * Clears the saved IDs and the filter snapshot when a folder is (re)loaded.
   */
  const resetSavedPairs = useCallback(() => {
    const empty = new Set<string>();
    savedPairIdsRef.current = empty;
    setSavedPairIds(empty);
    setFilterSnapshotPairIds(empty);
    setSavedDates(new Map());
  }, []);

  const displayPairs = useMemo(
    () => filterImagePairs(pairs, imageFilter, filterSnapshotPairIds),
    [pairs, imageFilter, filterSnapshotPairIds],
  );

  const filterCounts = useMemo(
    () => countImageFilterMatches(pairs, savedPairIds),
    [pairs, savedPairIds],
  );

  const selectedIndex = useMemo(
    () =>
      Math.max(
        displayPairs.findIndex((pair) => pair.id === selectedPairId),
        0,
      ),
    [displayPairs, selectedPairId],
  );

  const selectedPair = useMemo(
    () => displayPairs[selectedIndex] ?? null,
    [displayPairs, selectedIndex],
  );
  // Suggestions for the shown photo, minus tags it has since been given; hidden once nothing is left.
  const visibleAiSuggestions = (() => {
    if (!aiSuggestions || aiSuggestions.pairId !== selectedPair?.id) {
      return null;
    }
    const tags = aiSuggestions.tags.filter(
      (tag) =>
        !metadata.tags.some(
          (selected) =>
            selected.toLocaleLowerCase() === tag.toLocaleLowerCase(),
        ),
    );
    const location = metadata.location ? null : aiSuggestions.location;
    return tags.length || location
      ? { ...aiSuggestions, tags, location }
      : null;
  })();
  const aiMessage =
    aiMessageState &&
    (aiMessageState.pairId === null ||
      aiMessageState.pairId === selectedPair?.id)
      ? aiMessageState
      : null;
  // The live photo whose video is shown instead of its still; moving to another item shows its still again.
  const [liveVideoPairId, setLiveVideoPairId] = useState<string | null>(null);
  const isSelectedVideo = selectedPair?.mediaType === "video";
  const isShowingLiveVideo =
    selectedPair !== null &&
    selectedPair.liveVideoPath !== null &&
    liveVideoPairId === selectedPair.id;
  // Videos are never rotated, and a live photo's still is rotated only while it is shown.
  const canRotateSelectedFront =
    !immichSource && !isSelectedVideo && !isShowingLiveVideo;

  const gridCells = useMemo<ThumbnailGridCell[]>(() => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      return [];
    }
    return displayPairs.map((pair) => ({
      id: pair.id,
      imageLabel: pair.imageLabel,
      date: savedDates.get(pair.id) ?? pair.sidecarDate,
      isPaired: pair.backPath !== null,
      doNotUpload: pair.doNotUpload,
      isUnprocessed: !pair.doNotUpload && !isPairProcessed(pair, savedPairIds),
      // A rotation or save rewrites the file, giving the thumbnail a new URL.
      thumbnailUrl: electronApi.getThumbnailUrl(
        pair.frontPath,
        GRID_THUMBNAIL_SIZE,
        imageVersions[pair.frontPath] ?? pair.frontVersion,
      ),
      rotation: gridRotations.get(pair.id) ?? 0,
      mediaType: pair.mediaType,
      isLivePhoto: pair.liveVideoPath !== null,
      durationSeconds: pair.durationSeconds,
      stackCount: pair.stackedPhotos?.length
        ? pair.stackedPhotos.length + (pair.backPath ? 2 : 1)
        : 0,
    }));
  }, [displayPairs, gridRotations, imageVersions, savedDates, savedPairIds]);

  /**
   * Loads the user's existing Immich tags for the tag typeahead (web app only). A failed lookup leaves the
   * recent-tag suggestions and free entry in place, with the reason shown.
   */
  useEffect(() => {
    if (!isWebApp()) {
      return;
    }
    let isMounted = true;
    // Uses the form's URL and key, which are only saved when an upload starts, so wait for typing to settle.
    const timer = window.setTimeout(() => {
      loadImmichTags({
        serverUrl: immichSettings.serverUrl,
        userApiKey: immichSettings.userApiKey,
      }).then(
        (tags) => {
          if (isMounted) {
            setImmichTags(tags);
            setImmichTagError("");
          }
        },
        (error) => {
          if (isMounted) {
            setImmichTagError(
              error instanceof Error
                ? error.message
                : "Tags could not be loaded.",
            );
          }
        },
      );
    }, 600);
    return () => {
      isMounted = false;
      window.clearTimeout(timer);
    };
  }, [immichSettings.serverUrl, immichSettings.userApiKey]);

  /**
   * Loads the signed-in web user, so the header can show who is signed in and offer sign-out.
   */
  useEffect(() => {
    let isMounted = true;
    void fetchCurrentUser().then((user) => {
      if (isMounted) {
        setCurrentUser(user);
      }
    });
    return () => {
      isMounted = false;
    };
  }, []);

  /**
   * Loads Immich settings from storage on app initialization.
   * Hydrates the immichSettings state and displays any error messages from failed loads.
   */
  useEffect(() => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      return;
    }

    let isMounted = true;

    const hydrateImmichSettings = async () => {
      try {
        const savedSettings = await electronApi.loadImmichSettings();
        if (isMounted) {
          setImmichSettings({
            ...savedSettings,
            videoCompression: {
              ...DEFAULT_VIDEO_COMPRESSION,
              ...savedSettings.videoCompression,
            },
          });
        }
      } catch (error) {
        if (isMounted) {
          setImmichStatus(
            error instanceof Error
              ? error.message
              : "Unable to load the saved Immich settings.",
          );
        }
      }
    };

    void hydrateImmichSettings();
    return () => {
      isMounted = false;
    };
  }, []);

  /**
   * Persists the expanded/collapsed state of the metadata entry panel to sessionStorage.
   */
  useEffect(() => {
    window.sessionStorage.setItem(
      METADATA_ENTRY_SESSION_KEY,
      String(isMetadataEntryExpanded),
    );
  }, [isMetadataEntryExpanded]);

  /**
   * Persists the collapsed image height preference to localStorage so it survives restarts.
   */
  useEffect(() => {
    try {
      window.localStorage.setItem(
        COLLAPSED_IMAGE_HEIGHT_STORAGE_KEY,
        String(collapsedImageHeight),
      );
    } catch {
      // Storage can be unavailable; the slider still works for this session.
    }
  }, [collapsedImageHeight]);

  /**
   * Sets up an event listener for Immich upload progress updates.
   * Updates the immichOutput and immichStatus states when progress events occur.
   */
  useEffect(() => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      return;
    }

    return electronApi.onImmichUploadProgress((progress) => {
      if (progress.output !== undefined) {
        setImmichOutput(progress.output);
      }
      const compressionEvent = progress.compression;
      if (compressionEvent) {
        setCompressionItems((current) =>
          applyVideoCompressionProgress(current, compressionEvent),
        );
      }
      setImmichStatus(
        progress.phase !== "compressing"
          ? "Immich is processing the selected directory..."
          : uploadTaskRef.current === "compress"
            ? "Compressing videos (no upload)..."
            : "Compressing videos before the upload...",
      );
    });
  }, []);

  /**
   * Starts a timer to track upload elapsed time when uploading is in progress.
   * Updates the uploadElapsedSeconds state every second while isUploading is true.
   */
  useEffect(() => {
    if (!isUploading) {
      return;
    }

    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setUploadElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isUploading]);

  /**
   * Auto-scrolls the immichOutput element to the bottom when new output is available.
   */
  useEffect(() => {
    const outputElement = immichOutputRef.current;
    if (outputElement && isImmichOutputFollowingRef.current) {
      outputElement.scrollTop = outputElement.scrollHeight;
    }
  }, [immichOutput]);

  const toggleExpanded = useCallback(() => {
    setIsExpanded((current) => !current);
  }, []);

  /**
   * Records an edit to the current pair, so it is saved when the user moves on.
   */
  const markUserChanged = useCallback(() => {
    hasUserChangedRef.current = true;
    editRevisionRef.current += 1;
  }, []);

  /**
   * Grows or shrinks the Description box to fit its text, whenever the text or the shown photo changes and
   * when the window is resized (which changes where lines wrap).
   */
  useLayoutEffect(() => {
    const textarea = descriptionInputRef.current;
    if (textarea) {
      fitTextareaToContent(textarea);
    }
  }, [metadata.description, selectedPair?.id, viewMode]);

  // Refit whenever the box's width changes (window resizes and the column's width animation), since that
  // changes where lines wrap. Height-only changes, including our own, are ignored.
  useEffect(() => {
    const textarea = descriptionInputRef.current;
    if (!textarea || typeof ResizeObserver === "undefined") {
      return;
    }
    let lastWidth = textarea.clientWidth;
    const observer = new ResizeObserver(() => {
      if (textarea.clientWidth !== lastWidth) {
        lastWidth = textarea.clientWidth;
        fitTextareaToContent(textarea);
      }
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [viewMode, selectedPair?.id]);

  /**
   * Keeps the selected pair's id in a ref, so background saves can tell whether their pair is still shown.
   */
  useEffect(() => {
    selectedPairIdRef.current = selectedPair?.id ?? null;
    displayPairCountRef.current = displayPairs.length;
  }, [displayPairs.length, selectedPair?.id]);

  // Stop an AI request still running when the app closes.
  useEffect(() => () => aiAbortRef.current?.abort(), []);

  /**
   * Records a write to a group's files as its latest pending save, so the next save of the group
   * runs after it, Review waits for it before showing the group, and quitting waits for it.
   * @param pairId - The ID of the image group being written.
   * @param operation - The write, which resolves to whether it succeeded.
   */
  const trackPairOperation = useCallback(
    (pairId: string, operation: Promise<boolean>) => {
      pendingSavesRef.current.set(pairId, operation);
      setPendingSaveCount(pendingSavesRef.current.size);
      void operation.then(() => {
        if (pendingSavesRef.current.get(pairId) === operation) {
          pendingSavesRef.current.delete(pairId);
        }
        setPendingSaveCount(pendingSavesRef.current.size);
      });
    },
    [],
  );

  /**
   * Saves a pair's metadata and applies its pending rotations without blocking the UI.
   * Saves of the same pair run in order. The returned promise never rejects; it resolves to whether the save succeeded.
   * A failed save names the image in the status line and keeps its values (and any rotation not yet applied),
   * so reopening the pair shows the user's edits.
   * @param pair - The pair to save.
   * @param formValues - The pair's form values.
   * @param pairRotations - The rotations to apply to the files (zero to save metadata only).
   * @param editRevision - The edit revision the form values belong to.
   * @returns Whether the save succeeded.
   */
  const startPairSave = useCallback(
    (
      pair: ImagePair,
      formValues: MetadataForm,
      pairRotations: PairRotationState,
      editRevision: number,
    ) => {
      const electronApi = getPhotoApi();
      if (!electronApi) {
        return Promise.resolve(false);
      }

      const appliesRotation =
        pairRotations.front !== 0 || pairRotations.back !== 0;
      const previousSave =
        pendingSavesRef.current.get(pair.id) ?? Promise.resolve(true);
      sidecarPrefetchRef.current.delete(pair.id);

      const operation = previousSave.then(async () => {
        try {
          const result = await electronApi.saveMetadata({
            frontPath: pair.frontPath,
            backPath: pair.backPath,
            date: formValues.date,
            description: formValues.description,
            tags: formValues.tags,
            location: formValues.location,
            frontRotation: pairRotations.front,
            backRotation: pairRotations.back,
          });
          const updatedVersions = getUpdatedImageVersions(result.results);
          if (Object.keys(updatedVersions).length) {
            setImageVersions((current) => ({ ...current, ...updatedVersions }));
          }
          if (result.sidecarWritten) {
            const savedDate = formValues.date.slice(0, 10);
            setSavedDates((current) =>
              current.get(pair.id) === savedDate
                ? current
                : new Map(current).set(pair.id, savedDate),
            );
          }

          const remainingRotations = getRemainingRotations(
            pairRotations,
            result.results,
          );
          if (!pair.hasSidecar) {
            markPairsSaved([pair.id]);
          }
          if (selectedPairIdRef.current === pair.id) {
            pairHasSidecarRef.current = true;
            if (appliesRotation) {
              setRotations(remainingRotations);
            }
            if (result.ok && editRevisionRef.current === editRevision) {
              hasUserChangedRef.current = false;
            }
          }

          if (result.ok) {
            unsavedEditsRef.current.delete(pair.id);
            return true;
          }

          unsavedEditsRef.current.set(pair.id, {
            imageLabel: pair.imageLabel,
            formValues,
            rotations: remainingRotations,
          });
          setStatus(
            describeSaveFailure(
              pair.imageLabel,
              result.results
                .filter((imageResult) => !imageResult.ok)
                .map((imageResult) => imageResult.error),
            ),
          );
          return false;
        } catch (error) {
          unsavedEditsRef.current.set(pair.id, {
            imageLabel: pair.imageLabel,
            formValues,
            rotations: pairRotations,
          });
          setStatus(
            describeSaveFailure(pair.imageLabel, [
              error instanceof Error ? error.message : undefined,
            ]),
          );
          return false;
        }
      });

      trackPairOperation(pair.id, operation);
      return operation;
    },
    [markPairsSaved, trackPairOperation],
  );

  /**
   * Rotates a group's A image from the grid. The thumbnail turns at once; the file is rotated in
   * the background, after any save of the same group, and clicks made before it starts are
   * combined into one rotation. Only the image is rewritten: the grid never writes a sidecar,
   * so rotating does not record a date the user never chose.
   * @param pairId - The ID of the image group to rotate.
   * @param delta - The rotation change in degrees (±90).
   */
  const rotateFromGrid = useCallback(
    (pairId: string, delta: number) => {
      const electronApi = getPhotoApi();
      const pair = pairs.find((candidate) => candidate.id === pairId);
      if (!electronApi || !pair || isUploading || immichSource) {
        return;
      }

      const pendingRotations = gridRotationsRef.current;
      const setPendingRotation = (rotation: number) => {
        if (rotation) {
          pendingRotations.set(pairId, rotation);
        } else {
          pendingRotations.delete(pairId);
        }
        setGridRotations(new Map(pendingRotations));
      };
      setPendingRotation(
        normalizeRotation((pendingRotations.get(pairId) ?? 0) + delta),
      );

      // A rotation that has not started yet applies the latest angle when it runs.
      if (queuedGridRotationsRef.current.has(pairId)) {
        return;
      }
      queuedGridRotationsRef.current.add(pairId);

      const previousSave =
        pendingSavesRef.current.get(pairId) ?? Promise.resolve(true);
      const operation = previousSave.then(async () => {
        queuedGridRotationsRef.current.delete(pairId);
        const rotation = pendingRotations.get(pairId) ?? 0;
        if (!rotation) {
          return true;
        }

        let error: string | undefined;
        try {
          const result = await electronApi.applyImageRotations({
            frontPath: pair.frontPath,
            backPath: null,
            frontRotation: rotation,
            backRotation: 0,
          });
          const frontResult = result.results.find(
            (imageResult) => imageResult.field === "front",
          );
          if (frontResult?.ok) {
            const { version } = frontResult;
            if (version) {
              setImageVersions((current) => ({
                ...current,
                [pair.frontPath]: version,
              }));
            }
          } else {
            error = frontResult?.error ?? "The image was not rotated.";
          }
        } catch (rotationError) {
          error =
            rotationError instanceof Error
              ? rotationError.message
              : "The image was not rotated.";
        }

        // Clicks made while this rotation ran stay pending for the next one.
        setPendingRotation(
          normalizeRotation((pendingRotations.get(pairId) ?? 0) - rotation),
        );
        if (error) {
          setStatus(`Could not rotate ${pair.imageLabel}: ${error}`);
        }
        // A failure is reported here, so later saves of this group still go ahead.
        return true;
      });
      trackPairOperation(pairId, operation);
    },
    [immichSource, isUploading, pairs, trackPairOperation],
  );

  /**
   * Waits until every pending save has finished.
   * @returns The labels of images whose changes could not be saved (empty when all saves succeeded).
   */
  const waitForPendingSaves = useCallback(async () => {
    while (pendingSavesRef.current.size) {
      await Promise.all(pendingSavesRef.current.values());
    }
    return Array.from(
      unsavedEditsRef.current.values(),
      (edits) => edits.imageLabel,
    );
  }, []);

  /**
   * Saves the selected pair when it has changes, a pending rotation, or no sidecar yet; otherwise writes nothing.
   * @param formValues - The metadata form values to persist. If not provided, uses the current metadata state.
   * @param options - Set wait to false to save in the background and return as soon as the date is validated.
   * @returns False when the date is invalid or (when waiting) the save failed.
   */
  const persistCurrentPair = useCallback(
    async (
      formValues: MetadataForm = metadata,
      { wait = true }: { wait?: boolean } = {},
    ) => {
      if (!selectedPair || !isHydrated) {
        return true;
      }

      const leavingSave = leavingSaveRef.current;
      if (leavingSave?.pairId === selectedPair.id) {
        return wait ? leavingSave.operation : true;
      }

      if (!toIsoDate(dateSegmentsRef.current)) {
        setStatus("Enter a valid month, day, and year before saving.");
        return false;
      }

      if (!getPhotoApi()) {
        setStatus("This application must run inside Electron.");
        return false;
      }

      if (
        !needsSaveOnLeave({
          hasUserChanged: hasUserChangedRef.current,
          rotations,
          hasSidecar: pairHasSidecarRef.current,
        })
      ) {
        return wait
          ? ((await pendingSavesRef.current.get(selectedPair.id)) ?? true)
          : true;
      }

      const operation = startPairSave(
        selectedPair,
        formValues,
        rotations,
        editRevisionRef.current,
      );
      const nextLeavingSave = { pairId: selectedPair.id, operation };
      leavingSaveRef.current = nextLeavingSave;
      void operation.then(() => {
        if (leavingSaveRef.current === nextLeavingSave) {
          leavingSaveRef.current = null;
        }
      });

      if (!wait) {
        return true;
      }

      setIsPersistingRotation(true);
      try {
        return await operation;
      } finally {
        setIsPersistingRotation(false);
      }
    },
    [isHydrated, metadata, rotations, selectedPair, startPairSave],
  );

  /**
   * Saves the reviewed pair before the image list changes. No metadata is saved from the grid:
   * its only edits are rotations, which are written as they are made, and Review's edits are
   * saved on the way back to the grid. Saving there would write a default date for an image
   * the user never opened.
   * @returns True when it is safe to continue.
   */
  const persistReviewedPair = useCallback(
    () =>
      viewMode === "review" ? persistCurrentPair() : Promise.resolve(true),
    [persistCurrentPair, viewMode],
  );

  /**
   * Navigates to a specific image index, saving the current pair in the background.
   * Only an invalid date blocks moving on; a failed save is reported in the status line.
   * @param nextIndex - The target zero-based image index to navigate to.
   * @param formValues - Optional metadata form values to persist before navigating.
   */
  const navigateToIndex = useCallback(
    async (nextIndex: number, formValues?: MetadataForm) => {
      const boundedIndex = Math.min(
        Math.max(nextIndex, 0),
        displayPairs.length - 1,
      );

      if (boundedIndex === selectedIndex || isUploading || !isHydrated) {
        return;
      }

      // The save runs in the background; only an invalid date blocks moving on.
      const nextPair = displayPairs[boundedIndex];
      if (
        !nextPair ||
        !(await persistCurrentPair(formValues, { wait: false }))
      ) {
        return;
      }

      setImageNumberInput(String(boundedIndex + 1));
      setIsHydrated(false);
      setSelectedPairId(nextPair.id);
    },
    [displayPairs, isHydrated, isUploading, persistCurrentPair, selectedIndex],
  );

  /**
   * Loads metadata from XMP sidecar files when the selected pair changes.
   * Waits for the pair's own pending save first, then uses prefetched sidecar values when available.
   * Unsaved values from a failed save take precedence over the sidecar.
   */
  useEffect(() => {
    const electronApi = getPhotoApi();
    if (!selectedPair || !electronApi) {
      return;
    }

    let isMounted = true;
    const pair = selectedPair;
    const imageStatus = formatImageStatus(
      selectedIndex,
      // Read from a ref: more photos arriving must not reload the open photo and discard what is typed.
      displayPairCountRef.current,
      pair.imageLabel,
    );

    const applyLoadedValues = (
      values: MetadataForm,
      pairRotations: PairRotationState,
      hasChanges: boolean,
      statusMessage: string,
    ) => {
      hasUserChangedRef.current = hasChanges;
      setMetadata(values);
      const loadedSegments = parseDateSegments(values.date);
      dateSegmentsRef.current = loadedSegments;
      setDateSegments(loadedSegments);
      setRotations(pairRotations);
      setIsHydrated(true);
      setStatus(bulkStatusRef.current ?? statusMessage);
      bulkStatusRef.current = null;
    };

    const loadMetadataFromSidecar = async () => {
      await pendingSavesRef.current.get(pair.id);
      if (!isMounted) {
        return;
      }
      setReadyPairId(pair.id);

      const unsavedEdits = unsavedEditsRef.current.get(pair.id);
      const otherUnsavedImages = describeUnsavedImages(
        Array.from(unsavedEditsRef.current)
          .filter(([pairId]) => pairId !== pair.id)
          .map(([, edits]) => edits.imageLabel),
      );
      const unsavedStatus = unsavedEdits
        ? " Changes to this image are not saved yet."
        : "";

      try {
        const prefetchedSidecars = sidecarPrefetchRef.current.get(pair.id);
        sidecarPrefetchRef.current.delete(pair.id);
        const [frontXmpValues, backXmpValues] = await (prefetchedSidecars ??
          readPairSidecars(electronApi, pair));

        if (!isMounted) {
          return;
        }

        pairHasSidecarRef.current = frontXmpValues.hasSidecar;
        setUnreadablePairId(null);
        setHasStoredLocation(Boolean(frontXmpValues.location));
        const loadedTags = frontXmpValues.tags ?? [];
        setRecentTags((current) => [
          ...loadedTags,
          ...current.filter(
            (tag) =>
              !loadedTags.some(
                (loadedTag) =>
                  loadedTag.toLocaleLowerCase() === tag.toLocaleLowerCase(),
              ),
          ),
        ]);
        applyLoadedValues(
          unsavedEdits?.formValues ?? {
            date: frontXmpValues.date
              ? frontXmpValues.date.slice(0, 10)
              : defaultDate,
            description: frontXmpValues.description ?? "",
            tags: loadedTags,
            location: frontXmpValues.location ?? null,
          },
          unsavedEdits?.rotations ?? {
            front: normalizeRotation(frontXmpValues.rotation ?? 0),
            back: normalizeRotation(backXmpValues?.rotation ?? 0),
          },
          Boolean(unsavedEdits),
          `${imageStatus}${unsavedStatus}${otherUnsavedImages}`,
        );
      } catch {
        if (!isMounted) {
          return;
        }

        // Treat an unreadable sidecar as existing, so leaving the pair unchanged does not overwrite it.
        pairHasSidecarRef.current = true;
        setHasStoredLocation(false);
        setUnreadablePairId(isImmichPath(pair.frontPath) ? pair.id : null);
        applyLoadedValues(
          unsavedEdits?.formValues ?? {
            date: defaultDate,
            description: "",
            tags: [],
            location: null,
          },
          unsavedEdits?.rotations ?? { front: 0, back: 0 },
          Boolean(unsavedEdits),
          `${imageStatus} Unable to read saved metadata.${unsavedStatus}${otherUnsavedImages}`,
        );
      }
    };

    void loadMetadataFromSidecar();

    return () => {
      isMounted = false;
    };
  }, [pairReloadToken, selectedIndex, selectedPair]);

  /**
   * Prefetches the neighbouring pairs' images and sidecar metadata once the current pair is shown.
   * Pairs with a pending save are skipped; they are loaded after their save finishes.
   */
  useEffect(() => {
    const electronApi = getPhotoApi();
    if (!electronApi || !selectedPair || !isHydrated) {
      return;
    }

    const neighbours = [
      displayPairs[selectedIndex + 1],
      displayPairs[selectedIndex - 1],
    ].filter((pair): pair is ImagePair => Boolean(pair));
    const neighbourIds = new Set(neighbours.map((pair) => pair.id));
    for (const pairId of sidecarPrefetchRef.current.keys()) {
      if (!neighbourIds.has(pairId)) {
        sidecarPrefetchRef.current.delete(pairId);
      }
    }

    const timer = window.setTimeout(() => {
      for (const pair of neighbours) {
        if (pendingSavesRef.current.has(pair.id)) {
          continue;
        }

        if (!sidecarPrefetchRef.current.has(pair.id)) {
          const request = readPairSidecars(electronApi, pair);
          sidecarPrefetchRef.current.set(pair.id, request);
          request.catch(() => {
            if (sidecarPrefetchRef.current.get(pair.id) === request) {
              sidecarPrefetchRef.current.delete(pair.id);
            }
          });
        }

        const images: [string | null, string | null][] = [
          [pair.frontPath, pair.frontVersion],
          [pair.backPath, pair.backVersion],
        ];
        for (const [filePath, listedVersion] of images) {
          if (!filePath) {
            continue;
          }
          void electronApi
            .getPreviewDataUrl(
              filePath,
              imageVersions[filePath] ?? listedVersion ?? "",
            )
            .then((url) => {
              if (url) {
                const preloadedImage = new Image();
                preloadedImage.src = url;
              }
            })
            .catch(() => {
              // Prefetching is optional; the image loads normally when the pair is opened.
            });
        }
      }
    }, 150);

    return () => window.clearTimeout(timer);
  }, [displayPairs, imageVersions, isHydrated, selectedIndex, selectedPair]);

  /**
   * Warns before leaving the web app while saves are pending or have failed,
   * or while the current pair has edits that have not been saved yet.
   * The desktop app instead waits for pending writes before it quits.
   */
  useEffect(() => {
    if (!isWebApp()) {
      return;
    }

    const warnAboutPendingSaves = (event: BeforeUnloadEvent) => {
      if (
        pendingSavesRef.current.size ||
        unsavedEditsRef.current.size ||
        hasUserChangedRef.current
      ) {
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", warnAboutPendingSaves);
    return () =>
      window.removeEventListener("beforeunload", warnAboutPendingSaves);
  }, []);

  /**
   * Focuses the date input field when the component becomes hydrated and a pair is selected.
   */
  useEffect(() => {
    if (!selectedPair || !isHydrated || viewMode !== "review") {
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      dateInputRef.current?.focus();
      dateInputRef.current?.select();
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [isHydrated, selectedPair, viewMode]);

  /**
   * Rotates an image by a given delta value (in 90-degree increments).
   * The rotation is shown with CSS straight away and written to the file when the pair is left.
   * Does not apply rotation if already persisting, uploading, or not hydrated.
   * @param field - Which image to rotate ("front" or "back").
   * @param delta - The rotation change in degrees (typically Â±90).
   */
  const rotateImage = useCallback(
    (field: RotationField, delta: number) => {
      if (
        isPersistingRotation ||
        isUploading ||
        !isHydrated ||
        immichSource !== null ||
        (field === "front" && !canRotateSelectedFront)
      ) {
        return;
      }

      markUserChanged();
      setRotations((current) => ({
        ...current,
        [field]: normalizeRotation(current[field] + delta),
      }));
    },
    [
      canRotateSelectedFront,
      immichSource,
      isHydrated,
      isPersistingRotation,
      isUploading,
      markUserChanged,
    ],
  );

  /**
   * Flags the selected group "Do not upload", or clears the flag, by renaming its files.
   * Unsaved metadata edits and rotations are saved first, so they land on the old file names
   * before the rename. The pair is then replaced in place with its new paths, keeping it selected.
   */
  const toggleDoNotUpload = useCallback(async () => {
    const electronApi = getPhotoApi();
    if (
      !electronApi ||
      !selectedPair ||
      immichSource ||
      isTogglingDoNotUpload ||
      isPersistingRotation ||
      isUploading ||
      !isHydrated
    ) {
      return;
    }

    const pair = selectedPair;
    setIsTogglingDoNotUpload(true);
    setDoNotUploadError(null);

    try {
      const hasPendingChanges =
        hasUserChangedRef.current ||
        rotations.front !== 0 ||
        rotations.back !== 0;
      if (hasPendingChanges && !(await persistCurrentPair())) {
        setDoNotUploadError({
          pairId: pair.id,
          message:
            "The flag was not changed because unsaved changes could not be saved.",
        });
        return;
      }

      // Renaming must not race a background save that still targets the old file names.
      if (!(await (pendingSavesRef.current.get(pair.id) ?? true))) {
        setDoNotUploadError({
          pairId: pair.id,
          message:
            "The flag was not changed because unsaved changes could not be saved.",
        });
        return;
      }

      const result = await electronApi.setDoNotUpload({
        frontPath: pair.frontPath,
        backPath: pair.backPath,
        value: !pair.doNotUpload,
        relativeDirectory: pair.relativeDirectory,
      });
      setPairs((current) =>
        current.map((candidate) =>
          candidate.id === pair.id
            ? {
                ...candidate,
                id: result.id,
                imageLabel: result.imageLabel,
                frontPath: result.frontPath,
                backPath: result.backPath,
                frontVersion: result.frontVersion,
                backVersion: result.backVersion,
                liveVideoPath: result.liveVideoPath,
                liveVideoVersion: result.liveVideoVersion,
                doNotUpload: result.doNotUpload,
                excludeMismatch: result.excludeMismatch,
              }
            : candidate,
        ),
      );
      setSavedDates((current) => renameMapKey(current, pair.id, result.id));
      // The pair id comes from the file name, so follow the renamed pair.
      setSelectedPairId(result.id);
    } catch (error) {
      setDoNotUploadError({
        pairId: pair.id,
        message:
          error instanceof Error
            ? error.message
            : "Unable to change the Do not upload flag.",
      });
    } finally {
      setIsTogglingDoNotUpload(false);
    }
  }, [
    immichSource,
    isHydrated,
    isPersistingRotation,
    isTogglingDoNotUpload,
    isUploading,
    persistCurrentPair,
    rotations,
    selectedPair,
  ]);

  /**
   * Handles keyboard events for navigation and image rotation hotkeys (q, w, e, r, arrow keys).
   * Rotates images on Q/W/E/R or navigates with arrow keys when inputs are not focused.
   */
  useEffect(() => {
    /**
     * Handles keyboard events for image rotation hotkeys (q/w/e/r) and navigation (arrow keys).
     * Does nothing when inputs are focused or during busy operations.
     */
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName ?? "";
      const key = event.key.toLowerCase();
      const isRotationHotkeyBlocked =
        target === descriptionInputRef.current ||
        target === tagInputRef.current ||
        // Text fields in the Additional Details row (tag typeahead, location search) keep their keystrokes.
        Boolean(
          target?.closest(
            ".immich-content input, .additional-details input[type='text'], .additional-details textarea",
          ),
        );

      // Review shortcuts act on the selected image, which the grid does not show.
      if (
        viewMode !== "review" ||
        isPersistingRotation ||
        isUploading ||
        !isHydrated
      ) {
        return;
      }

      // Space toggles "Do not upload" except where it types text or activates a control.
      const isDoNotUploadHotkeyBlocked =
        isRotationHotkeyBlocked ||
        event.repeat ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        ["BUTTON", "SELECT", "TEXTAREA", "SUMMARY", "A"].includes(tagName) ||
        (tagName === "INPUT" &&
          ["checkbox", "radio", "range"].includes(
            (target as HTMLInputElement).type,
          )) ||
        Boolean(target?.closest("dialog"));
      if (key === " " && !isDoNotUploadHotkeyBlocked) {
        event.preventDefault();
        void toggleDoNotUpload();
        return;
      }

      if (!isRotationHotkeyBlocked) {
        if (key === "q") {
          event.preventDefault();
          rotateImage("front", -90);
          return;
        }

        if (key === "w") {
          event.preventDefault();
          rotateImage("front", 90);
          return;
        }

        if (selectedPair?.backPath) {
          if (key === "e") {
            event.preventDefault();
            rotateImage("back", -90);
            return;
          }

          if (key === "r") {
            event.preventDefault();
            rotateImage("back", 90);
            return;
          }
        }
      }

      if (["INPUT", "TEXTAREA", "SELECT"].includes(tagName)) {
        return;
      }

      if (key === "arrowleft") {
        event.preventDefault();
        void navigateToIndex(selectedIndex - 1);
      }

      if (key === "arrowright") {
        event.preventDefault();
        void navigateToIndex(selectedIndex + 1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    isPersistingRotation,
    isHydrated,
    isUploading,
    navigateToIndex,
    rotateImage,
    selectedIndex,
    selectedPair?.backPath,
    toggleDoNotUpload,
    viewMode,
  ]);

  /**
   * Updates a metadata form field value (date or description).
   * Marks the current pair as having user changes that need to be persisted.
   * @param field - The field to update ("date" or "description").
   * @param value - The new value for the field.
   */
  const updateFormField = (field: "date" | "description", value: string) => {
    markUserChanged();
    setMetadata((current) => ({ ...current, [field]: value }));
  };

  /**
   * Saves the AI description settings in this browser.
   * @param settings - The settings from the AI settings dialog.
   */
  const handleSaveAiSettings = (settings: AiSettings) => {
    setAiSettings(settings);
    setIsAiSettingsOpen(false);
    setAiDescribeError(null);
    try {
      saveAiSettings(window.localStorage, settings);
    } catch {
      setAiDescribeError(
        "The AI settings could not be saved in this browser, so they last until the page is closed.",
      );
    }
  };

  /**
   * Runs one AI task on the selected photo with the user's own vision model. The back of the photo (if any)
   * is sent too, for notes written on it, and the existing description is sent as context.
   * - "description" puts a new description in the Description field, where it can be edited and is saved
   *   like typed text. Tags and location are left alone.
   * - "suggestions" suggests tags, limited to tags that already exist, and a location when the model is
   *   confident, for the user to accept. The description is left alone.
   * The AI runs entirely in the browser: the photo goes from the page straight to the model server. Only a
   * suggested place name is looked up with the app's place search. Clicking while a task runs cancels it.
   * @param task - Which task to run.
   */
  const handleAiTask = async (task: AiTask) => {
    const pair = selectedPair;
    if (!pair || pair.mediaType === "video") {
      return;
    }
    if (aiGeneration) {
      aiAbortRef.current?.abort();
      return;
    }
    if (!isAiConfigured(aiSettings)) {
      setIsAiSettingsOpen(true);
      return;
    }

    const controller = new AbortController();
    aiAbortRef.current = controller;
    setAiDescribeError(null);
    if (task === "suggestions") {
      setAiSuggestions((current) =>
        current?.pairId === pair.id ? null : current,
      );
    }
    setAiGeneration({ pairId: pair.id, task, status: "Preparing the photo…" });
    const updateStatus = (status: string) =>
      setAiGeneration((current) =>
        current?.pairId === pair.id ? { ...current, status } : current,
      );

    try {
      const sides: [string, string | null][] = [
        [pair.frontPath, pair.frontVersion],
      ];
      if (pair.backPath) {
        sides.push([pair.backPath, pair.backVersion]);
      }
      const imageDataUrls = await Promise.all(
        sides.map(async ([filePath, listedVersion]) => {
          const version = imageVersions[filePath] ?? listedVersion ?? "";
          const electronApi = getPhotoApi();
          const previewUrl = electronApi
            ? (await electronApi.getPreviewDataUrl(filePath, version)) ||
              toFileUrl(filePath)
            : toFileUrl(filePath);
          return imageUrlToJpegDataUrl(previewUrl);
        }),
      );
      const analysis = await analyzeImage({
        settings: aiSettings,
        task,
        imageDataUrls,
        existingDescription: metadata.description,
        knownTags: mergeTagSources(immichTags, recentTags),
        selectedTags: metadata.tags,
        signal: controller.signal,
        onStatus: updateStatus,
      });
      // Only use the answer if the same photo is still shown.
      if (selectedPairIdRef.current !== pair.id) {
        return;
      }
      if (task === "description") {
        updateFormField("description", analysis.description);
        return;
      }

      // A place is only suggested when the photo has none yet and the place search can find it.
      let location: NonNullable<typeof aiSuggestions>["location"] = null;
      const electronApi = getPhotoApi();
      if (analysis.location && !metadata.location && electronApi) {
        updateStatus("Finding the place…");
        const places = await electronApi
          .searchPlaces(analysis.location.name)
          .catch(() => []);
        location = { suggestion: analysis.location, place: places[0] ?? null };
      }
      if (selectedPairIdRef.current !== pair.id) {
        return;
      }
      if (analysis.tags.length || location) {
        setAiSuggestions({ pairId: pair.id, tags: analysis.tags, location });
      } else {
        setAiDescribeError(
          "No existing tags fit this photo, and the model could not identify the place with confidence.",
          pair.id,
          "info",
        );
      }
    } catch (error) {
      if (selectedPairIdRef.current === pair.id) {
        setAiDescribeError(
          error instanceof AiDescribeError
            ? error.message
            : `The AI request failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
          pair.id,
        );
      }
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      setAiGeneration(null);
    }
  };

  /**
   * Adds AI-suggested tags to the photo and removes them from the suggestions.
   * @param tags - The suggested tags to add; they are all existing tags.
   */
  const acceptAiTags = (tags: string[]) => {
    const missing = tags.filter(
      (tag) =>
        !metadata.tags.some(
          (selected) =>
            selected.toLocaleLowerCase() === tag.toLocaleLowerCase(),
        ),
    );
    if (missing.length) {
      updateTags([...metadata.tags, ...missing]);
    }
    setAiSuggestions((current) =>
      current
        ? {
            ...current,
            tags: current.tags.filter((tag) => !tags.includes(tag)),
          }
        : current,
    );
  };

  /**
   * Sets the photo's location to the AI-suggested place and adds it to the recent places.
   * @param place - The place search's match for the suggestion.
   */
  const acceptAiLocation = (place: Place) => {
    updateLocation(toPlaceLocation(place));
    void getPhotoApi()
      ?.rememberPlace(place)
      .catch(() => {
        // The recent places list is a convenience; the location is set either way.
      });
    setAiSuggestions((current) =>
      current ? { ...current, location: null } : current,
    );
  };

  /**
   * Updates the tags array for the current pair's metadata.
   * Marks the current pair as having user changes that need to be persisted.
   * @param tags - The new array of tag strings.
   */
  const updateTags = (tags: string[]) => {
    markUserChanged();
    setMetadata((current) => ({ ...current, tags }));
  };

  /**
   * Sets or clears the current pair's location, which is saved with the rest of its metadata.
   * @param location - The chosen place, or null to remove it.
   */
  const updateLocation = (location: PlaceLocation | null) => {
    markUserChanged();
    setMetadata((current) => ({ ...current, location }));
  };

  /**
   * Adds a new tag from user input to the current pair's metadata if it doesn't already exist.
   * Moves the added tag to the front of recent tags and clears the input field.
   */
  const addTag = (newTag: string) => {
    const tag = newTag.trim();
    if (!tag) {
      return;
    }

    const isAlreadySelected = metadata.tags.some(
      (selectedTag) =>
        selectedTag.toLocaleLowerCase() === tag.toLocaleLowerCase(),
    );
    if (!isAlreadySelected) {
      updateTags([...metadata.tags, tag]);
    }

    setRecentTags((current) => [
      tag,
      ...current.filter(
        (recentTag) =>
          recentTag.toLocaleLowerCase() !== tag.toLocaleLowerCase(),
      ),
    ]);
  };

  /**
   * Toggles a tag in the selected tags array - removes it if present, adds it if absent.
   * @param tag - The tag string to toggle (add or remove).
   */
  const toggleTag = (tag: string) => {
    const selectedTagIndex = metadata.tags.findIndex(
      (selectedTag) =>
        selectedTag.toLocaleLowerCase() === tag.toLocaleLowerCase(),
    );
    updateTags(
      selectedTagIndex === -1
        ? [...metadata.tags, tag]
        : metadata.tags.filter((_, index) => index !== selectedTagIndex),
    );
  };

  /**
   * Updates date segment values (month/day/year) and synchronizes with the metadata date field.
   * When a complete valid date is entered, the date form field is updated accordingly.
   * @param next - The updated date segments object with month, day, and year digits.
   */
  const updateDateSegments = (next: DateSegments) => {
    dateSegmentsRef.current = next;
    setDateSegments(next);
    const nextDate = toIsoDate(next);
    if (nextDate && nextDate !== metadata.date) {
      updateFormField("date", nextDate);
    }
  };

  /**
   * Handles individual date segment (month/day/year) input changes with digit validation and focus jumping.
   * Automatically moves focus to the next field when a valid partial value is entered.
   * @param field - The date segment field that changed ("month", "day", or "year").
   * @param value - The new digit string value for the field.
   */
  const handleDateSegmentChange = (
    field: keyof DateSegments,
    value: string,
  ) => {
    const digits = value.replace(/\D/g, "").slice(0, field === "year" ? 4 : 2);
    const next = { ...dateSegmentsRef.current, [field]: digits };
    updateDateSegments(next);

    // Advance once the segment is complete, including single digits that cannot start a
    // valid two-digit value (e.g. "3" for March); blur pads them to two digits.
    const segmentNumber = Number(digits);
    const isMonthComplete =
      digits.length === 2
        ? segmentNumber >= 1 && segmentNumber <= 12
        : segmentNumber >= 2;
    const isDayComplete =
      digits.length === 2
        ? segmentNumber >= 1 && segmentNumber <= 31
        : segmentNumber >= 4;
    if (field === "month" && digits && isMonthComplete) {
      dayInputRef.current?.focus();
    } else if (field === "day" && digits && isDayComplete) {
      yearInputRef.current?.focus();
    }
  };

  /**
   * Handles keyboard events for the image number navigation input field.
   * Navigates to the specified image index when Enter is pressed with a valid number.
   * @param event - The React keyboard event containing the key pressed.
   */
  const handleImageNumberKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.key !== "Enter") {
      return;
    }

    event.preventDefault();
    const imageNumber = Number(imageNumberInput);
    if (
      !Number.isInteger(imageNumber) ||
      imageNumber < 1 ||
      imageNumber > displayPairs.length
    ) {
      setStatus(`Enter an image number from 1 to ${displayPairs.length}.`);
      return;
    }

    void navigateToIndex(imageNumber - 1);
  };

  /**
   * Validates and completes a date segment value on blur by filling missing digits with defaults.
   * Updates the metadata date field if the resulting ISO date differs from the current value.
   * @param field - The date segment that lost focus ("month", "day", or "year").
   */
  const handleDateSegmentBlur = (field: keyof DateSegments) => {
    const current = dateSegmentsRef.current;
    const next = {
      ...current,
      [field]: completeDateSegment(current[field], field),
    };
    updateDateSegments(next);
    if (!toIsoDate(next)) {
      setStatus("Enter a valid month, day, and year before saving.");
    }
  };

  /**
   * Handles keyboard events for the description input field, navigating to the next image on Enter.
   * Persists current pair's changes and advances navigation when at the last image.
   * @param event - The React keyboard event containing the key pressed.
   */
  const handleDescriptionKeyDown = async (
    event: ReactKeyboardEvent<HTMLTextAreaElement>,
  ) => {
    // Shift+Enter adds a line break; Enter (outside IME composition) moves on, as before.
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return;
    }

    event.preventDefault();
    if (selectedIndex + 1 >= displayPairs.length) {
      if (selectedPair && hasUserChangedRef.current) {
        try {
          if (await persistCurrentPair()) {
            setStatus(formatSavedStatus(selectedPair.imageLabel));
          }
        } catch (error) {
          setStatus(
            error instanceof Error
              ? error.message
              : "Unable to save the metadata.",
          );
        }
      }
      return;
    }

    await navigateToIndex(selectedIndex + 1);
  };

  /**
   * Handles keyboard events for date segment inputs, validating and completing values on Enter key.
   * Navigates to the next image after persisting changes or shows an error if date is invalid.
   * @param event - The React keyboard event containing the key pressed.
   * @param field - The date segment field associated with this input ("month", "day", or "year").
   */
  const handleDateKeyDown = async (
    event: ReactKeyboardEvent<HTMLInputElement>,
    field: keyof DateSegments,
  ) => {
    if (event.key !== "Enter") {
      return;
    }

    event.preventDefault();
    const current = dateSegmentsRef.current;
    const next = {
      ...current,
      [field]: completeDateSegment(current[field], field),
    };
    const nextDate = toIsoDate(next);
    if (!nextDate) {
      setStatus("Enter a valid month, day, and year before saving.");
      return;
    }

    updateDateSegments(next);
    const formValues =
      nextDate === metadata.date ? metadata : { ...metadata, date: nextDate };

    if (selectedIndex + 1 >= displayPairs.length) {
      if (selectedPair && hasUserChangedRef.current) {
        if (await persistCurrentPair(formValues)) {
          setStatus(formatSavedStatus(selectedPair.imageLabel));
        }
      }
      return;
    }

    await navigateToIndex(selectedIndex + 1, formValues);
  };

  /**
   * Saves pending changes before another folder or album opens, and asks before losing any that failed.
   * @param target - What is about to open, for the question: "folder" or "album".
   * @returns True when it is safe to open it.
   */
  const leaveCurrentSource = async (target: "folder" | "album") => {
    if (!(await persistReviewedPair())) {
      return false;
    }

    setStatus("Saving changes...");
    const unsavedImages = await waitForPendingSaves();
    if (
      unsavedImages.length &&
      !(await confirm({
        title: `Open the other ${target}?`,
        body: (
          <p>
            Changes to {unsavedImages.join(", ")} could not be saved and{" "}
            <strong>will be lost</strong> if you open the other {target}.
          </p>
        ),
        confirmLabel: "Open and discard changes",
        cancelLabel: "Stay here",
        isDestructive: true,
      }))
    ) {
      setStatus(`Nothing else opened.${describeUnsavedImages(unsavedImages)}`);
      return false;
    }
    return true;
  };

  /**
   * Shows the photos of a newly opened folder or album in the grid, with nothing left of the previous one.
   * @param files - The photos.
   */
  const showNewSource = (files: ImagePair[]) => {
    sourceRevisionRef.current += 1;
    unsavedEditsRef.current.clear();
    sidecarPrefetchRef.current.clear();
    hasUserChangedRef.current = false;
    setImageVersions({});
    setIsHydrated(false);
    setPairs(files);
    resetSavedPairs();
    setViewMode("grid");
    setGridFocusPairId(null);
    setSelectedGridIds(new Set());
    setImageFilter("all");
    setImageNumberInput("1");
    setSelectedPairId(files[0]?.id ?? null);
    setLoadMoreError("");
  };

  /**
   * Opens an Immich album or the whole library, after saving pending changes.
   * @param source - What to open.
   * @param order - Newest or oldest first, by date taken.
   */
  const openImmichSource = async (
    source: ImmichSelection,
    order: ImmichOrder,
  ) => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      return;
    }
    setIsImmichDialogOpen(false);
    setIsBusy(true);
    try {
      if (!(await leaveCurrentSource("album"))) {
        return;
      }
      setStatus("Loading photos from Immich...");
      const page = await electronApi.listImmichPhotos({
        albumId: source.albumId,
        order,
        cursor: null,
      });
      showNewSource(page.photos);
      setDirectoryPath("");
      setIncludeNested(false);
      setImmichSource(source);
      setImmichOrder(order);
      setImmichCursor(page.nextCursor);
      setImmichWarning(page.warning);
      setRecentTags([]);
      setStatus(
        page.photos.length
          ? `Opened ${source.title} from Immich.`
          : `${source.title} has no photos.`,
      );
      if (!isWebApp()) {
        // The web app already loads the tags for its upload form.
        void electronApi.listImmichTags().then(
          (tags) => {
            setImmichTags(tags);
            setImmichTagError("");
          },
          (error) =>
            setImmichTagError(
              error instanceof Error
                ? error.message
                : "Tags could not be loaded.",
            ),
        );
      }
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : "Unable to load photos from Immich.",
      );
    } finally {
      setIsBusy(false);
    }
  };

  /**
   * Adds the next page of Immich photos to the list, leaving the open photo and its edits alone.
   */
  const loadMoreImmichPhotos = useCallback(async () => {
    const electronApi = getPhotoApi();
    if (
      !electronApi ||
      !immichSource ||
      !immichCursor ||
      isLoadingMoreRef.current
    ) {
      return;
    }
    const revision = sourceRevisionRef.current;
    isLoadingMoreRef.current = true;
    setIsLoadingMore(true);
    setLoadMoreError("");
    try {
      const page = await electronApi.listImmichPhotos({
        albumId: immichSource.albumId,
        order: immichOrder,
        cursor: immichCursor,
      });
      if (revision !== sourceRevisionRef.current) {
        return;
      }
      setPairs((current) => {
        const knownIds = new Set(current.map((pair) => pair.id));
        return [
          ...current,
          ...page.photos.filter((photo) => !knownIds.has(photo.id)),
        ];
      });
      setImmichCursor(page.nextCursor);
    } catch (error) {
      if (revision === sourceRevisionRef.current) {
        setLoadMoreError(
          error instanceof Error
            ? error.message
            : "More photos could not be loaded.",
        );
      }
    } finally {
      isLoadingMoreRef.current = false;
      setIsLoadingMore(false);
    }
  }, [immichCursor, immichOrder, immichSource]);

  /**
   * Loads the next page before Review reaches the last loaded photo.
   */
  useEffect(() => {
    if (
      viewMode !== "review" ||
      !immichCursor ||
      loadMoreError ||
      selectedIndex < displayPairs.length - 5
    ) {
      return;
    }
    const timer = window.setTimeout(() => void loadMoreImmichPhotos(), 0);
    return () => window.clearTimeout(timer);
  }, [
    displayPairs.length,
    immichCursor,
    loadMoreError,
    loadMoreImmichPhotos,
    selectedIndex,
    viewMode,
  ]);

  /**
   * Saves the Immich connection, keeping the other upload settings as they were saved.
   * @param connection - The server URL and API key; a managed value is left to the server.
   */
  const saveImmichConnection = async (connection: ImmichConnection) => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      throw new Error("API is not available.");
    }
    const saved = await electronApi.loadImmichSettings();
    await electronApi.saveImmichSettings({
      ...saved,
      ...connection,
      connectionOnly: true,
    });
    setImmichSettings((current) => ({ ...current, ...connection }));
  };

  /**
   * Loads images from a selected directory by persisting any pending changes first.
   * Scans the directory for photos and displays them in pairs based on file creation time.
   */
  const handleChooseDirectory = async () => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      setStatus("This application must run inside Electron.");
      return;
    }

    setIsBusy(true);
    setStatus("Scanning directory for photos...");

    try {
      const selection = await chooseDirectory(electronApi.browseDirectory);
      if (!selection) {
        setStatus("No directory selected.");
        return;
      }

      if (!(await leaveCurrentSource("folder"))) {
        return;
      }

      setStatus(
        selection.recursive
          ? "Scanning directory and nested folders for photos..."
          : "Scanning directory for photos...",
      );
      const result = await electronApi.readDirectory(
        selection.path,
        sortBy,
        selection.recursive,
      );
      showNewSource(result.files);
      setImmichSource(null);
      setImmichCursor(null);
      setDirectoryPath(result.directoryPath);
      setIncludeNested(result.recursive);
      setFolderCount(result.folderCount);
      setFolderState(result.folderState);
      setHasSubfolders(result.hasSubfolders);
      setIncludeSubfoldersInProcessed(false);
      setFolderProcessedError("");
      setHasUploadedFolder(false);
      // The video compression and immich-go results belong to the previous folder.
      setImmichStatus(DEFAULT_IMMICH_STATUS);
      setImmichOutput("");
      setCompressionItems([]);
      setUploadElapsedSeconds(0);
      isImmichOutputFollowingRef.current = true;
      setRecentTags(result.recentTags);

      if (!result.files.length) {
        setStatus(
          result.recursive
            ? "No supported images were found in that directory or its nested folders."
            : "No supported images were found in that directory.",
        );
        return;
      }

      setStatus(describeLoadedGroups(result));
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : "Unable to read the selected directory.",
      );
    } finally {
      setIsBusy(false);
    }
  };

  /**
   * Reloads and re-sorts images in the current directory with a new sort option.
   * Persists any pending changes before refreshing the image list.
   * @param nextSortBy - The new sort field and direction to apply (e.g., "createdAt-asc").
   */
  const reloadDirectory = useCallback(
    async (nextSortBy: SortOption) => {
      const electronApi = getPhotoApi();
      if (!electronApi || !directoryPath) {
        setSortBy(nextSortBy);
        return;
      }

      if (!(await persistReviewedPair())) {
        return;
      }

      setIsBusy(true);
      setStatus("Sorting photos...");

      try {
        await waitForPendingSaves();
        const result = await electronApi.readDirectory(
          directoryPath,
          nextSortBy,
          includeNested,
        );
        sidecarPrefetchRef.current.clear();
        setImageVersions({});
        setSortBy(nextSortBy);
        setFolderCount(result.folderCount);
        setFolderState(result.folderState);
        setHasSubfolders(result.hasSubfolders);
        setIsHydrated(false);
        setPairs(result.files);
        resetSavedPairs();
        setRecentTags(result.recentTags);
        setImageNumberInput("1");
        setSelectedPairId(
          filterImagePairs(result.files, imageFilter, new Set())[0]?.id ?? null,
        );
        setStatus(describeLoadedGroups(result));
      } catch (error) {
        setStatus(
          error instanceof Error
            ? error.message
            : "Unable to sort the selected directory.",
        );
      } finally {
        setIsBusy(false);
      }
    },
    [
      directoryPath,
      imageFilter,
      includeNested,
      persistReviewedPair,
      resetSavedPairs,
      waitForPendingSaves,
    ],
  );

  /**
   * Switches the image filter after persisting pending changes to the current
   * pair, then selects the first image in the newly filtered list.
   * @param nextFilter - The filter to apply.
   */
  const changeImageFilter = useCallback(
    async (nextFilter: ImageFilter) => {
      if (nextFilter === imageFilter) {
        return;
      }

      if (!(await persistReviewedPair())) {
        return;
      }

      await waitForPendingSaves();
      // Take the snapshot now: images saved later stay in this list until the
      // filter is changed again or the folder is reloaded.
      const snapshot = savedPairIdsRef.current;
      const firstPairId =
        filterImagePairs(pairs, nextFilter, snapshot)[0]?.id ?? null;
      if (firstPairId !== selectedPairId) {
        setIsHydrated(false);
      }
      setFilterSnapshotPairIds(snapshot);
      setImageFilter(nextFilter);
      setSelectedPairId(firstPairId);
      setImageNumberInput("1");
    },
    [
      imageFilter,
      pairs,
      persistReviewedPair,
      selectedPairId,
      waitForPendingSaves,
    ],
  );

  /**
   * Opens an image from the grid in Review. The grid saves no metadata, so there is nothing to
   * save first; a grid rotation still being written is shown, and Review loads after it.
   * @param pairId - The ID of the image group to review.
   */
  const openPairInReview = useCallback(
    (pairId: string) => {
      const index = displayPairs.findIndex((pair) => pair.id === pairId);
      if (index === -1) {
        return;
      }

      if (pairId !== selectedPairId) {
        setIsHydrated(false);
        setSelectedPairId(pairId);
      }
      setImageNumberInput(String(index + 1));
      setViewMode("review");
    },
    [displayPairs, selectedPairId],
  );

  /**
   * Saves the reviewed image, then returns to the grid with that image focused.
   * Waits for the save so the grid shows the new date; stays in Review when it fails,
   * and the status bar explains why.
   */
  const returnToGrid = useCallback(async () => {
    if (viewMode === "grid") {
      return;
    }

    if (!(await persistReviewedPair())) {
      return;
    }

    setGridFocusPairId(selectedPair?.id ?? null);
    setViewMode("grid");
  }, [persistReviewedPair, selectedPair, viewMode]);

  /**
   * Opens the Immich upload view, saving the reviewed image first so the upload includes its
   * edits; stays in Review when the save fails, and the status bar explains why.
   */
  const openUploadView = useCallback(async () => {
    if (viewMode === "upload") {
      return;
    }

    if (!(await persistReviewedPair())) {
      return;
    }

    setGridFocusPairId(selectedPair?.id ?? null);
    setViewMode("upload");
  }, [persistReviewedPair, selectedPair, viewMode]);

  /**
   * Updates an Immich setting field with a new value and persists it to storage.
   * @template Field - The name of the setting field to update (e.g., "serverUrl", "userApiKey").
   * @param field - The setting field identifier.
   * @param value - The new value for this field.
   */
  const updateImmichSetting = <Field extends keyof ImmichSettings>(
    field: Field,
    value: ImmichSettings[Field],
  ) => {
    setImmichSettings((current) => ({ ...current, [field]: value }));
  };

  /**
   * Updates part of the video compression settings.
   * @param changes - The compression fields to change.
   */
  const updateVideoCompression = (
    changes: Partial<VideoCompressionSettings>,
  ) => {
    setImmichSettings((current) => ({
      ...current,
      videoCompression: { ...current.videoCompression, ...changes },
    }));
  };
  const compressionCrfLimits =
    VIDEO_COMPRESSION_LIMITS[immichSettings.videoCompression.codec];

  /**
   * Handles the upload of images to Immich after applying pending image rotations.
   * Saves settings, processes any outstanding rotation tasks, then uploads the directory.
   */
  const handleImmichUpload = async () => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      setImmichStatus("This application must run inside Electron.");
      return;
    }

    if (!directoryPath) {
      setImmichStatus("Load an image directory before uploading.");
      return;
    }

    try {
      setImmichStatus("Applying pending image rotation before upload...");
      if (!(await persistReviewedPair())) {
        setImmichStatus(
          "Upload stopped because an image rotation could not be persisted.",
        );
        return;
      }

      const unsavedImages = await waitForPendingSaves();
      if (unsavedImages.length) {
        setImmichStatus(
          `Upload stopped because changes to ${unsavedImages.join(", ")} could not be saved. Open those images to retry.`,
        );
        return;
      }

      uploadTaskRef.current = "upload";
      setUploadTask("upload");
      setCompressionItems([]);
      setIsUploading(true);
      setUploadElapsedSeconds(0);
      setImmichOutput("");
      setHasUploadedFolder(false);
      isImmichOutputFollowingRef.current = true;
      setImmichStatus(
        includeNested
          ? "Uploading the selected directory and its nested folders to Immich..."
          : "Uploading the selected directory to Immich...",
      );
      const savedSettings =
        await electronApi.saveImmichSettings(immichSettings);
      setImmichSettings(savedSettings);
      const result = await electronApi.uploadToImmich(
        savedSettings,
        directoryPath,
        includeNested,
      );
      setImmichOutput(result.output);
      setHasUploadedFolder(result.ok);
      setImmichStatus(
        result.ok
          ? "Immich upload completed successfully."
          : `Immich upload failed with exit code ${result.exitCode}.`,
      );
      // Compressed videos replaced their originals (often under a new .mp4 name), so the list is stale.
      if (result.compressedVideos) {
        await reloadDirectory(sortBy);
      }
      // The overlay opens after the reload, so the new files can be browsed as soon as it is closed.
      if (result.compressionSummary?.videos.length) {
        setCompressionSummary({
          summary: result.compressionSummary,
          isCompressOnly: false,
        });
      }
    } catch (error) {
      setImmichStatus(
        error instanceof Error ? error.message : "Unable to upload to Immich.",
      );
    } finally {
      setIsUploading(false);
    }
  };

  /**
   * Compresses the folder's standalone videos in place with the current settings, without uploading anything, so
   * the settings can be tried (and the results reviewed) before an upload. The originals are replaced, so the
   * button asks first, in an in-page dialog. Pending saves finish first because compression may rename a video and
   * its sidecar.
   */
  const handleCompressVideosNow = async () => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      setImmichStatus("This application must run inside Electron.");
      return;
    }

    if (!directoryPath) {
      setImmichStatus("Load a folder before compressing its videos.");
      return;
    }

    if (
      !(await confirm({
        title: "Compress videos now?",
        body: (
          <>
            <p>
              Compress the videos in this folder
              {includeNested ? " and its nested folders" : ""} now, without
              uploading anything?
            </p>
            <p>
              Each standalone video is re-encoded to MP4 and{" "}
              <strong>the original file is replaced</strong>. This cannot be
              undone. Try it on a copy of a folder first if you are unsure of
              the settings.
            </p>
          </>
        ),
        confirmLabel: "Compress and replace originals",
        isDestructive: true,
      }))
    ) {
      return;
    }

    try {
      setImmichStatus("Saving changes before compressing videos...");
      if (!(await persistReviewedPair())) {
        setImmichStatus(
          "Compression stopped because an image rotation could not be persisted.",
        );
        return;
      }

      const unsavedImages = await waitForPendingSaves();
      if (unsavedImages.length) {
        setImmichStatus(
          `Compression stopped because changes to ${unsavedImages.join(", ")} could not be saved. Open those items to retry.`,
        );
        return;
      }

      uploadTaskRef.current = "compress";
      setUploadTask("compress");
      setCompressionItems([]);
      setIsUploading(true);
      setUploadElapsedSeconds(0);
      setImmichOutput("");
      isImmichOutputFollowingRef.current = true;
      setImmichStatus("Compressing videos (no upload)...");
      const result = await electronApi.compressVideos(
        immichSettings.videoCompression,
        directoryPath,
        includeNested,
      );
      setImmichOutput(result.output);
      setImmichStatus(
        result.ok
          ? `Video compression finished: ${result.compressedVideos} ${result.compressedVideos === 1 ? "video" : "videos"} replaced. Nothing was uploaded.`
          : "Some videos could not be compressed. Nothing was uploaded; see the details below.",
      );
      // Compressed videos replaced their originals (often under a new .mp4 name), so the list is stale.
      if (result.compressedVideos) {
        await reloadDirectory(sortBy);
      }
      // The overlay opens after the reload, so the new files can be browsed as soon as it is closed.
      setCompressionSummary({ summary: result.summary, isCompressOnly: true });
    } catch (error) {
      setImmichStatus(
        error instanceof Error ? error.message : "Unable to compress videos.",
      );
    } finally {
      setIsUploading(false);
    }
  };

  /**
   * Sets the date on all image pairs in the current directory that do not yet
   * have an XMP sidecar file to the specified target date.
   * @param date - The target ISO date string chosen from the modal.
   */
  const handleConfirmSetFolderDate = async (date: string) => {
    if (!directoryPath) {
      setStatus("Select a directory before setting dates.");
      return;
    }

    setIsSettingFolderDate(true);
    setStatus(`Setting date for images without saved metadataâ€¦`);

    try {
      const electronApi = getPhotoApi();
      if (!electronApi) {
        throw new Error("API is not available.");
      }

      await waitForPendingSaves();
      const result = await electronApi.setFolderDate(
        directoryPath,
        date,
        includeNested,
      );
      const failedLabels = result.errors.map((error) => error.split(": ")[0]);
      // The bulk write skips flagged groups and groups that already have a sidecar.
      const datedPairIds = pairs
        .filter(
          (pair) =>
            !pair.doNotUpload &&
            !isPairProcessed(pair, savedPairIdsRef.current) &&
            !failedLabels.includes(pair.imageLabel),
        )
        .map((pair) => pair.id);
      setSavedDates((current) => {
        const next = new Map(current);
        for (const id of datedPairIds) {
          next.set(id, date);
        }
        return next;
      });
      markPairsSaved(
        pairs
          .filter((pair) => !failedLabels.includes(pair.imageLabel))
          .map((pair) => pair.id),
      );

      if (result.ok) {
        const parts: string[] = [];
        if (result.updatedPairs > 0) {
          parts.push(
            `Set date to ${date} for ${result.updatedPairs} image group${result.updatedPairs === 1 ? "" : "s"}.`,
          );
        }
        if (result.skippedPairs > 0) {
          parts.push(
            `Skipped ${result.skippedPairs} group${result.skippedPairs === 1 ? "" : "s"} with existing metadata.`,
          );
        }
        if (result.excludedPairs > 0) {
          parts.push(
            `Skipped ${result.excludedPairs} group${result.excludedPairs === 1 ? "" : "s"} flagged Do not upload.`,
          );
        }
        if (parts.length === 0) {
          parts.push("No images without existing metadata were found.");
        }
        setStatus(parts.join(" "));
      } else {
        setStatus(
          `Date set for ${result.updatedPairs} image group${result.updatedPairs === 1 ? "" : "s"} with ${result.errors.length} error${result.errors.length === 1 ? "" : "s"}: ${result.errors.slice(0, 2).join("; ")}${result.errors.length > 2 ? "â€¦" : ""}`,
        );
      }

      setIsSetFolderDateModalOpen(false);
      // Reload the current pair's metadata to reflect any write that may have
      // affected the currently displayed image.
      sidecarPrefetchRef.current.clear();
      setIsHydrated(false);
      setPairReloadToken((current) => current + 1);
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : "Unable to set the date for all images.",
      );
    } finally {
      setIsSettingFolderDate(false);
    }
  };

  /**
   * Deletes the XMP sidecar files of every image in the folder after the user confirms, so every
   * image goes back to unprocessed. The folder is read again afterwards to show the reset state.
   */
  const handleResetProcessing = async () => {
    if (!directoryPath) {
      return;
    }
    if (
      !(await confirm({
        title: "Reset processing?",
        body: (
          <>
            <p>
              Reset processing for all images
              {includeNested
                ? " in this folder and its nested folders"
                : " in this folder"}
              ?
            </p>
            <p>
              This <strong>permanently deletes their .xmp sidecar files</strong>
              , including the saved dates, descriptions and tags. The images
              themselves are not deleted. This cannot be undone.
            </p>
          </>
        ),
        confirmLabel: "Reset processing",
        isDestructive: true,
      }))
    ) {
      return;
    }

    setIsSettingFolderDate(true);
    setStatus("Resetting processing for all images...");

    try {
      const electronApi = getPhotoApi();
      if (!electronApi) {
        throw new Error("API is not available.");
      }

      await waitForPendingSaves();
      unsavedEditsRef.current.clear();
      const result = await electronApi.resetFolderMetadata(
        directoryPath,
        includeNested,
      );
      const listing = await electronApi.readDirectory(
        directoryPath,
        sortBy,
        includeNested,
      );
      sidecarPrefetchRef.current.clear();
      setImageVersions({});
      setFolderCount(listing.folderCount);
      setFolderState(listing.folderState);
      setHasSubfolders(listing.hasSubfolders);
      setIsHydrated(false);
      setPairs(listing.files);
      resetSavedPairs();
      setSelectedGridIds(new Set());
      setRecentTags(listing.recentTags);
      setSelectedPairId(
        filterImagePairs(listing.files, imageFilter, new Set())[0]?.id ?? null,
      );
      setPairReloadToken((current) => current + 1);

      setStatus(
        result.ok
          ? `Reset ${result.resetPairs} image group${result.resetPairs === 1 ? "" : "s"} (${result.deletedFiles} .xmp file${result.deletedFiles === 1 ? "" : "s"} deleted).`
          : `Reset ${result.resetPairs} image group${result.resetPairs === 1 ? "" : "s"} with ${result.errors.length} error${result.errors.length === 1 ? "" : "s"}: ${result.errors.slice(0, 2).join("; ")}${result.errors.length > 2 ? "..." : ""}`,
      );
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : "Unable to reset the processing state.",
      );
    } finally {
      setIsSettingFolderDate(false);
    }
  };

  const toggleGridSelection = useCallback((pairId: string) => {
    setSelectedGridIds((current) => {
      const next = new Set(current);
      if (!next.delete(pairId)) {
        next.add(pairId);
      }
      return next;
    });
  }, []);

  /**
   * Sets the chosen date on the groups selected in the grid, with the same rules as saving one image.
   * @param date - The ISO date string chosen from the modal.
   */
  const handleConfirmSetSelectedDate = async (date: string) => {
    const chosenPairs = pairs.filter((pair) => selectedGridIds.has(pair.id));
    if (!chosenPairs.length) {
      setIsSelectedDateModalOpen(false);
      return;
    }

    setIsSettingFolderDate(true);
    setStatus(`Setting date for ${chosenPairs.length} selected groups...`);

    try {
      const electronApi = getPhotoApi();
      if (!electronApi) {
        throw new Error("API is not available.");
      }

      await waitForPendingSaves();
      const result = await electronApi.setPairsDate(
        chosenPairs.map(({ frontPath, backPath }) => ({ frontPath, backPath })),
        date,
      );
      const failedPaths = new Set(result.failedFrontPaths);
      const datedPairs = chosenPairs.filter(
        (pair) => !failedPaths.has(pair.frontPath),
      );
      setSavedDates((current) => {
        const next = new Map(current);
        for (const pair of datedPairs) {
          next.set(pair.id, date);
        }
        return next;
      });
      markPairsSaved(datedPairs.map((pair) => pair.id));
      // Failed groups stay selected so the date can be retried.
      setSelectedGridIds(
        new Set(
          chosenPairs
            .filter((pair) => failedPaths.has(pair.frontPath))
            .map((pair) => pair.id),
        ),
      );

      const resultStatus = result.ok
        ? `Set date to ${date} for ${result.updatedPairs} image group${result.updatedPairs === 1 ? "" : "s"}.`
        : `Date set for ${result.updatedPairs} image group${result.updatedPairs === 1 ? "" : "s"} with ${result.errors.length} error${result.errors.length === 1 ? "" : "s"}: ${result.errors.slice(0, 2).join("; ")}${result.errors.length > 2 ? "..." : ""}`;
      // Reloading the open photo would otherwise replace this at once.
      bulkStatusRef.current = resultStatus;
      setStatus(resultStatus);
      setIsSelectedDateModalOpen(false);
      sidecarPrefetchRef.current.clear();
      setIsHydrated(false);
      setPairReloadToken((current) => current + 1);
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : "Unable to set the date for the selected images.",
      );
    } finally {
      setIsSettingFolderDate(false);
    }
  };
  /**
   * Counts the selected groups that already have a location, for the replace confirmation.
   */
  const countSelectedLocations = async () => {
    const electronApi = getPhotoApi();
    if (!electronApi) {
      throw new Error("API is not available.");
    }
    await waitForPendingSaves();
    return electronApi.countPairsWithLocation(
      pairs
        .filter((pair) => selectedGridIds.has(pair.id))
        .map(({ frontPath, backPath }) => ({ frontPath, backPath })),
    );
  };

  /**
   * Applies one place to the groups selected in the grid. Groups that fail stay selected and are listed in the
   * dialog so the place can be applied again.
   * @param location - The place chosen in the modal.
   */
  const handleConfirmSetLocation = async (location: PlaceLocation) => {
    const chosenPairs = pairs.filter((pair) => selectedGridIds.has(pair.id));
    if (!chosenPairs.length) {
      setIsSetLocationModalOpen(false);
      return;
    }

    setIsSettingLocation(true);
    setSetLocationFailures([]);
    setStatus(`Setting location for ${chosenPairs.length} selected groups...`);

    try {
      const electronApi = getPhotoApi();
      if (!electronApi) {
        throw new Error("API is not available.");
      }

      await waitForPendingSaves();
      const result = await electronApi.setPairsLocation(
        chosenPairs.map(({ frontPath, backPath }) => ({ frontPath, backPath })),
        location,
      );
      const failedPaths = new Set(result.failedFrontPaths);
      markPairsSaved(
        chosenPairs
          .filter((pair) => !failedPaths.has(pair.frontPath))
          .map((pair) => pair.id),
      );
      setSelectedGridIds(
        new Set(
          chosenPairs
            .filter((pair) => failedPaths.has(pair.frontPath))
            .map((pair) => pair.id),
        ),
      );
      setStatus(
        result.ok
          ? `Set location to ${location.name || "the chosen place"} for ${result.updatedPairs} image group${result.updatedPairs === 1 ? "" : "s"}.`
          : `Location set for ${result.updatedPairs} image group${result.updatedPairs === 1 ? "" : "s"}; ${result.errors.length} failed.`,
      );
      if (result.ok) {
        setIsSetLocationModalOpen(false);
      } else {
        setSetLocationFailures(result.errors);
      }
      sidecarPrefetchRef.current.clear();
      setIsHydrated(false);
      setPairReloadToken((current) => current + 1);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unable to set the location for the selected images.";
      setStatus(message);
      setSetLocationFailures([message]);
    } finally {
      setIsSettingLocation(false);
    }
  };

  /**
   * Adds tags to the groups selected in the grid. Existing tags are kept; groups that fail stay selected and
   * are listed in the dialog so the tags can be added again.
   * @param tags - The tags chosen in the modal.
   */
  const handleConfirmAddTags = async (tags: string[]) => {
    const chosenPairs = pairs.filter((pair) => selectedGridIds.has(pair.id));
    if (!chosenPairs.length || !tags.length) {
      setIsAddTagsModalOpen(false);
      return;
    }

    setIsAddingTags(true);
    setAddTagsFailures([]);
    setStatus(`Adding tags to ${chosenPairs.length} selected groups...`);

    try {
      const electronApi = getPhotoApi();
      if (!electronApi) {
        throw new Error("API is not available.");
      }

      await waitForPendingSaves();
      const result = await electronApi.addTagsToPairs(
        chosenPairs.map(({ frontPath, backPath }) => ({ frontPath, backPath })),
        tags,
      );
      const failedPaths = new Set(result.failedFrontPaths);
      markPairsSaved(
        chosenPairs
          .filter((pair) => !failedPaths.has(pair.frontPath))
          .map((pair) => pair.id),
      );
      setRecentTags((current) => mergeTagSources(tags, current));
      setSelectedGridIds(
        new Set(
          chosenPairs
            .filter((pair) => failedPaths.has(pair.frontPath))
            .map((pair) => pair.id),
        ),
      );
      setStatus(
        result.ok
          ? `Added ${tags.length} tag${tags.length === 1 ? "" : "s"} to ${result.updatedPairs} image group${result.updatedPairs === 1 ? "" : "s"}.`
          : `Tags added to ${result.updatedPairs} image group${result.updatedPairs === 1 ? "" : "s"}; ${result.errors.length} failed.`,
      );
      if (result.ok) {
        setIsAddTagsModalOpen(false);
      } else {
        setAddTagsFailures(result.errors);
      }
      sidecarPrefetchRef.current.clear();
      setIsHydrated(false);
      setPairReloadToken((current) => current + 1);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unable to add tags to the selected images.";
      setStatus(message);
      setAddTagsFailures([message]);
    } finally {
      setIsAddingTags(false);
    }
  };

  /**
   * Marks the open folder, and optionally every subfolder, as processed or not processed.
   * @param value - Whether the folder is processed.
   * @param includeSubfolders - Whether to mark every subfolder the same way.
   */
  const handleSetFolderProcessed = async (
    value: boolean,
    includeSubfolders: boolean,
  ) => {
    const electronApi = getPhotoApi();
    if (!electronApi || !directoryPath) {
      return;
    }

    setIsSettingFolderProcessed(true);
    setFolderProcessedError("");
    try {
      const result = await electronApi.setFolderProcessed(
        directoryPath,
        value,
        includeSubfolders,
      );
      setFolderState(result.state);
      const scope =
        result.updatedFolders === 1
          ? "this folder"
          : `${result.updatedFolders} folders`;
      setStatus(`Marked ${scope} as ${value ? "processed" : "not processed"}.`);
      if (!result.ok) {
        setFolderProcessedError(
          `Some subfolders could not be marked: ${result.errors.join("; ")}`,
        );
      }
    } catch (error) {
      setFolderProcessedError(
        error instanceof Error
          ? error.message
          : "Unable to change the folder's processed state.",
      );
    } finally {
      setIsSettingFolderProcessed(false);
    }
  };
  const tagSuggestions = mergeTagSources(immichTags, recentTags);
  const uploadTags = immichSettings.tags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  const managedImmichFields = immichSettings.managed;
  const canUploadToImmich =
    Boolean(directoryPath) &&
    (Boolean(managedImmichFields?.serverUrl) ||
      Boolean(immichSettings.serverUrl.trim())) &&
    (Boolean(managedImmichFields?.userApiKey) ||
      Boolean(immichSettings.userApiKey.trim()));
  const isTransitionLocked =
    isBusy ||
    isPersistingRotation ||
    isUploading ||
    isSettingFolderDate ||
    isSettingFolderProcessed ||
    isTogglingDoNotUpload;
  const flaggedPairCount = pairs.filter((pair) => pair.doNotUpload).length;
  const folderNestedDescription = `(including nested folders, ${folderCount} folder${folderCount === 1 ? "" : "s"})`;
  const selectedDoNotUploadError =
    doNotUploadError && doNotUploadError.pairId === selectedPair?.id
      ? doNotUploadError.message
      : "";
  const isImageControlLocked = isTransitionLocked || !isHydrated;
  const hasSource = Boolean(directoryPath) || immichSource !== null;
  const immichNotice =
    !immichSource || !selectedPair
      ? ""
      : selectedPair.isReadOnly
        ? "This photo belongs to someone else, so it can only be viewed."
        : unreadablePairId === selectedPair.id
          ? "This photo's details could not be loaded from Immich, so it cannot be edited. Open it again to retry."
          : selectedPair.isBackLinked
            ? "Changes are saved to both the front and the back in Immich."
            : selectedPair.backPath || selectedPair.stackedPhotos?.length
              ? "Changes are saved to the main photo of this stack only."
              : "";
  const isEditLocked =
    isPersistingRotation ||
    isUploading ||
    Boolean(
      immichSource &&
      selectedPair &&
      (selectedPair.isReadOnly || unreadablePairId === selectedPair.id),
    );
  const getDisplayedVersion = (
    filePath: string | null,
    listedVersion: string | null,
  ) => (filePath ? (imageVersions[filePath] ?? listedVersion ?? "") : "");
  const imageStackStyle: ImageStackStyle = {
    "--collapsed-image-height": `${collapsedImageHeight}px`,
  };

  return (
    <div className="app-shell">
      <header className="toolbar">
        <div>
          <p className="eyebrow">Local workflow</p>
          <h1>Image Parser</h1>
        </div>
        <div className="toolbar-actions">
          {currentUser?.authMode === "oidc" ? (
            <>
              <span className="signed-in-user">
                Signed in as <strong>{currentUser.username}</strong>
              </span>
              <a className="secondary-button" href="auth/logout">
                Sign out
              </a>
            </>
          ) : null}
          {directoryPath ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void handleResetProcessing()}
              disabled={isTransitionLocked}
              title="Delete the .xmp files of all images in this folder so they are unprocessed again"
            >
              Reset processing
            </button>
          ) : null}
          {directoryPath ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => setIsSetFolderDateModalOpen(true)}
              disabled={isTransitionLocked}
              title={
                includeNested
                  ? "Set a date for all images in this folder and its nested folders that don't yet have saved metadata"
                  : "Set a date for all images in this folder that don't yet have saved metadata"
              }
            >
              {isSettingFolderDate ? "Setting date\u2026" : "Set date for all"}
            </button>
          ) : null}
          <button
            type="button"
            className="primary-button"
            onClick={handleChooseDirectory}
            disabled={isTransitionLocked}
          >
            {directoryPath ? "Choose different folder" : "Load directory"}
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => setIsImmichDialogOpen(true)}
            disabled={isTransitionLocked}
          >
            {immichSource ? "Choose different album" : "Open Immich"}
          </button>
        </div>
      </header>

      <div className="status-bar">
        <span>{status}</span>
        {pendingSaveCount > 0 ? (
          <span className="save-indicator" role="status">
            Saving {pendingSaveCount} image{pendingSaveCount === 1 ? "" : "s"}…
          </span>
        ) : null}
        {hasSource && viewMode === "grid" && selectedGridIds.size > 0 ? (
          <div
            className="selection-actions"
            role="group"
            aria-label="Actions for the selected images"
          >
            <span className="selection-count">
              {selectedGridIds.size} selected
            </span>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setSelectedGridIds(new Set())}
              disabled={isTransitionLocked}
            >
              Clear
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => setIsSelectedDateModalOpen(true)}
              disabled={isTransitionLocked}
              title="Set a date for the selected images, replacing any date already saved"
            >
              Set date
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                setAddTagsFailures([]);
                setIsAddTagsModalOpen(true);
              }}
              disabled={isTransitionLocked}
              title="Add tags to the selected images, keeping the tags they already have"
            >
              Add tags
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                setSetLocationFailures([]);
                setIsSetLocationModalOpen(true);
              }}
              disabled={isTransitionLocked}
              title="Set one location for the selected images"
            >
              Set location
            </button>
          </div>
        ) : null}
        {immichSource ? (
          <div className="folder-processed">
            <strong>Immich: {immichSource.title}</strong>
          </div>
        ) : null}
        {directoryPath ? (
          <div className="folder-processed">
            <strong>{directoryPath}</strong>
            {includeNested ? (
              <span className="folder-nested">{folderNestedDescription}</span>
            ) : null}
            <button
              type="button"
              className="processed-toggle"
              aria-pressed={folderState.processed}
              title={describeFolderState(folderState)}
              onClick={() =>
                void handleSetFolderProcessed(
                  !folderState.processed,
                  hasSubfolders && includeSubfoldersInProcessed,
                )
              }
              disabled={isTransitionLocked}
            >
              <span aria-hidden="true">
                {folderState.processed ? "✓" : "○"}
              </span>{" "}
              Processed
            </button>
            {hasSubfolders ? (
              <label className="processed-subfolders">
                <input
                  type="checkbox"
                  checked={includeSubfoldersInProcessed}
                  onChange={(event) =>
                    setIncludeSubfoldersInProcessed(event.target.checked)
                  }
                  disabled={isTransitionLocked}
                />
                Include subfolders
              </label>
            ) : null}
            {folderProcessedError ? (
              <span className="folder-processed-error" role="alert">
                {folderProcessedError}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {!hasSource ? (
        <section className="empty-state">
          <p>
            Load a folder, or open photos from Immich, to review your images.
          </p>
        </section>
      ) : (
        <main className="workspace">
          <div className="view-bar">
            <div className="view-switch" role="group" aria-label="View">
              <button
                type="button"
                aria-pressed={viewMode === "grid"}
                onClick={() => void returnToGrid()}
                disabled={isTransitionLocked}
              >
                Grid
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "review"}
                onClick={() => {
                  if (selectedPair) {
                    openPairInReview(selectedPair.id);
                  }
                }}
                disabled={!selectedPair || isTransitionLocked}
              >
                Review
              </button>
              {immichSource ? null : (
                <button
                  type="button"
                  aria-pressed={viewMode === "upload"}
                  onClick={() => void openUploadView()}
                  disabled={isTransitionLocked}
                >
                  Upload
                </button>
              )}
            </div>
            {viewMode === "upload" ? null : (
              <div className="view-bar-controls">
                <label className="sort-control">
                  <span>Sort by</span>
                  <select
                    value={immichSource ? `dateTaken-${immichOrder}` : sortBy}
                    onChange={(event) => {
                      if (immichSource) {
                        void openImmichSource(
                          immichSource,
                          event.target.value === "dateTaken-asc"
                            ? "asc"
                            : "desc",
                        );
                        return;
                      }
                      const nextSortBy = event.target.value as SortOption;
                      void reloadDirectory(nextSortBy);
                    }}
                    disabled={isImageControlLocked}
                  >
                    {immichSource ? null : (
                      <>
                        <option value="createdAt-asc">
                          File created (oldest first)
                        </option>
                        <option value="createdAt-desc">
                          File created (newest first)
                        </option>
                      </>
                    )}
                    <option value="dateTaken-asc">
                      Date taken (oldest first)
                    </option>
                    <option value="dateTaken-desc">
                      Date taken (newest first)
                    </option>
                    {immichSource ? null : (
                      <>
                        <option value="fileName-asc">File name (A-Z)</option>
                        <option value="fileName-desc">File name (Z-A)</option>
                      </>
                    )}
                  </select>
                </label>
                <label className="sort-control filter-control">
                  <span>Show</span>
                  <select
                    value={imageFilter}
                    onChange={(event) => {
                      if (isImageFilter(event.target.value)) {
                        void changeImageFilter(event.target.value);
                      }
                    }}
                    disabled={
                      isTransitionLocked ||
                      (!isHydrated && selectedPair !== null)
                    }
                  >
                    {imageFilterOptions
                      .filter(
                        (option) =>
                          !immichSource || option.value !== "unprocessed",
                      )
                      .map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label} ({filterCounts[option.value]}
                          {immichCursor ? "+" : ""})
                        </option>
                      ))}
                  </select>
                </label>
              </div>
            )}
          </div>

          {viewMode === "grid" ? (
            <section className="viewer-panel grid-panel" aria-label="Images">
              {immichSource && immichWarning ? (
                <p className="immich-photo-notice" role="status">
                  {immichWarning}
                </p>
              ) : null}
              <ThumbnailGrid
                key={directoryPath || `immich:${immichSource?.albumId}`}
                cells={gridCells}
                focusCellId={gridFocusPairId}
                emptyMessage={getEmptyFilterMessage(imageFilter, pairs.length)}
                onOpen={openPairInReview}
                onRotate={rotateFromGrid}
                canRotate={!isUploading}
                showsRotation={!immichSource}
                selectedIds={selectedGridIds}
                onToggleSelect={toggleGridSelection}
              />
              {immichCursor ? (
                <LoadMorePhotos
                  // A filter may match nothing for many pages, so then only the button loads more.
                  isAutomatic={imageFilter === "all" && !loadMoreError}
                  isLoading={isLoadingMore}
                  error={loadMoreError}
                  onLoad={loadMoreImmichPhotos}
                />
              ) : null}
            </section>
          ) : viewMode === "review" ? (
            <>
              <aside className="metadata-panel">
                <div className="metadata-grid">
                  <fieldset className="metadata-date">
                    <legend>Date</legend>
                    <div className="date-segments">
                      <input
                        ref={dateInputRef}
                        type="text"
                        inputMode="numeric"
                        maxLength={2}
                        aria-label="Month"
                        value={dateSegments.month}
                        {...selectAllOnFocusProps}
                        onChange={(event) =>
                          handleDateSegmentChange("month", event.target.value)
                        }
                        onBlur={() => handleDateSegmentBlur("month")}
                        onKeyDown={(event) =>
                          void handleDateKeyDown(event, "month")
                        }
                        disabled={isEditLocked}
                      />
                      <span aria-hidden="true">/</span>
                      <input
                        ref={dayInputRef}
                        type="text"
                        inputMode="numeric"
                        maxLength={2}
                        aria-label="Day"
                        value={dateSegments.day}
                        {...selectAllOnFocusProps}
                        onChange={(event) =>
                          handleDateSegmentChange("day", event.target.value)
                        }
                        onBlur={() => handleDateSegmentBlur("day")}
                        onKeyDown={(event) =>
                          void handleDateKeyDown(event, "day")
                        }
                        disabled={isEditLocked}
                      />
                      <span aria-hidden="true">/</span>
                      <input
                        ref={yearInputRef}
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        aria-label="Year"
                        value={dateSegments.year}
                        {...selectAllOnFocusProps}
                        onChange={(event) =>
                          handleDateSegmentChange("year", event.target.value)
                        }
                        onBlur={() => handleDateSegmentBlur("year")}
                        onKeyDown={(event) =>
                          void handleDateKeyDown(event, "year")
                        }
                        disabled={isEditLocked}
                      />
                    </div>
                  </fieldset>

                  <label className="metadata-description">
                    Description
                    <textarea
                      ref={descriptionInputRef}
                      rows={1}
                      value={metadata.description}
                      {...selectAllOnFocusProps}
                      onChange={(event) =>
                        updateFormField("description", event.target.value)
                      }
                      placeholder="Image description"
                      onKeyDown={(event) =>
                        void handleDescriptionKeyDown(event)
                      }
                      disabled={isEditLocked}
                    />
                  </label>

                  {!isSelectedVideo ? (
                    <div
                      className="ai-describe"
                      role="group"
                      aria-label="AI assistant"
                    >
                      {(
                        [
                          ["description", "Generate description"],
                          ["suggestions", "Suggest tags and location"],
                        ] as const
                      ).map(([task, label]) => {
                        const isRunning = aiGeneration?.task === task;
                        return (
                          <button
                            key={task}
                            type="button"
                            className="secondary-button ai-icon-button"
                            onClick={() => void handleAiTask(task)}
                            disabled={
                              isEditLocked ||
                              (aiGeneration !== null &&
                                (!isRunning ||
                                  aiGeneration.pairId !== selectedPair?.id))
                            }
                            aria-label={isRunning ? `Cancel: ${label}` : label}
                            title={
                              isRunning
                                ? "Cancel"
                                : isAiConfigured(aiSettings)
                                  ? `${label} (${aiSettings.model})`
                                  : `${label}: set up an AI server first`
                            }
                          >
                            <svg
                              className="ai-icon"
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                            >
                              {isRunning ? (
                                <rect
                                  x="7"
                                  y="7"
                                  width="10"
                                  height="10"
                                  rx="1.5"
                                />
                              ) : task === "description" ? (
                                <>
                                  <rect
                                    x="4"
                                    y="8"
                                    width="16"
                                    height="12"
                                    rx="3"
                                  />
                                  <path d="M12 8V4.5M2 13v3M22 13v3M9.5 16.5h5" />
                                  <circle cx="12" cy="3.5" r="1" />
                                  <circle cx="9" cy="12.5" r="1" />
                                  <circle cx="15" cy="12.5" r="1" />
                                </>
                              ) : (
                                <>
                                  <path d="M3 4v6.6a2 2 0 0 0 .6 1.4l8.4 8.4a2 2 0 0 0 2.8 0l5.6-5.6a2 2 0 0 0 0-2.8L12 3.6a2 2 0 0 0-1.4-.6H4a1 1 0 0 0-1 1z" />
                                  <circle cx="7.5" cy="7.5" r="1.25" />
                                </>
                              )}
                            </svg>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        className="secondary-button ai-icon-button"
                        onClick={() => setIsAiSettingsOpen(true)}
                        aria-label="AI settings"
                        title="AI settings"
                      >
                        <svg
                          className="ai-icon"
                          viewBox="0 0 24 24"
                          aria-hidden="true"
                        >
                          <circle cx="12" cy="12" r="3" />
                          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
                        </svg>
                      </button>
                    </div>
                  ) : null}

                  {!isSelectedVideo && (aiGeneration || aiMessage) ? (
                    <p
                      className={`ai-describe-message${
                        !aiGeneration && aiMessage?.kind === "error"
                          ? " error"
                          : ""
                      }`}
                      role={
                        !aiGeneration && aiMessage?.kind === "error"
                          ? "alert"
                          : "status"
                      }
                    >
                      {aiGeneration ? aiGeneration.status : aiMessage?.message}
                    </p>
                  ) : null}

                  {visibleAiSuggestions ? (
                    <section
                      className="ai-suggestions"
                      aria-label="AI suggestions"
                    >
                      {visibleAiSuggestions.tags.length ? (
                        <div className="ai-suggestion-row">
                          <span className="ai-suggestion-label">
                            Suggested tags
                          </span>
                          <div className="ai-suggestion-chips">
                            {visibleAiSuggestions.tags.map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                className="ai-suggestion-chip"
                                onClick={() => acceptAiTags([tag])}
                                disabled={isEditLocked}
                                aria-label={`Add tag ${tag}`}
                              >
                                <span aria-hidden="true">+</span> {tag}
                              </button>
                            ))}
                            {visibleAiSuggestions.tags.length > 1 ? (
                              <button
                                type="button"
                                className="secondary-button ai-suggestion-action"
                                onClick={() =>
                                  acceptAiTags(visibleAiSuggestions.tags)
                                }
                                disabled={isEditLocked}
                              >
                                Add all
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                      {visibleAiSuggestions.location ? (
                        <div className="ai-suggestion-row">
                          <span className="ai-suggestion-label">
                            Suggested location
                          </span>
                          {visibleAiSuggestions.location.place ? (
                            <div className="ai-suggestion-place">
                              <span>
                                {describePlace(
                                  visibleAiSuggestions.location.place,
                                )}
                                <span className="ai-suggestion-evidence">
                                  {
                                    visibleAiSuggestions.location.suggestion
                                      .evidence
                                  }
                                </span>
                              </span>
                              <button
                                type="button"
                                className="secondary-button ai-suggestion-action"
                                onClick={() => {
                                  const place =
                                    visibleAiSuggestions.location?.place;
                                  if (place) {
                                    acceptAiLocation(place);
                                  }
                                }}
                                disabled={isEditLocked}
                              >
                                Set location
                              </button>
                            </div>
                          ) : (
                            <span className="ai-suggestion-place">
                              {visibleAiSuggestions.location.suggestion.name}{" "}
                              <span className="ai-suggestion-evidence">
                                Not found by the place search; search for it
                                under Location to set it.
                              </span>
                            </span>
                          )}
                        </div>
                      ) : null}
                      <button
                        type="button"
                        className="ai-suggestions-dismiss"
                        onClick={() => setAiSuggestions(null)}
                        aria-label="Dismiss AI suggestions"
                        title="Dismiss suggestions"
                      >
                        <span aria-hidden="true">&times;</span>
                      </button>
                    </section>
                  ) : null}

                  <button
                    type="button"
                    className="metadata-details-toggle"
                    aria-expanded={isMetadataEntryExpanded}
                    aria-controls="additional-details"
                    onClick={() =>
                      setIsMetadataEntryExpanded((current) => !current)
                    }
                  >
                    <span>Additional Details</span>
                    <span className="metadata-details-action">
                      {isMetadataEntryExpanded ? "Collapse" : "Expand"}
                    </span>
                  </button>

                  {isMetadataEntryExpanded ? (
                    <div id="additional-details" className="additional-details">
                      <section
                        className="detail-box metadata-tags"
                        aria-labelledby="tags-heading"
                      >
                        <h3 id="tags-heading">
                          <label htmlFor="new-tag">Tags</label>
                        </h3>
                        <div className="detail-box-row">
                          <TagInput
                            id="new-tag"
                            inputRef={tagInputRef}
                            suggestions={tagSuggestions}
                            selectedTags={metadata.tags}
                            onAdd={addTag}
                            placeholder="Type a new tag"
                            disabled={isEditLocked}
                            lookupError={immichTagError}
                          />
                          {metadata.tags.length ? (
                            <div
                              className="selected-tags"
                              aria-label="Selected tags"
                            >
                              {metadata.tags.map((tag) => (
                                <button
                                  key={tag.toLocaleLowerCase()}
                                  type="button"
                                  onClick={() => toggleTag(tag)}
                                  disabled={isEditLocked}
                                  aria-label={`Remove ${tag}`}
                                >
                                  {tag} <span aria-hidden="true">&times;</span>
                                </button>
                              ))}
                            </div>
                          ) : (
                            <p className="field-help">No tags yet.</p>
                          )}
                        </div>

                        <fieldset className="recent-tags">
                          <legend>Recent tags</legend>
                          {recentTags.length ? (
                            <div className="recent-tag-options">
                              {recentTags.map((tag) => (
                                <label key={tag.toLocaleLowerCase()}>
                                  <input
                                    type="checkbox"
                                    checked={metadata.tags.some(
                                      (selectedTag) =>
                                        selectedTag.toLocaleLowerCase() ===
                                        tag.toLocaleLowerCase(),
                                    )}
                                    onChange={() => toggleTag(tag)}
                                    disabled={isEditLocked}
                                  />
                                  <span>{tag}</span>
                                </label>
                              ))}
                            </div>
                          ) : (
                            <span className="field-help">
                              Tags from recently modified XMP files appear here.
                            </span>
                          )}
                        </fieldset>
                      </section>

                      <section
                        className="detail-box metadata-location"
                        aria-labelledby="location-heading"
                      >
                        <h3 id="location-heading">
                          <label htmlFor="image-location">Location</label>
                        </h3>
                        <LocationPicker
                          canClear={!(immichSource && hasStoredLocation)}
                          id="image-location"
                          value={metadata.location}
                          onChange={updateLocation}
                          disabled={isEditLocked}
                        />
                      </section>
                    </div>
                  ) : null}

                  {immichSource ? null : (
                    <div className="do-not-upload">
                      <button
                        type="button"
                        className={`secondary-button do-not-upload-toggle${
                          selectedPair?.doNotUpload
                            ? " do-not-upload-toggle--active"
                            : ""
                        }`}
                        aria-label="Do not upload"
                        aria-pressed={selectedPair?.doNotUpload ?? false}
                        aria-describedby="do-not-upload-help"
                        title="Do not upload (Space)"
                        onClick={() => void toggleDoNotUpload()}
                        disabled={!selectedPair || isImageControlLocked}
                      >
                        <svg
                          className="do-not-upload-icon"
                          viewBox="0 0 24 24"
                          aria-hidden="true"
                          focusable="false"
                        >
                          <path d="M12 16V5M7 10l5-5 5 5M5 19h14M4 4l16 16" />
                        </svg>
                      </button>
                      <span id="do-not-upload-help" className="visually-hidden">
                        Press Space to toggle. Flagged files are renamed with
                        &ldquo;_exclude&rdquo; and skipped by Immich uploads.
                      </span>
                    </div>
                  )}
                </div>

                {immichNotice ? (
                  <p className="immich-photo-notice" role="status">
                    {immichNotice}
                  </p>
                ) : null}

                {selectedPair?.excludeMismatch ? (
                  <p className="do-not-upload-warning" role="status">
                    Only one side of this group is flagged Do not upload. Toggle
                    the flag to rename both sides to match.
                  </p>
                ) : null}
                {selectedDoNotUploadError ? (
                  <p className="do-not-upload-error" role="alert">
                    {selectedDoNotUploadError}
                  </p>
                ) : null}
              </aside>

              <section className="viewer-panel">
                <div className="viewer-toolbar">
                  <button
                    type="button"
                    className="back-to-grid"
                    onClick={() => void returnToGrid()}
                    disabled={isTransitionLocked}
                  >
                    <span aria-hidden="true">&larr;</span> Back to grid
                  </button>
                  <label
                    className="size-control"
                    title={
                      isExpanded
                        ? "Image height applies to the collapsed view"
                        : undefined
                    }
                  >
                    <span>Image height</span>
                    <input
                      type="range"
                      min={MIN_COLLAPSED_IMAGE_HEIGHT}
                      max={MAX_COLLAPSED_IMAGE_HEIGHT}
                      step={COLLAPSED_IMAGE_HEIGHT_STEP}
                      value={collapsedImageHeight}
                      onChange={(event) =>
                        setCollapsedImageHeight(
                          clampCollapsedImageHeight(Number(event.target.value)),
                        )
                      }
                      aria-valuetext={`${collapsedImageHeight} pixels`}
                      disabled={isExpanded}
                    />
                    <output aria-hidden="true">{collapsedImageHeight}px</output>
                  </label>
                  <button
                    type="button"
                    onClick={() => void navigateToIndex(selectedIndex - 1)}
                    disabled={selectedIndex === 0 || isImageControlLocked}
                  >
                    Previous
                  </button>

                  <label className="image-counter">
                    <span className="visually-hidden">Go to image</span>
                    <input
                      type="number"
                      min={1}
                      max={displayPairs.length}
                      value={imageNumberInput}
                      onChange={(event) =>
                        setImageNumberInput(event.target.value)
                      }
                      onKeyDown={handleImageNumberKeyDown}
                      disabled={isImageControlLocked}
                      aria-label={`Go to image number, current image ${selectedIndex + 1} of ${displayPairs.length}`}
                    />
                    <span aria-hidden="true">
                      / {displayPairs.length}
                      {immichCursor ? "+" : ""}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void navigateToIndex(selectedIndex + 1)}
                    disabled={
                      selectedIndex >= displayPairs.length - 1 ||
                      isImageControlLocked
                    }
                  >
                    Next
                  </button>
                </div>

                <div
                  className={`image-stack${
                    !selectedPair ||
                    (!selectedPair.backPath &&
                      !selectedPair.stackedPhotos?.length) ||
                    isExpanded
                      ? " image-stack--single"
                      : ""
                  }${isExpanded ? " image-stack--expanded" : ""}`}
                  style={imageStackStyle}
                >
                  {displayPairs.length > 0 ? (
                    <>
                      <div className="image-card">
                        <div className="image-card-header">
                          <div className="image-label">
                            {isSelectedVideo
                              ? "Video"
                              : selectedPair?.liveVideoPath
                                ? "Live photo"
                                : "Front image"}
                            {selectedPair?.doNotUpload ? (
                              <span className="do-not-upload-badge">
                                Do not upload
                              </span>
                            ) : null}
                          </div>
                          <div className="image-actions">
                            {selectedPair?.liveVideoPath ? (
                              <div
                                className="live-photo-toggle"
                                role="group"
                                aria-label="Show the live photo's"
                              >
                                <button
                                  type="button"
                                  aria-pressed={!isShowingLiveVideo}
                                  onClick={() => setLiveVideoPairId(null)}
                                >
                                  Still
                                </button>
                                <button
                                  type="button"
                                  aria-pressed={isShowingLiveVideo}
                                  onClick={() =>
                                    setLiveVideoPairId(selectedPair.id)
                                  }
                                >
                                  Video
                                </button>
                              </div>
                            ) : null}
                            {canRotateSelectedFront ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => rotateImage("front", -90)}
                                  disabled={isImageControlLocked}
                                >
                                  Rotate left
                                </button>
                                <button
                                  type="button"
                                  onClick={() => rotateImage("front", 90)}
                                  disabled={isImageControlLocked}
                                >
                                  Rotate right
                                </button>
                              </>
                            ) : null}
                            <button
                              type="button"
                              onClick={toggleExpanded}
                              disabled={isImageControlLocked}
                            >
                              {isExpanded ? "Collapse" : "Expand"}
                            </button>
                          </div>
                        </div>
                        {selectedPair &&
                        (isSelectedVideo || isShowingLiveVideo) &&
                        getPhotoApi() ? (
                          <SelectedVideo
                            key={`${selectedPair.id}-${isShowingLiveVideo ? "live" : "video"}`}
                            pair={selectedPair}
                            isLiveVideo={isShowingLiveVideo}
                            imageVersions={imageVersions}
                          />
                        ) : (
                          <MagnifiedImage
                            filePath={
                              selectedPair && readyPairId === selectedPair.id
                                ? selectedPair.frontPath
                                : ""
                            }
                            version={getDisplayedVersion(
                              selectedPair?.frontPath ?? null,
                              selectedPair?.frontVersion ?? null,
                            )}
                            altText={`${selectedPair?.imageLabel ?? ""}`}
                            rotation={normalizeRotation(
                              rotations.front +
                                (gridRotations.get(selectedPair?.id ?? "") ??
                                  0),
                            )}
                            isExpanded={isExpanded}
                            collapsedHeight={collapsedImageHeight}
                          />
                        )}
                      </div>

                      {selectedPair && selectedPair.backPath ? (
                        <div className="image-card">
                          <div className="image-card-header">
                            <div className="image-label">
                              {immichSource && !selectedPair.isBackLinked
                                ? "Stacked photo 2"
                                : "Back image"}
                            </div>
                            <div className="image-actions">
                              {immichSource ? null : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => rotateImage("back", -90)}
                                    disabled={isImageControlLocked}
                                  >
                                    Rotate left
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => rotateImage("back", 90)}
                                    disabled={isImageControlLocked}
                                  >
                                    Rotate right
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={toggleExpanded}
                                disabled={isImageControlLocked}
                              >
                                {isExpanded ? "Collapse" : "Expand"}
                              </button>
                            </div>
                          </div>
                          <MagnifiedImage
                            filePath={
                              readyPairId === selectedPair.id
                                ? selectedPair.backPath
                                : ""
                            }
                            version={getDisplayedVersion(
                              selectedPair.backPath,
                              selectedPair.backVersion,
                            )}
                            altText={`${selectedPair?.imageLabel ?? ""} backside`}
                            rotation={rotations.back}
                            isExpanded={isExpanded}
                            collapsedHeight={collapsedImageHeight}
                          />
                        </div>
                      ) : null}

                      {selectedPair?.stackedPhotos?.map((photo, index) => (
                        <div className="image-card" key={photo.path}>
                          <div className="image-card-header">
                            <div className="image-label">
                              Stacked photo{" "}
                              {index + (selectedPair.backPath ? 3 : 2)}
                            </div>
                            <div className="image-actions">
                              <button
                                type="button"
                                onClick={toggleExpanded}
                                disabled={isImageControlLocked}
                              >
                                {isExpanded ? "Collapse" : "Expand"}
                              </button>
                            </div>
                          </div>
                          <MagnifiedImage
                            filePath={
                              readyPairId === selectedPair.id ? photo.path : ""
                            }
                            version={photo.version}
                            altText={photo.label}
                            rotation={0}
                            isExpanded={isExpanded}
                            collapsedHeight={collapsedImageHeight}
                          />
                        </div>
                      ))}
                    </>
                  ) : (
                    <p role="status">
                      {getEmptyFilterMessage(imageFilter, pairs.length)}
                    </p>
                  )}
                </div>
              </section>
            </>
          ) : (
            <section
              className="immich-panel"
              aria-labelledby="immich-panel-title"
            >
              <div className="immich-panel-header">
                <span className="eyebrow">Final step</span>
                <h2 id="immich-panel-title" className="immich-panel-title">
                  Upload to Immich
                </h2>
              </div>

              <div className="immich-content">
                <span className="immich-directory">
                  Uploads: {directoryPath}
                  {includeNested ? ` ${folderNestedDescription}` : ""}
                </span>
                {flaggedPairCount > 0 ? (
                  <span className="immich-skipped">
                    {flaggedPairCount} image{flaggedPairCount === 1 ? "" : "s"}{" "}
                    flagged Do not upload will be skipped.
                  </span>
                ) : null}

                <div className="immich-grid">
                  {managedImmichFields?.serverUrl ? (
                    // Shown as text, not a read-only input, so it does not look editable.
                    <div
                      className="immich-managed-field"
                      role="group"
                      aria-labelledby="immich-server-url-label"
                    >
                      <span id="immich-server-url-label">Server URL</span>
                      <span className="immich-managed-value">
                        {immichSettings.serverUrl}
                      </span>
                      <span className="field-help">
                        Set by your administrator.
                      </span>
                    </div>
                  ) : (
                    <label>
                      Server URL
                      <input
                        type="url"
                        value={immichSettings.serverUrl}
                        onChange={(event) =>
                          updateImmichSetting("serverUrl", event.target.value)
                        }
                        placeholder="https://photos.example.com"
                        required
                        disabled={isUploading}
                      />
                    </label>
                  )}

                  {managedImmichFields?.userApiKey ? null : (
                    <label>
                      User API key
                      <input
                        type="password"
                        value={immichSettings.userApiKey}
                        onChange={(event) =>
                          updateImmichSetting("userApiKey", event.target.value)
                        }
                        autoComplete="new-password"
                        required
                        disabled={isUploading}
                      />
                    </label>
                  )}

                  {managedImmichFields?.adminApiKey ? null : (
                    <label>
                      Admin API key
                      <input
                        type="password"
                        value={immichSettings.adminApiKey}
                        onChange={(event) =>
                          updateImmichSetting("adminApiKey", event.target.value)
                        }
                        autoComplete="new-password"
                        required={immichSettings.pauseImmichJobs}
                        disabled={isUploading}
                        aria-describedby="admin-api-key-help"
                      />
                      <span id="admin-api-key-help" className="field-help">
                        Required when pausing Immich jobs.
                      </span>
                    </label>
                  )}

                  {isWebApp() ? (
                    <AlbumCombobox
                      value={immichSettings.albumName}
                      onChange={(albumName) =>
                        updateImmichSetting("albumName", albumName)
                      }
                      disabled={isUploading}
                      settings={{
                        serverUrl: immichSettings.serverUrl,
                        userApiKey: immichSettings.userApiKey,
                      }}
                    />
                  ) : (
                    <label>
                      Target album
                      <input
                        type="text"
                        value={immichSettings.albumName}
                        onChange={(event) =>
                          updateImmichSetting("albumName", event.target.value)
                        }
                        required
                        disabled={isUploading}
                      />
                    </label>
                  )}

                  <div className="immich-tags">
                    <label htmlFor="immich-upload-tag">Tags</label>
                    <TagInput
                      id="immich-upload-tag"
                      suggestions={tagSuggestions}
                      selectedTags={uploadTags}
                      onAdd={(tag) =>
                        updateImmichSetting(
                          "tags",
                          [...uploadTags, tag].join(", "),
                        )
                      }
                      placeholder="family, archive, scanned"
                      disabled={isUploading}
                      lookupError={immichTagError}
                    />
                    {uploadTags.length ? (
                      <div className="selected-tags" aria-label="Upload tags">
                        {uploadTags.map((tag) => (
                          <button
                            key={tag.toLocaleLowerCase()}
                            type="button"
                            onClick={() =>
                              updateImmichSetting(
                                "tags",
                                uploadTags
                                  .filter((current) => current !== tag)
                                  .join(", "),
                              )
                            }
                            disabled={isUploading}
                            aria-label={`Remove ${tag}`}
                          >
                            {tag} <span aria-hidden="true">&times;</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <label>
                    Concurrent tasks
                    <input
                      type="number"
                      min="1"
                      max="20"
                      step="1"
                      value={immichSettings.concurrentTasks}
                      onChange={(event) =>
                        updateImmichSetting(
                          "concurrentTasks",
                          Number(event.target.value),
                        )
                      }
                      required
                      disabled={isUploading}
                    />
                  </label>
                </div>

                <fieldset
                  className="video-compression"
                  disabled={isUploading}
                  aria-describedby="video-compression-help"
                >
                  <legend>Video compression</legend>
                  <label className="checkbox-field">
                    <input
                      type="checkbox"
                      checked={immichSettings.videoCompression.enabled}
                      onChange={(event) =>
                        updateVideoCompression({
                          enabled: event.target.checked,
                        })
                      }
                    />
                    Compress videos before uploading
                  </label>
                  <p
                    id="video-compression-help"
                    className="video-compression-help"
                  >
                    Each standalone video is re-encoded to MP4 at its own
                    resolution and frame rate, and{" "}
                    <strong>the original file is replaced</strong>. Live photo
                    videos, videos flagged &quot;Do not upload&quot;, and videos
                    already compressed are left as they are. If any video cannot
                    be compressed, the upload does not start.
                  </p>
                  {immichSettings.videoCompression.enabled ? (
                    <div className="video-compression-options">
                      <label>
                        Video codec
                        <select
                          value={immichSettings.videoCompression.codec}
                          onChange={(event) => {
                            const codec =
                              event.target.value === "h264" ? "h264" : "h265";
                            updateVideoCompression({
                              codec,
                              crf: VIDEO_COMPRESSION_LIMITS[codec].defaultCrf,
                            });
                          }}
                          aria-describedby="video-compression-codec-help"
                        >
                          <option value="h264">H.264 (AVC)</option>
                          <option value="h265">H.265 (HEVC)</option>
                        </select>
                        <span
                          id="video-compression-codec-help"
                          className="field-help"
                        >
                          {immichSettings.videoCompression.codec === "h265"
                            ? "Smaller files, but many browsers show no picture for them, and Immich usually stores an extra H.264 copy to play."
                            : "Plays in every browser, and Immich plays it as uploaded."}
                        </span>
                      </label>
                      <label>
                        Quality (CRF {compressionCrfLimits.minCrf}–
                        {compressionCrfLimits.maxCrf})
                        <input
                          type="number"
                          min={compressionCrfLimits.minCrf}
                          max={compressionCrfLimits.maxCrf}
                          step="1"
                          value={immichSettings.videoCompression.crf}
                          onChange={(event) =>
                            updateVideoCompression({
                              crf: Number(event.target.value),
                            })
                          }
                          required
                          aria-describedby="video-compression-crf-help"
                        />
                        <span
                          id="video-compression-crf-help"
                          className="field-help"
                        >
                          Lower is better quality and a bigger file.
                        </span>
                      </label>
                      <label>
                        Encoder preset
                        <select
                          value={immichSettings.videoCompression.preset}
                          onChange={(event) =>
                            updateVideoCompression({
                              preset:
                                event.target.value === "slow"
                                  ? "slow"
                                  : "medium",
                            })
                          }
                        >
                          <option value="medium">Medium</option>
                          <option value="slow">
                            Slow: smaller files, takes longer
                          </option>
                        </select>
                      </label>
                      <label>
                        Audio (AAC-LC)
                        <select
                          value={
                            immichSettings.videoCompression.audioBitrateKbps
                          }
                          onChange={(event) =>
                            updateVideoCompression({
                              audioBitrateKbps: Number(event.target.value),
                            })
                          }
                        >
                          <option value={128}>128 kbps</option>
                          <option value={160}>160 kbps</option>
                          <option value={192}>192 kbps</option>
                        </select>
                      </label>
                      <div className="video-compression-test">
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => void handleCompressVideosNow()}
                          disabled={isImageControlLocked || !directoryPath}
                          aria-describedby="video-compression-test-help"
                        >
                          {isUploading && uploadTask === "compress"
                            ? "Compressing..."
                            : "Compress videos now"}
                        </button>
                        <span id="video-compression-test-help">
                          Runs the same compression with these settings
                          {includeNested ? " (including nested folders)" : ""},
                          replacing the originals, but does not upload anything.
                        </span>
                      </div>
                    </div>
                  ) : null}
                </fieldset>

                <div className="immich-actions">
                  <label className="checkbox-field">
                    <input
                      type="checkbox"
                      checked={immichSettings.pauseImmichJobs}
                      onChange={(event) =>
                        updateImmichSetting(
                          "pauseImmichJobs",
                          event.target.checked,
                        )
                      }
                      disabled={isUploading}
                    />
                    Pause Immich background jobs during upload
                  </label>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={handleImmichUpload}
                    disabled={isImageControlLocked || !canUploadToImmich}
                  >
                    {isUploading && uploadTask === "upload"
                      ? "Uploading..."
                      : "Upload to Immich"}
                  </button>
                </div>

                <div className="immich-result" role="status" aria-live="polite">
                  <strong>{immichStatus}</strong>
                  {isUploading ? (
                    <div className="immich-progress">
                      <progress
                        className="immich-progress-bar"
                        aria-label={
                          uploadTask === "compress"
                            ? "Video compression is running"
                            : "Immich upload is processing"
                        }
                      />
                      <span>
                        Processing for {formatElapsedTime(uploadElapsedSeconds)}
                        .
                        {uploadTask === "compress"
                          ? " Activity below updates while videos are compressed."
                          : " Activity below updates while immich-go is running."}
                      </span>
                    </div>
                  ) : null}
                  {compressionItems.length ? (
                    <ul
                      className="compression-list"
                      aria-label="Video compression progress"
                    >
                      {compressionItems.map((item) => (
                        <li
                          key={item.name}
                          className={`compression-item compression-item-${item.status}`}
                        >
                          <span className="compression-item-name">
                            {item.name}
                          </span>
                          <span className="compression-item-status">
                            {VIDEO_COMPRESSION_STATUS_LABELS[item.status]}
                            {item.status === "in-progress"
                              ? ` ${Math.round(item.fraction * 100)}%`
                              : ""}
                          </span>
                          {item.status === "in-progress" ? (
                            <progress
                              className="compression-item-bar"
                              max={1}
                              value={item.fraction}
                              aria-label={`${item.name} compression progress`}
                            />
                          ) : null}
                          {item.detail ? (
                            <span className="compression-item-detail">
                              {item.detail}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {immichOutput ? (
                    <pre
                      ref={immichOutputRef}
                      onScroll={(event) => {
                        const outputElement = event.currentTarget;
                        const distanceFromBottom =
                          outputElement.scrollHeight -
                          outputElement.scrollTop -
                          outputElement.clientHeight;
                        isImmichOutputFollowingRef.current =
                          distanceFromBottom < 24;
                      }}
                    >
                      {immichOutput}
                    </pre>
                  ) : null}
                </div>

                {hasUploadedFolder && !folderState.processed ? (
                  <div
                    className="immich-mark-processed"
                    role="group"
                    aria-label="Mark folder as processed"
                  >
                    <span>Mark folder as processed?</span>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => void handleSetFolderProcessed(true, false)}
                      disabled={isTransitionLocked}
                    >
                      This folder
                    </button>
                    {hasSubfolders ? (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() =>
                          void handleSetFolderProcessed(true, true)
                        }
                        disabled={isTransitionLocked}
                      >
                        This folder and all subfolders
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </section>
          )}
        </main>
      )}

      {confirmDialog}
      <ImmichSourceDialog
        isOpen={isImmichDialogOpen}
        connection={{
          serverUrl: immichSettings.serverUrl,
          userApiKey: immichSettings.userApiKey,
        }}
        managed={{
          serverUrl: Boolean(managedImmichFields?.serverUrl),
          userApiKey: Boolean(managedImmichFields?.userApiKey),
        }}
        loadAlbums={async () => (await getPhotoApi()?.listImmichAlbums()) ?? []}
        saveConnection={saveImmichConnection}
        onSelect={(selection) => void openImmichSource(selection, immichOrder)}
        onCancel={() => setIsImmichDialogOpen(false)}
      />
      <CompressionSummaryDialog
        summary={compressionSummary?.summary ?? null}
        isCompressOnly={compressionSummary?.isCompressOnly ?? false}
        onClose={() => setCompressionSummary(null)}
      />

      <SetFolderDateModal
        isOpen={isSetFolderDateModalOpen}
        totalCount={pairs.length}
        nestedFolderCount={includeNested ? folderCount : null}
        onConfirm={(date) => void handleConfirmSetFolderDate(date)}
        onClose={() => setIsSetFolderDateModalOpen(false)}
        isSubmitting={isSettingFolderDate}
      />
      <AiSettingsDialog
        isOpen={isAiSettingsOpen}
        settings={aiSettings}
        onSave={handleSaveAiSettings}
        onCancel={() => setIsAiSettingsOpen(false)}
      />
      <SetLocationModal
        isOpen={isSetLocationModalOpen}
        selectedCount={selectedGridIds.size}
        isSubmitting={isSettingLocation}
        failures={setLocationFailures}
        countExisting={countSelectedLocations}
        onConfirm={(location) => void handleConfirmSetLocation(location)}
        onClose={() => setIsSetLocationModalOpen(false)}
      />
      <AddTagsModal
        isOpen={isAddTagsModalOpen}
        selectedCount={selectedGridIds.size}
        suggestions={tagSuggestions}
        lookupError={immichTagError}
        isSubmitting={isAddingTags}
        failures={addTagsFailures}
        onConfirm={(tags) => void handleConfirmAddTags(tags)}
        onClose={() => setIsAddTagsModalOpen(false)}
      />
      <SetFolderDateModal
        isOpen={isSelectedDateModalOpen}
        note={
          immichSource
            ? "The date is saved to Immich. Each photo keeps its time of day, description and tags."
            : undefined
        }
        totalCount={pairs.length}
        nestedFolderCount={null}
        selectedCount={selectedGridIds.size}
        onConfirm={(date) => void handleConfirmSetSelectedDate(date)}
        onClose={() => setIsSelectedDateModalOpen(false)}
        isSubmitting={isSettingFolderDate}
      />
    </div>
  );
}

export default App;
