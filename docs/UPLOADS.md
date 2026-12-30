# Images and media delivery

Images are prepared in the browser, uploaded through `POST /api/uploads`, and stored in S3 under random keys. The database keeps `/uploads/<random>.<ext>` references. The legacy direct-upload ticket code is disabled; Cloudinary is not used by this path.

API проверяет сигнатуру файла и принимает изображение до 10 МиБ. В репозиторных конфигурациях Nginx лимит 11 МиБ оставляет запас для multipart. Внешний прокси имеет собственную конфигурацию.

## Preparing new images (#44)

`apps/web/src/lib/images.ts` limits posts to 1600 px, avatars to a centred 512 px square, and wallpapers to 2560 px. Preferred transfer budgets are 450 KiB, 96 KiB and 700 KiB respectively. The encoder first tries WebP at quality .82, then .72 at the same resolution before reducing dimensions. The preferred budget is not a hard rejection limit; the final attempt can use the existing 2.5 MiB ceiling. Browsers without a WebP encoder use JPEG on white. WebP preserves transparent pixels. GIF and animated WebP files bypass canvas so that the browser does not flatten them into one frame.

GIF and animated WebP files within the 10 MiB limit keep their original bytes unless the owner explicitly crops them. The crop becomes the stored original and applies to all frames. For other formats, the original can skip encoding if it needs no resizing or square crop and fits both the 96 KiB cap and its target budget. Existing stored files are not recompressed or migrated.

## Responsive previews for new uploads (#234)

The public upload endpoint accepts `?preview=post` or `?preview=avatar`. It keeps the uploaded original bytes and uses Sharp in the existing API to write smaller WebP objects into the same S3 bucket. Post variants are 640 and 1280 pixels wide. Avatar variants are 96 and 192 pixels wide. The synchronous encoder skips animation, upscaling, and previews larger than the uploaded original. It prepares up to two uploads concurrently and falls back to an original-only upload when capacity is unavailable or preview generation fails. The returned canonical path advertises the prepared variants and the original width. No database migration is required.

The gallery and avatar select resources with `srcset` and `sizes`. The full-screen viewer uses the preserved original. A legacy path works as before. The preview URL adds `?w=<width>` to the canonical path. The API checks moderation using the canonical path before reading the variant. Preview responses use the proxy and its ETag policy. A missing preview falls back to the original. Normal deletion of an unreferenced upload deletes its previews.

New post uploads with valid geometry include the oriented width and height in the canonical filename, using `-p<mask>-<width>-<height>`. Mask zero carries dimensions for an original with no variants, including GIF originals. A gallery reserves its space before requesting bytes. A single photo or carousel without known dimensions uses a 2:1 frame with the full image fitted inside. A carousel keeps the first photo's aspect ratio when changing slides. The full-screen viewer still opens the original. [Feed return verification](performance/FEED-RETURN.md)

<a id="animated-gif-previews-302"></a>

## GIF and animated WebP previews (#302)

The browser and API share [the WebP header check](../packages/shared/src/index.ts). The animation bit in the VP8X chunk distinguishes animated WebP from still images using just 21 bytes. New animated WebP filenames end in `-anim.webp`, optionally preceded by post geometry such as `-p0-400-240`. The marker lets the browser opt into animated previews without probing every still WebP. Existing WebP URLs remain unchanged. The API must recognise the new suffix before clients start uploading these files.

The existing multipart field `gifCrop` carries a crop for either animation format. [The cropper](../apps/api/src/services/imagePreviews.ts) keeps the source format and applies the same rectangle to every frame. WebP stores delays in milliseconds. The encoder preserves those timings during cropping and applies GIF-specific short-delay correction only to GIF previews.

Profiles and communities share avatar sizes of 96, 192 and 320 px. Banners, gallery images and wallpaper tiles use 640 and 1280 px. The browser requests one size via `?w=` according to the displayed size and pixel density. The original animation remains the source for full-screen viewing. The existing private message route is separate.

[The queue](../apps/api/src/services/animatedPreviewQueue.ts) starts after the original is stored. New uploads with a preview role schedule that role's sizes. On a missing size, including a legacy GIF URL without a manifest, the API serves the original immediately and uses the same response stream to prepare just the requested size. No separate migration, second download or change to the stored URL is needed. A queue is local to one API process. Interrupted jobs can be retried on a subsequent cache miss. The canonical moderation check and ETag handling cover preview reads too. Deletion covers all sizes and the encoder checks for deletion during processing.

[The encoder](../apps/api/src/services/animatedPreview.ts) crops avatars to the centre square, retains the aspect ratio of other images and never enlarges them. It keeps transparency, loop count and cycle length. Adjacent short frames can be combined to reduce frame rate toward 25 fps. A two-frame animation stays animated. Above 20 million resized pixels, the encoder skips raw frame sampling. It discards static results and files at least as large as the original.

