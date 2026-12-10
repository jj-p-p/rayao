// The security test runs under `node --test` and reads files with node:fs. The UI build has
// no @types/node (no extra dependency just for tests), so these modules are typed as `any`.
declare module "node:test";
declare module "node:assert/strict";
declare module "node:fs";
declare module "node:path";
