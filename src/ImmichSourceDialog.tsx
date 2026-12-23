import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ImmichAlbum } from "./webApi";
import "./ConfirmDialog.css";
import "./ImmichSourceDialog.css";

/** What to open: one album, or the whole library when albumId is null. */
export type ImmichSelection = { albumId: string | null; title: string };

export type ImmichConnection = { serverUrl: string; userApiKey: string };

type ImmichSourceDialogProps = {
  isOpen: boolean;
  connection: ImmichConnection;
  /** The connection values an administrator or the sign-in provides, which are not asked for. */
  managed: { serverUrl: boolean; userApiKey: boolean };
  loadAlbums: () => Promise<ImmichAlbum[]>;
  saveConnection: (connection: ImmichConnection) => Promise<void>;
  onSelect: (selection: ImmichSelection) => void;
  onCancel: () => void;
};

const getMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Immich could not be reached.";

/**
 * Chooses which Immich photos to open: an album or all photos. Asks for the server and API key first when they
 * are missing or do not work.
 */
const ImmichSourceDialogContent = ({
  connection,
  managed,
  loadAlbums,
  saveConnection,
  onSelect,
  onCancel,
}: Omit<ImmichSourceDialogProps, "isOpen">) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [albums, setAlbums] = useState<ImmichAlbum[] | null>(null);
  const [error, setError] = useState("");
  const [isConfigured] = useState(
    () =>
      (managed.serverUrl || Boolean(connection.serverUrl)) &&
      (managed.userApiKey || Boolean(connection.userApiKey)),
  );
  const [isEditingConnection, setIsEditingConnection] = useState(!isConfigured);
  const [isConnecting, setIsConnecting] = useState(false);
  const [draft, setDraft] = useState(connection);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  // Only the first load happens on opening; after that, connecting loads the albums again.
  const loadAlbumsRef = useRef(loadAlbums);
  useEffect(() => {
    if (!isConfigured) {
      return;
    }
    let isMounted = true;
    loadAlbumsRef.current().then(
      (loaded) => {
        if (isMounted) {
          setAlbums(loaded);
        }
      },
      (loadError) => {
        if (isMounted) {
          setError(getMessage(loadError));
          setIsEditingConnection(true);
        }
      },
    );
    return () => {
      isMounted = false;
    };
  }, [isConfigured]);

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setIsConnecting(true);
    setError("");
    try {
      await saveConnection({
        serverUrl: draft.serverUrl.trim(),
        userApiKey: draft.userApiKey.trim(),
      });
      setAlbums(await loadAlbums());
      setIsEditingConnection(false);
    } catch (connectError) {
      setError(getMessage(connectError));
    } finally {
      setIsConnecting(false);
    }
  };

  const wanted = query.trim().toLocaleLowerCase();
  const matches = (albums ?? []).filter((album) =>
    album.albumName.toLocaleLowerCase().includes(wanted),
  );
  const canConnect =
    (managed.serverUrl || Boolean(draft.serverUrl.trim())) &&
    (managed.userApiKey || Boolean(draft.userApiKey.trim()));

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog immich-source-dialog"
      aria-labelledby="immich-source-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onCancel();
        }
      }}
    >
      <div className="confirm-dialog-content">
        <header className="confirm-dialog-header">
          <h2 id="immich-source-title">Open photos from Immich</h2>
        </header>
        <div className="confirm-dialog-body">
          {error ? (
            <p className="immich-source-error" role="alert">
              {error}
            </p>
          ) : null}
          {isEditingConnection ? (
            <form className="immich-source-connection" onSubmit={connect}>
              {managed.serverUrl ? null : (
                <label>
                  Immich server URL
                  <input
                    type="url"
                    value={draft.serverUrl}
                    placeholder="https://photos.example.com"
                    onChange={(event) =>
                      setDraft({ ...draft, serverUrl: event.target.value })
                    }
                    required
                  />
                </label>
              )}
              {managed.userApiKey ? null : (
                <label>
                  API key
                  <input
                    type="password"
                    autoComplete="off"
                    value={draft.userApiKey}
                    onChange={(event) =>
                      setDraft({ ...draft, userApiKey: event.target.value })
                    }
                    required
                  />
                </label>
              )}
              <p className="immich-source-hint">
                The key needs these permissions: user.read, album.read,
                asset.read, asset.view, asset.update, stack.read, tag.read,
                tag.create and tag.asset.
              </p>
              <button
                type="submit"
                className="primary-button"
                disabled={!canConnect || isConnecting}
              >
                {isConnecting ? "Connecting…" : "Connect"}
              </button>
            </form>
          ) : albums ? (
            <>
              <button
                type="button"
                className="immich-source-option"
                onClick={() => onSelect({ albumId: null, title: "All photos" })}
              >
                <strong>All photos</strong>
                <span>Your whole library</span>
              </button>
              <label className="immich-source-search">
                <span className="visually-hidden">Search albums</span>
                <input
                  type="search"
                  value={query}
                  placeholder={`Search ${albums.length} album${albums.length === 1 ? "" : "s"}`}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              {matches.length ? (
                <ul className="immich-source-albums" aria-label="Albums">
                  {matches.map((album) => (
                    <li key={album.id}>
                      <button
                        type="button"
                        className="immich-source-option"
                        onClick={() =>
                          onSelect({
                            albumId: album.id,
                            title: album.albumName,
                          })
                        }
                      >
                        <strong>{album.albumName}</strong>
                        <span>
                          {album.assetCount}{" "}
                          {album.assetCount === 1 ? "item" : "items"}
                          {album.shared ? ", shared" : ""}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status">
                  {albums.length ? "No albums match." : "There are no albums."}
                </p>
              )}
            </>
          ) : (
            <p role="status">Loading albums…</p>
          )}
        </div>
        <footer className="confirm-dialog-footer">
          {!isEditingConnection &&
          albums &&
          !(managed.serverUrl && managed.userApiKey) ? (
            <button
              type="button"
              className="secondary-button immich-source-change"
              onClick={() => setIsEditingConnection(true)}
            >
              Change connection
            </button>
          ) : null}
          <button type="button" className="secondary-button" onClick={onCancel}>
            Cancel
          </button>
        </footer>
      </div>
    </dialog>
  );
};

export const ImmichSourceDialog = ({
  isOpen,
  ...props
}: ImmichSourceDialogProps) =>
  isOpen ? <ImmichSourceDialogContent {...props} /> : null;