Each process runs one active encode with at most four outstanding files and 20 MiB of input including partial captures. Originals smaller than 8 KiB, larger than 10 MiB, over 1000 frames or over 60 million decoded pixels bypass conversion. Encoding failures, overload and unsupported files leave the original available. A bounded cache remembers unsuccessful sizes for 15 minutes. Check the GIF and WebP cases in [uploads.test.ts](../apps/api/src/tests/uploads.test.ts) and `302 animated previews` in [candidate.spec.ts](../tools/site-checks/candidate.spec.ts).

## Заполнение размеров старых фото

Размеры старых фото хранятся отдельно, по неизменяемому каноническому URL. API добавляет их к доступным записям, репостам и комментариям одним запросом на каждую порцию DTO. S3 не участвует в выдаче ленты. Удаление последней ссылки на файл также удаляет запись размеров. Исходники и превью продолжают обслуживаться по прежним URL.

Запускай из корня репозитория после проверки целевой БД и бакета. По умолчанию команда только читает и печатает итоговый JSON. Для записи нужна явная опция `--apply`. Обрабатывай записи и комментарии отдельными проходами.

```powershell
npm run backfill:image-dimensions -w @commune/api -- --dry-run --collection posts --limit 50 --delay-ms 500
npm run backfill:image-dimensions -w @commune/api -- --apply --collection posts --limit 50 --delay-ms 500
npm run backfill:image-dimensions -w @commune/api -- --apply --collection posts --after <resumeAfter> --limit 50 --delay-ms 500
```

Для следующей партии используй `resumeAfter` из предыдущего запуска в режиме `--apply`. `--limit` ограничивает число прочитанных документов, включая записи без вложений, в диапазоне от 1 до 500. `--delay-ms` задаёт задержку между объектами от 250 до 60 000 мс. Команда обрабатывает один объект одновременно, запрашивает первые 256 КиБ и при необходимости читает до 10 МиБ. Повторный запуск пропускает уже записанные размеры.

Ctrl+C или SIGTERM завершает текущий запрос и печатает курсор последнего полностью завершённого документа. При внезапной остановке запусти ту же партию с последнего сохранённого курсора. Сетевые и конфигурационные ошибки прерывают партию. Отсутствующие или неподдерживаемые изображения отмечаются как `unavailable` и продолжают использовать резервный кадр. Если объект восстановлен, повтори нужную партию со старым курсором.

The API and the shared schema must support the new path before the frontend requests variants. A rollback to an API version that predates the new path format would reject paths already produced by the new version. To pause new variants, stop requesting or generating them while retaining the new path reader and validator.

## Reusing existing downloads (#58)

`GET /uploads/:file` checks moderation before serving or validating an image. Proxy responses use `private, no-cache` and the S3 ETag. A browser can retain bytes but must revalidate them before reuse. `If-None-Match` goes to S3. An unchanged object can return 304, and a provider that rejects the conditional request with 400 gets retried without it. Blocked images and missing objects return 404. Consult the [access boundaries](../BUBBLE_CONTEXT.md#изображения-и-прочие-файлы) when changing this route.

## Optional direct image delivery

Direct image delivery is **off by default**. To prepare a controlled environment:

1. Set `S3_PUBLIC_ENDPOINT` to the S3-compatible endpoint reachable from browsers, with TLS and the same bucket/region/credentials as the internal endpoint. Do not point it at an internal Docker hostname. This endpoint also signs the existing audio and private-message downloads.
2. Check image/audio downloads from the target networks, including Russia without VPN. Check S3 audio range requests and the existing cross-origin font configuration if applicable. A fast result from a developer machine does not establish regional reachability.
3. Set `S3_DIRECT_IMAGES=true` in that environment. Deployment and configuration changes are separate owner actions.

The shared avatar and gallery image component requests `/uploads/<file>?direct=1`. After moderation checks, the API redirects to a signed S3 GET URL valid for 60 seconds with `Cache-Control: no-store` on both the redirect and storage response. No public bucket or new permanent URL is required. A previously issued URL can remain usable for up to 60 seconds after moderation. If signing fails the API streams the image itself. If the browser cannot load the direct image, it retries the plain `/uploads/<file>` proxy URL once. This fallback handles loading errors; it cannot guarantee a short wait for every network timeout.

With direct delivery disabled or no public endpoint configured, the same request uses the normal proxy. Fonts, wallpaper CSS backgrounds, and other image consumers outside the avatar/gallery component continue using the proxy. Images in private messages retain their separate authenticated signing route and 120-second lifetime. Music playback/download already uses signed S3 URLs for 600 seconds; this change does not introduce an audio proxy or transcode music.

Real storage delivery, regional access and production throughput remain unverified locally. No production configuration was changed.
