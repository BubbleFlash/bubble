import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ALLOWED_MUSIC_TYPES, MAX_MUSIC_BYTES } from "@commune/shared";
import type { MusicUploadJob, MusicUploadResult, MusicUploadStage, MusicUploadTicket } from "@commune/shared";
import { api, ApiError } from "../lib/api";
import AeroDialogTitlebar from "./AeroDialogTitlebar";
import AeroProgress from "./AeroProgress";
import { useAuth } from "../store/auth";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import { refreshMusicLibraries } from "../hooks/useMusicUploads";
import { putSignedUpload } from "../lib/upload";

const MIME_BY_EXTENSION: Record<string, (typeof ALLOWED_MUSIC_TYPES)[number]> = {
  mp3: "audio/mpeg",
  flac: "audio/flac",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
};

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

const uploadStages: Record<MusicUploadStage, string> = {
  queued: "Ожидает обработки",
  downloading: "Получение исходного файла",
  inspecting: "Проверка исходного формата",
  converting: "Конвертация в MP3",
  validating: "Проверка готового MP3",
  saving: "Сохранение в библиотеку",
  retrying: "Не удалось обработать файл. Повторим автоматически, исходник сохранён.",
  delayed: "Обработка задерживается. Файл принят, повторная загрузка не нужна.",
  failed: "Не удалось подготовить MP3. Проверьте, что файл открывается, или выберите другую копию.",
};

const transferEnd = 30;
const accepted = 40;
// The overall bar represents milestones, with measured progress interpolated within a stage.
const processingProgress: Record<MusicUploadStage, readonly [start: number, end?: number]> = {
  queued: [accepted],
  downloading: [accepted],
  inspecting: [50],
  converting: [60, 75],
  validating: [75, 90],
  saving: [90],
  retrying: [accepted],
  delayed: [accepted],
  failed: [accepted],
};

function MusicProgress({ label, percent, stagePercent, failed }: {
  label: string;
  percent: number;
  stagePercent?: number;
  failed?: boolean;
}) {
  return <div className="music-page__progress">
    <div className="music-page__progress-caption">
      <span role="status" className={failed ? "aero-error" : undefined}>
        {label}{stagePercent !== undefined && ` — ${stagePercent}%`}
      </span>
      <strong aria-hidden="true">Всего {percent}%</strong>
    </div>
    <AeroProgress label="Общий прогресс загрузки" value={percent} />
  </div>;
}

export function MusicProcessingCard({ job, retry }: { job: MusicUploadJob; retry: (job: MusicUploadJob) => void }) {
  const seconds = job.processedSeconds;
  const message = job.stage === "retrying" && job.retryReason === "tools_unavailable"
    ? "Обработка аудио на сервере временно недоступна. Повторим автоматически, исходник сохранён."
    : uploadStages[job.stage];
  const [start, end = start] = processingProgress[job.stage];
  const percent = start + Math.floor((end - start) * (job.progressPercent ?? 0) / 100);
  return <article className="card music-page__track music-page__processing" aria-label={`${job.artist} — ${job.title}`}>
    <div>
      <strong>{job.artist} — {job.title}</strong>
      <MusicProgress label={message} percent={percent} stagePercent={job.progressPercent} failed={job.stage === "failed"} />
      {job.progressPercent === undefined && seconds !== undefined && <small className="muted">Обработано {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} аудио</small>}
    </div>
    {job.stage === "failed" && <button type="button" className="aero-button" onClick={() => retry(job)}>Повторить загрузку</button>}
  </article>;
}

