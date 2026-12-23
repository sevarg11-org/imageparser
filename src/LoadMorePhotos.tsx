import { useEffect, useRef } from "react";

type LoadMorePhotosProps = {
  /** Loads as soon as the end of the grid comes near, instead of waiting for the button. */
  isAutomatic: boolean;
  isLoading: boolean;
  error: string;
  onLoad: () => Promise<void>;
};

/**
 * The end of a grid whose photos load in pages.
 */
export const LoadMorePhotos = ({
  isAutomatic,
  isLoading,
  error,
  onLoad,
}: LoadMorePhotosProps) => {
  const elementRef = useRef<HTMLDivElement>(null);

  // Observing again after each page also reports an end that is still in view, so short pages keep loading.
  useEffect(() => {
    const element = elementRef.current;
    if (!element || !isAutomatic || isLoading) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void onLoad();
        }
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [isAutomatic, isLoading, onLoad]);

  return (
    <div ref={elementRef} className="load-more-photos">
      {error ? <p role="alert">{error}</p> : null}
      <button
        type="button"
        className="secondary-button"
        onClick={() => void onLoad()}
        disabled={isLoading}
      >
        {isLoading ? "Loading photos…" : "Load more photos"}
      </button>
    </div>
  );
};
