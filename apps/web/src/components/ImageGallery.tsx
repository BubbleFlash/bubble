import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, MouseEvent, PointerEvent, ReactNode, TouchEvent } from "react";
import AssetImage from "./AssetImage";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import { useNearViewport } from "../hooks/useNearViewport";
import type { FeedCardState } from "../lib/feedWindow";
import { imageDimensions, type ImageDimensionsByUrl } from "@commune/shared";
import { galleryRatio, GALLERY_GAP, isGalleryCarousel, landscapeGridRows, landscapeRatios, landscapeStackedColumn } from "../lib/galleryGeometry";

function GalleryImage({ src, alt, hidden, ratio, onSettled, onMeasure }: {
  src: string; alt: string; hidden: boolean; ratio: number; onSettled?: (loaded: boolean) => void; onMeasure?: (ratio: number) => void;
}) {
  const [image, setImage] = useState<{ state: "loading" | "loaded" | "error"; ratio?: number }>({ state: "loading" });
  const { state } = image;
  useLayoutEffect(() => {
    if (state !== "loading") onSettled?.(state === "loaded");
  }, [state, onSettled]);
  return <span className={`gallery-image${state === "loaded" ? "" : " gallery-image--waiting"}`}
    style={{ aspectRatio: ratio, "--photo-ratio": image.ratio } as CSSProperties}>
    {state === "loading" && <span className="gallery-image__loading" role="status" aria-label="Загрузка изображения" />}
    {state === "error" && <span className="gallery-image__error">Не удалось загрузить изображение</span>}
    <AssetImage src={src} alt={alt} draggable={false} loading="eager" decoding="async"
      preview="post" sizes="(max-width: 600px) calc(100vw - 70px), (max-width: 1100px) calc(100vw - 64px), 760px"
      fetchPriority={hidden ? "low" : "auto"}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
        const naturalRatio = naturalWidth && naturalHeight ? naturalWidth / naturalHeight : undefined;
        if (naturalRatio) onMeasure?.(naturalRatio);
        setImage({ state: "loaded", ratio: naturalRatio });
      }} onError={() => setImage({ state: "error" })} />
  </span>;
}

