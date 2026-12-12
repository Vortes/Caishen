import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { SHELL_PATH } from "~/components/workspace/routes";

export default clerkMiddleware(async (auth, request) => {
  // Home screen launches start at /. Redirect a signed-in member before
  // Next starts the welcome page, preserving the entire query string.
  if (request.nextUrl.pathname === "/" && (await auth()).userId) {
    const plan = request.nextUrl.clone();
    plan.pathname = SHELL_PATH;
    return NextResponse.redirect(plan);
  }
});

export const config = {
  matcher: [
    // The cached app document is public. The API verifies each request.
    "/((?!_next|app(?:/|$)|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|mp4)).*)",
    "/(api|trpc)(.*)",
    "/__clerk/:path*",
  ],
};
