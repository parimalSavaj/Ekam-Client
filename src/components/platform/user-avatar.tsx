"use client";

import { useState } from "react";
import Image from "next/image";

type UserAvatarProps = { name: string; email: string; image?: string | null };

/** The user's Google photo, or the first letter of their name when there is no photo or it cannot load. */
export function UserAvatar({ name, email, image }: UserAvatarProps) {
  // Remembers which photo failed, so a new photo address is tried again.
  const [failedImage, setFailedImage] = useState<string | null>(null);

  if (image && image !== failedImage) {
    return (
      <Image
        unoptimized
        src={image}
        alt="Your Google profile"
        width={52}
        height={52}
        // Google often refuses (429) photo requests that say which site they come from.
        referrerPolicy="no-referrer"
        onError={() => setFailedImage(image)}
        className="size-13 shrink-0 rounded-full"
      />
    );
  }

  // Array.from keeps letters made of several code units whole.
  const initial = Array.from(name.trim() || email)[0]?.toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="flex size-13 shrink-0 items-center justify-center rounded-full bg-secondary text-xl font-medium text-foreground"
    >
      {initial}
    </span>
  );
}