export default function ImageGallery({ images, alt, dimensions, mobileCarouselFrom = 3, retained, renderTrigger }: {
  images: string[]; alt: string; dimensions?: ImageDimensionsByUrl; mobileCarouselFrom?: number; retained?: FeedCardState;
  renderTrigger?: (open: (index: number) => void) => ReactNode;
}) {
  const [index, setIndex] = useState<number | null>(null);
  const [slide, setSlide] = useState(() => Math.max(0, images.indexOf(retained?.slideUrl ?? "")));
  const [readySlide, setReadySlide] = useState<{ index: number; url: string }>();
  const [failedSlide, setFailedSlide] = useState<number>();
  const [measuredRatios, setMeasuredRatios] = useState<Record<string, number> | undefined>(() => retained?.galleryRatios && { ...retained.galleryRatios });
  const { ref: gallery, near } = useNearViewport<HTMLDivElement>("240px 0px");
  const responsive = isGalleryCarousel(images.length, true, mobileCarouselFrom) !== isGalleryCarousel(images.length, false);
  const [mobile, setMobile] = useState(() => responsive && window.matchMedia("(max-width: 600px)").matches);
  const [showArrows, setShowArrows] = useState(true);
  const [fullSize, setFullSize] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const imageScroll = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout>>();
  const closeViewer = () => {
    // close() restores focus immediately, but its close event is queued. Clear
    // the selected image now so Enter can immediately open that image again.
    dialog.current?.close();
    clearTimeout(hideTimer.current);
    setIndex(null);
    setFullSize(false);
  };
  const backdrop = useDialogBackdrop(closeViewer);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const mouseDrag = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null);
  const suppressClick = useRef(false);
  const clickTimer = useRef<ReturnType<typeof setTimeout>>();
  const showTemporarily = useCallback((isTouch = window.matchMedia("(pointer: coarse)").matches) => {
    if (images.length < 2) return;
    setShowArrows(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setShowArrows(false), isTouch ? 500 : 2200);
  }, [images.length]);
  useLayoutEffect(() => {
    if (!responsive) return;
    const media = window.matchMedia("(max-width: 600px)");
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [responsive]);
  useEffect(() => () => { clearTimeout(hideTimer.current); clearTimeout(clickTimer.current); }, []);
  useEffect(() => {
    if (index !== null && !dialog.current?.open) { dialog.current?.showModal(); showTemporarily(); }
  }, [index, showTemporarily]);
  useEffect(() => {
    imageScroll.current?.scrollTo(0, 0);
  }, [index, fullSize]);
  const requestedSlide = images.length ? slide % images.length : 0;
  const requestedUrl = images[requestedSlide];
  const settleSlide = useCallback((loaded: boolean) => {
    if (loaded && requestedUrl) {
      if (retained) retained.slideUrl = requestedSlide === 0 ? undefined : requestedUrl;
      setReadySlide({ index: requestedSlide, url: requestedUrl });
    }
    else setFailedSlide(requestedSlide);
  }, [requestedSlide, requestedUrl, retained]);
  if (!images.length) return null;
  const move = (offset: number) => setIndex((current) => current === null ? null : (current + offset + images.length) % images.length);
  const visibleSlide = readySlide && images[readySlide.index] === readySlide.url ? readySlide.index : requestedSlide;
  const switching = visibleSlide !== requestedSlide;
  const carousel = isGalleryCarousel(images.length, mobile, mobileCarouselFrom);
  const firstUrl = images[0]!;
  const single = images.length === 1;
  // In the windowed feed an unknown-size legacy photo keeps its reserved
  // slot. The image itself still fits its natural aspect ratio inside it.
  const measure = single && !retained && !renderTrigger && !imageDimensions(firstUrl, dimensions);
  const canMeasureGrid = !single && !isGalleryCarousel(images.length, false);
  const landscape = single ? undefined : landscapeRatios(images, dimensions, carousel ? undefined : measuredRatios);
  const landscapeGrid = !carousel ? landscape : undefined;
  const stackedColumn = landscapeGrid?.length === 3 ? landscapeStackedColumn(landscapeGrid) : undefined;
  const gridWidths = landscapeGrid && !stackedColumn ? landscapeGridRows(landscapeGrid).flatMap(row => {
    const total = row.reduce((sum, value) => sum + value, 0);
    return row.map(value => `calc((100% - ${GALLERY_GAP * (row.length - 1)}px) * ${value / total})`);
  }) : undefined;
  const measuredFirst = measure ? measuredRatios?.[firstUrl] : undefined;
  const ratio = carousel && landscape ? Math.max(...landscape) : measuredFirst ?? galleryRatio(firstUrl, dimensions);
  const slides = renderTrigger ? null : images.map((url, i) => {
    const distance = Math.abs(i - requestedSlide);
    // Keep the displayed image mounted while loading the requested image and its neighbors.
    if (carousel && i !== visibleSlide && (!near || Math.min(distance, images.length - distance) > 1)) return null;
    const photoRatio = landscapeGrid?.[i] ?? ratio;
    const measureGrid = canMeasureGrid && !imageDimensions(url, dimensions) && measuredRatios?.[url] === undefined;
    return <button type="button" className="image-gallery__item" key={`${url}-${i}`}
      style={gridWidths ? { "--gallery-item-width": gridWidths[i] } as CSSProperties : undefined}
      hidden={carousel && i !== visibleSlide} onClick={() => setIndex(i)}
      aria-label={`Открыть изображение ${i + 1} из ${images.length}`}>
      {near ? <GalleryImage src={url} alt={alt} ratio={photoRatio} hidden={carousel && i !== visibleSlide && i !== requestedSlide}
        onSettled={carousel && i === requestedSlide ? settleSlide : undefined}
        onMeasure={measure || measureGrid ? (naturalRatio) => {
          if (measureGrid && retained) (retained.galleryRatios ??= {})[url] = naturalRatio;
          setMeasuredRatios(current => ({ ...current, [url]: naturalRatio }));
        } : undefined}
      /> : <span className="gallery-image gallery-image--waiting" style={{ aspectRatio: photoRatio }} />}
    </button>;
  });
  const moveSlide = (offset: number) => {
    setFailedSlide(undefined);
    setSlide(current => (current + offset + images.length) % images.length);
  };
  const startSwipe = (event: TouchEvent) => {
    if (event.touches.length !== 1) { touch.current = null; return; }
    touch.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY };
  };
  const endSwipe = (event: TouchEvent, action: (offset: number) => void) => {
    const start = touch.current;
    touch.current = null;
    const end = event.changedTouches[0];
    if (!start || !end) return;
    const dx = end.clientX - start.x;
    const dy = end.clientY - start.y;
    if (Math.abs(dx) < 45 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
    suppressClick.current = true;
    clearTimeout(clickTimer.current);
    clickTimer.current = setTimeout(() => { suppressClick.current = false; }, 500);
    action(dx < 0 ? 1 : -1);
  };
  const preventSwipeClick = (event: MouseEvent) => {
    if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false; }
  };
  const mouseDown = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || !event.isPrimary) return;
    mouseDrag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
  };
  const mouseMove = (event: PointerEvent<HTMLElement>) => {
    const start = mouseDrag.current;
    if (!start || start.id !== event.pointerId || !(event.buttons & 1)) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.dragging && Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      start.dragging = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };
  const mouseUp = (event: PointerEvent<HTMLElement>, action: (offset: number) => void) => {
    const start = mouseDrag.current;
    if (!start || start.id !== event.pointerId) return;
    mouseDrag.current = null;
    if (!start.dragging) return;
    suppressClick.current = true;
    clearTimeout(clickTimer.current);
    clickTimer.current = setTimeout(() => { suppressClick.current = false; }, 500);
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.2) action(dx < 0 ? 1 : -1);
  };
  return <>
    {renderTrigger ? renderTrigger(setIndex) : carousel ? <div ref={gallery} className="image-gallery image-gallery--carousel" onPointerDown={mouseDown} onPointerMove={mouseMove} onPointerUp={(event) => mouseUp(event, moveSlide)} onPointerCancel={() => { mouseDrag.current = null; }} onDragStart={(event) => event.preventDefault()} onTouchStart={startSwipe} onTouchEnd={(event) => endSwipe(event, moveSlide)} onTouchCancel={() => { touch.current = null; }} onClickCapture={preventSwipeClick}>
      {slides}
      {switching && (failedSlide === requestedSlide
        ? <span className="image-gallery__feedback gallery-image__error" role="status">Не удалось загрузить изображение</span>
        : <span className="image-gallery__feedback gallery-image__loading" role="status" aria-label="Загрузка изображения" />)}
      <span className="image-gallery__count" aria-live="polite">{visibleSlide + 1} / {images.length}</span>
      <button type="button" className="image-gallery__zone image-gallery__zone--previous" aria-label="Предыдущее фото" onClick={() => moveSlide(-1)}><span className="image-gallery__arrow" aria-hidden="true">‹</span></button>
      <button type="button" className="image-gallery__zone image-gallery__zone--next" aria-label="Следующее фото" onClick={() => moveSlide(1)}><span className="image-gallery__arrow" aria-hidden="true">›</span></button>
    </div> : <div ref={gallery} className={`image-gallery image-gallery--${images.length}${landscapeGrid ? " image-gallery--landscape" : ""}`}
      style={single ? { "--gallery-ratio": ratio } as CSSProperties : stackedColumn ? {
        "--gallery-secondary-column": `max(1px, calc((100% - ${stackedColumn.inset}px) * ${stackedColumn.share}))`,
      } as CSSProperties : undefined}>
      {slides}
    </div>}
    {index !== null && <dialog ref={dialog} {...backdrop} className={`image-viewer${showArrows ? "" : " image-viewer--idle"}`} aria-label="Просмотр изображения" onCancel={event => { event.preventDefault(); closeViewer(); }} onPointerMove={(event) => showTemporarily(event.pointerType === "touch")} onKeyDown={(event) => {
      showTemporarily(false);
      if (images.length < 2 || (fullSize && event.target === imageScroll.current)) return;
      if (event.key === "ArrowLeft") { event.preventDefault(); move(-1); }
      if (event.key === "ArrowRight") { event.preventDefault(); move(1); }
    }}>
      <div className="image-viewer__header">
        <span>{index + 1} / {images.length}</span>
        <button className="btn btn-ghost image-viewer__fit" type="button" aria-pressed={fullSize} onClick={() => setFullSize((value) => !value)}>
          {fullSize ? "Вместить" : "Исходный размер"}
        </button>
        <span className="aero-window-controls">
          <button className="aero-window-control aero-window-close" type="button" aria-label="Закрыть просмотр" title="Закрыть" onClick={closeViewer}>
            <i className="aero-control-close" aria-hidden="true" />
          </button>
        </span>
      </div>
      <div className={`image-viewer__content${fullSize ? " image-viewer__content--full" : ""}`} onPointerDown={!fullSize && images.length > 1 ? mouseDown : undefined} onPointerMove={!fullSize && images.length > 1 ? mouseMove : undefined} onPointerUp={!fullSize && images.length > 1 ? (event) => mouseUp(event, move) : undefined} onPointerCancel={() => { mouseDrag.current = null; }} onDragStart={(event) => event.preventDefault()} onTouchStart={(event) => { showTemporarily(true); if (!fullSize) startSwipe(event); }} onTouchEnd={(event) => { showTemporarily(true); if (!fullSize && images.length > 1) endSwipe(event, move); }} onTouchCancel={() => { touch.current = null; }} onClickCapture={preventSwipeClick}>
        <div className="image-viewer__scroll" ref={imageScroll} tabIndex={fullSize ? 0 : undefined} aria-label={fullSize ? "Прокрутка изображения" : undefined}>
          <AssetImage src={images[index]} alt={`${alt}, ${index + 1} из ${images.length}`} draggable={false} />
        </div>
        {images.length > 1 && <><button type="button" className="image-viewer__zone image-viewer__zone--previous" aria-label="Предыдущее изображение" onClick={() => move(-1)}><span className="image-viewer__arrow" aria-hidden="true">‹</span></button><button type="button" className="image-viewer__zone image-viewer__zone--next" aria-label="Следующее изображение" onClick={() => move(1)}><span className="image-viewer__arrow" aria-hidden="true">›</span></button></>}
      </div>
    </dialog>}
  </>;
}
