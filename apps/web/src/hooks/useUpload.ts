import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { BANNER_ASPECT, type ProfileCrop, type UploadResponse } from "@commune/shared";
import { isCentered, AVATAR_PHOTO, POST_PHOTO, WALLPAPER_PHOTO, prepareImage } from "../lib/images";
import { uploadImage } from "../lib/upload";

/**
 * Shrinks and uploads one image; resolves with its stored path ({ url }).
 * `progress` is 0 to 100 while a file is being sent, otherwise null.
 */
export function useUploadImage(kind: "post" | "avatar" | "banner" | "wallpaper" = "post", crop?: ProfileCrop) {
  const [progress, setProgress] = useState<number | null>(null);
  const mutation = useMutation<UploadResponse, Error, File>({
    mutationFn: async (file) => {
      setProgress(0);
      try {
        const options = {
          post: POST_PHOTO, wallpaper: WALLPAPER_PHOTO,
          avatar: { ...AVATAR_PHOTO, crop }, banner: { ...POST_PHOTO, crop, aspect: BANNER_ASPECT },
        };
        const ready = await prepareImage(file, options[kind]);
        const preview = kind === "wallpaper" ? undefined : kind === "banner" ? "post" : kind;
        // A static avatar or banner is already cropped into a new File. Only
        // animations keep the original File and require server-side cropping.
        const animationCrop = (kind === "avatar" || kind === "banner") && ready === file &&
          crop && !isCentered(crop) ? crop : undefined;
        return await uploadImage(ready, setProgress, preview, animationCrop);
      } finally {
        setProgress(null);
      }
    },
  });
  return { ...mutation, progress };
}
