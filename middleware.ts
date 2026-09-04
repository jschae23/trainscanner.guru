import { NextRequest, NextResponse } from "next/server";

const BUILD_VERSION = "1.1.2.1";

export function middleware(request: NextRequest) {
  const cookie = request.cookies.get("buildId")?.value;

  if (cookie !== BUILD_VERSION) {
    const response = NextResponse.next();
    response.cookies.set("buildId", BUILD_VERSION, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
    });
    return response;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:ico|png|svg|jpg|jpeg|webp|avif)$).*)"],
};
