import { clerkMiddleware } from "@clerk/nextjs/server";

export default clerkMiddleware();

export const config = {
  matcher: [
    // Everything but static files and the app shell. The shell's document
    // is static and learns who is signed in from Clerk in the browser; run
    // here, Clerk would send a returning visitor to its own server and back
    // to renew their session before the document could be served.
    "/((?!_next|app(?:/|$)|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|mp4)).*)",
    "/(api|trpc)(.*)",
    "/__clerk/:path*",
  ],
};
