import { createBuildProfile } from "./build-profile.mjs";
export const runtimeProfile = createBuildProfile(process.env.PI_BENCH_ARM, process.env.PI_TELEMETRY_ARCHIVE_DIR, process.env.PI_BENCH_ISOLATION);
