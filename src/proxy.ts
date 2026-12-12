import { NextResponse, type NextRequest } from "next/server";

/** Reads a URL from the environment and keeps only its origin, the form a Content-Security-Policy expects. */
function requiredOrigin(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is required`);
  return new URL(value).origin;
}

/** The only places a page may load things from or send data to. Anything else is blocked by the browser. */
function contentSecurityPolicy(nonce: string): string {
  const api = requiredOrigin("NEXT_PUBLIC_AUTH_URL", process.env.NEXT_PUBLIC_AUTH_URL);
  const storage = requiredOrigin("STORAGE_ORIGIN", process.env.STORAGE_ORIGIN);
  // React uses eval in development only, for readable error stacks.
  const devScripts = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";

  return [
    "default-src 'self'",
    // Only scripts carrying this request's nonce run, plus the scripts those load themselves.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${devScripts}`,
    // Dialogs and menus (Radix) add inline styles while they are open. Inline styles cannot run code.
    "style-src 'self' 'unsafe-inline'",
    // Google profile pictures on the account page.
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "font-src 'self'",
    // The API, and object storage, which receives uploads straight from the browser.
    `connect-src 'self' ${api} ${storage}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Gives every page a Content-Security-Policy with a fresh nonce. The other headers are in next.config.ts. */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = contentSecurityPolicy(nonce);

  // Next.js reads the nonce from the request header and puts it on its own script tags.
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: [
    {
      // Static files and link prefetches are not pages, so they need no policy.
      source: "/((?!_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
