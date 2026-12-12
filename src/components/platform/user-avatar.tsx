"use client";

import { useState } from "react";
import Image from "next/image";
import { cn } from "@/lib/utils";

/** `default` is for the account page, `sm` for the sidebar (its fallback stands out on the sidebar's own background). */
const SIZES = {
  default: { pixels: 52, box: "size-13", fallback: "bg-secondary text-xl font-medium" },
  sm: { pixels: 36, box: "size-9", fallback: "bg-secondary-hover text-sm font-semibold" },
} as const;

type UserAvatarProps = {
  name: string;
  email: string;
  image?: string | null;
  size?: keyof typeof SIZES;
  /** Pass "" where the photo only repeats the name beside it. */
  alt?: string;
};

/** The user's Google photo, or the first letter of their name when there is no photo or it cannot load. */
export function UserAvatar({ name, email, image, size = "default", alt = "Your Google profile" }: UserAvatarProps) {
  // Remembers which photo failed, so a new photo address is tried again.
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const { pixels, box, fallback } = SIZES[size];

  if (image && image !== failedImage) {
    return (
      <Image
        unoptimized
        src={image}
        alt={alt}
        width={pixels}
        height={pixels}
        // Google often refuses (429) photo requests that say which site they come from.
        referrerPolicy="no-referrer"
        onError={() => setFailedImage(image)}
        className={cn("shrink-0 rounded-full", box)}
      />
    );
  }

  // Array.from keeps letters made of several code units whole.
  const initial = Array.from(name.trim() || email)[0]?.toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={cn("flex shrink-0 items-center justify-center rounded-full text-foreground", box, fallback)}
    >
      {initial}
    </span>
  );
}
