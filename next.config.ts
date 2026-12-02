import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // impers loads libcurl-impersonate through the koffi FFI bindings, so both
  // packages (and their native binaries) must stay outside the server bundle.
  serverExternalPackages: ["impers", "koffi"],
};

export default nextConfig;
