import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import {
  SHELL_PATH,
  SIGNED_OUT_SHELL_PATH,
} from "~/components/workspace/routes";

export default clerkMiddleware(async (auth, request) => {
  const path = request.nextUrl.pathname;
  // This one document is always safe to cache for offline use.
  if (path === SIGNED_OUT_SHELL_PATH) return NextResponse.next();
  if (path === SHELL_PATH || path.startsWith(`${SHELL_PATH}/`)) {
    // Choose the static document here so the browser gets the right first
    // frame without another navigation or a budget query.
    const response = (await auth()).userId
      ? NextResponse.next()
      : NextResponse.rewrite(new URL(SIGNED_OUT_SHELL_PATH, request.url));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  // Home screen launches start at /. Redirect a signed-in member before
  // Next starts the welcome page, preserving the entire query string.
  if (path === "/" && (await auth()).userId) {
    const plan = request.nextUrl.clone();
    plan.pathname = SHELL_PATH;
    return NextResponse.redirect(plan);
  }
});

export const config = {
  matcher: [
    "/app/:path*",
    "/((?!_next|app(?:/|$)|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|mp4)).*)",
    "/(api|trpc)(.*)",
    "/__clerk/:path*",
  ],
};