export default function MusicUploadDialog({ retry, onClose, onUploaded }: {
  retry?: MusicUploadJob;
  onClose: () => void;
  onUploaded: () => void;
}) {
  const queryClient = useQueryClient();
  const { user, isCurrentAccount } = useAuth();
  const titleId = useId();
  const limitsId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState(retry?.title ?? "");
  const [artist, setArtist] = useState(retry?.artist ?? "");
  const [readingMetadata, setReadingMetadata] = useState(false);
  const fileSelection = useRef(0);
  const editedFields = useRef({ title: Boolean(retry), artist: Boolean(retry) });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [transfer, setTransfer] = useState<{ stage: "signing" | "uploading" | "confirming"; percent?: number }>();
  const uploadRequest = useRef<AbortController>();
  const sentFile = useRef<{ file: File; title: string; artist: string; userId: string; uploadId: string }>();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const dialog = dialogRef.current!;
    dialog.showModal();
    fileInputRef.current?.focus();
    return () => {
      mounted.current = false;
      dialog.close();
      uploadRequest.current?.abort();
      sentFile.current = undefined;
    };
  }, [user?.id]);

  const uploadMutation = useMutation({
    mutationFn: async ({
      selectedFile,
      trackTitle,
      trackArtist,
    }: {
      selectedFile: File;
      trackTitle: string;
      trackArtist: string;
    }) => {
      const extension = selectedFile.name.split(".").pop()?.toLowerCase();
      const mimeType = extension ? MIME_BY_EXTENSION[extension] : undefined;

      if (!mimeType || !ALLOWED_MUSIC_TYPES.includes(mimeType)) {
        throw new Error("Поддерживаются MP3, FLAC, WAV, M4A и OGG.");
      }

      if (selectedFile.size > MAX_MUSIC_BYTES) {
        throw new Error("Максимальный размер файла — 100 МБ.");
      }

      if (!user) throw new Error("Войдите, чтобы загрузить музыку.");
      const controller = new AbortController();
      uploadRequest.current = controller;
      try {
        let previous = sentFile.current;
        if (previous?.file !== selectedFile || previous.title !== trackTitle || previous.artist !== trackArtist || previous.userId !== user.id) {
          setTransfer({ stage: "signing" });
          const ticket = await api<MusicUploadTicket>("/music/uploads/sign", {
            method: "POST",
            body: {
              title: trackTitle,
              artist: trackArtist,
              mimeType,
              size: selectedFile.size,
            },
            signal: controller.signal,
          });
          setTransfer({ stage: "uploading" });
          await putSignedUpload(ticket.url, selectedFile, mimeType, percent => setTransfer({ stage: "uploading", percent }), controller.signal);
          previous = { file: selectedFile, title: trackTitle, artist: trackArtist, userId: user.id, uploadId: ticket.uploadId };
          sentFile.current = previous;
        }
        setTransfer({ stage: "confirming" });
        const result = await api<MusicUploadResult>("/music/uploads/complete", {
          method: "POST", body: { uploadId: previous.uploadId, background: true }, signal: controller.signal,
        });
        sentFile.current = undefined;
        return { result, job: { id: previous.uploadId, title: trackTitle, artist: trackArtist, stage: "queued" } as const, userId: user.id };
      } catch (error) {
        if (error instanceof ApiError && (error.status === 400 || error.status === 404)) sentFile.current = undefined;
        throw error;
      } finally {
        if (uploadRequest.current === controller) uploadRequest.current = undefined;
        setTransfer(undefined);
      }
    },
    onSuccess: async ({ result, job, userId }) => {
      if (!isCurrentAccount(userId)) return;
      const key = ["music-uploads", userId];
      await queryClient.cancelQueries({ queryKey: key });
      if (!isCurrentAccount(userId)) return;
      if ("processing" in result) {
        queryClient.setQueryData<MusicUploadJob[]>(key, jobs => [job, ...(jobs ?? []).filter(item => item.id !== job.id)]);
      } else void refreshMusicLibraries(queryClient);
      void queryClient.invalidateQueries({ queryKey: key });
      if (!mounted.current || !isCurrentAccount(userId)) return;
      dialogRef.current?.close();
      onUploaded();
    },
  });

  function selectFile(selectedFile: File | undefined) {
    sentFile.current = undefined;
    const selection = ++fileSelection.current;
    if (!selectedFile) {
      setFile(null);
      setReadingMetadata(false);
      return;
    }

    setFile(selectedFile);

    const name = selectedFile.name.replace(/\.[^.]+$/, "");
    const separator = name.indexOf("-");

    if (!editedFields.current.title) {
      setTitle((separator < 0 ? name : name.slice(separator + 1)).trim());
    }
    if (!editedFields.current.artist) {
      setArtist(separator < 0 ? "" : name.slice(0, separator).trim());
    }

    setReadingMetadata(true);
    void import("music-metadata")
      .then(({ parseBlob }) => parseBlob(selectedFile, { skipCovers: true }))
      .then(({ common }) => {
        if (!mounted.current || fileSelection.current !== selection) return;
        if (!editedFields.current.title && common.title?.trim()) setTitle(common.title.trim());
        if (!editedFields.current.artist && common.artist?.trim()) setArtist(common.artist.trim());
      })
      .catch(() => {
        // Missing or unreadable tags leave the filename-based values in place.
      })
      .finally(() => {
        if (mounted.current && fileSelection.current === selection) setReadingMetadata(false);
      });
  }

  function closeUploadDialog() {
    if (uploadMutation.isPending) return;
    dialogRef.current?.close();
    onClose();
  }
  const uploadBackdrop = useDialogBackdrop(closeUploadDialog);

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!file || !title.trim() || !artist.trim() || readingMetadata || uploadMutation.isPending) return;

    uploadMutation.mutate({
      selectedFile: file,
      trackTitle: title.trim(),
      trackArtist: artist.trim(),
    });
  }

  return (
    <dialog
      ref={dialogRef}
      {...uploadBackdrop}
      className="aero-dialog-frame"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        closeUploadDialog();
      }}
    >
      <AeroDialogTitlebar
        title="Загрузить музыку"
        titleId={titleId}
        closeLabel="Закрыть окно загрузки"
        closeDisabled={uploadMutation.isPending}
        onClose={closeUploadDialog}
      />

      <form className="music-page__upload-form aero-dialog-frame__body" onSubmit={upload}>
        <fieldset disabled={uploadMutation.isPending}>
          <label className="music-page__field">
            <span>Аудиофайл</span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.flac,.wav,.m4a,.ogg,audio/*"
              aria-describedby={limitsId}
              onChange={(event) => selectFile(event.target.files?.[0])}
            />
          </label>

          {file && (
            <p className="muted">
              {file.name} · {formatSize(file.size)}
            </p>
          )}

          <label className="music-page__field">
            <span>Название</span>
            <input
              className="aero-input"
              value={title}
              maxLength={200}
              onChange={(event) => {
                editedFields.current.title = true;
                setTitle(event.target.value);
              }}
            />
          </label>

          <label className="music-page__field">
            <span>Исполнитель</span>
            <input
              className="aero-input"
              value={artist}
              maxLength={200}
              onChange={(event) => {
                editedFields.current.artist = true;
                setArtist(event.target.value);
              }}
            />
          </label>
        </fieldset>

        <p className="muted" id={limitsId}>
          MP3, FLAC, WAV, M4A, OGG. Максимальный размер — 100 МБ.
        </p>

        {uploadMutation.isError && (
          <p className="aero-error" role="alert">
            {uploadMutation.error.message}
          </p>
        )}

        <div className="music-page__upload-actions">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!file || !title.trim() || !artist.trim() || readingMetadata || uploadMutation.isPending}
          >
            {uploadMutation.isPending ? "Загрузка..." : "Загрузить"}
          </button>
          <button
            type="button"
            className="aero-button"
            onClick={closeUploadDialog}
            disabled={uploadMutation.isPending}
          >
            Отмена
          </button>
        </div>
        {transfer?.stage === "signing" && <MusicProgress label="Подготовка загрузки…" percent={0} />}
        {transfer?.stage === "uploading" && (
          <MusicProgress label="Передача файла" percent={Math.floor((transfer.percent ?? 0) * transferEnd / 100)} stagePercent={transfer.percent} />
        )}
        {transfer?.stage === "confirming" && <MusicProgress label="Сервер проверяет приём файла…" percent={transferEnd} />}
        {!transfer && readingMetadata && <MusicProgress label="Чтение данных трека…" percent={0} />}
      </form>
    </dialog>
  );
}
