import { Smithers as S } from "@smthrs/targets"

// Smithers Cloud workspace declaration for smithersai/smithers-ci.
// Uses the shared Smithers Cloud object store (https://build.smithers.sh)
// with split read/write credentials so untrusted community runs get instant
// warm cache reads while write privileges stay restricted to controlled
// sandboxes and maintainers.
export const CloudWorkspace = {
  name: "smithersai-smithers-ci",
  repository: "smithersai/smithers-ci",
  cache: {
    directory: ".smithers/cache",
    hostDirectories: ["node_modules", ".smithers/object-store"],
    remote: {
      endpoint: "https://build.smithers.sh",
      readSecret: "SMITHERS_CACHE_READ_TOKEN",
      writeSecret: "SMITHERS_CACHE_WRITE_TOKEN"
    }
  },
  artifacts: {
    internalEndpoint: "http://artifacts.smithers.internal",
    publicApi: "https://smithers.sh/api/repos/smithersai/smithers-ci/artifacts",
    trustedPrefix: "trusted/",
    untrustedPrefix: "untrusted/"
  },
  host: {
    bins: ["node", "bun", "pnpm", "npm", "bunx", "jj", "git", "bwrap", "strace", "zig"]
  },
  discovery: {
    prune: [
      "node_modules",
      "dist",
      ".flows",
      ".smithers/cache",
      ".smithers/object-store",
      ".smithers/reports",
      ".smithers/reports-untrusted",
      ".smithers/tokens",
      "packages/smithers/build/build-cli/test/fixtures/jj-wasm"
    ]
  }
} as const

const runtime = S.Runtime.Node({ version: ">=26.4.0", imports: ["vibelang/register"] })
const packageManager = S.PackageManager.Pnpm({ version: "11.25.0", runtime })

export const Workspace = S.Workspace(CloudWorkspace.name, {
  repository: "git+https://github.com/smithersai/smithers-ci.git",
  cache: S.Cache({
    directory: CloudWorkspace.cache.directory,
    hostDirectories: CloudWorkspace.cache.hostDirectories,
    remote: S.RemoteCache.make({
      endpoint: CloudWorkspace.cache.remote.endpoint,
      read: S.Secret(CloudWorkspace.cache.remote.readSecret),
      write: S.Secret(CloudWorkspace.cache.remote.writeSecret)
    })
  }),
  runtime,
  packageManager,
  nodeModules: S.Npm.NodeModules({ packageJson: S.file("//package.json"), workspaces: S.file("//pnpm-workspace.yaml") }),
  host: S.Host(CloudWorkspace.host),
  repos: {
    "fixture-chain-exec": S.LocalRepository("packages/smithers/build/build-cli/test/fixtures/chain-exec"),
    "fixture-force-spec": S.LocalRepository("packages/smithers/build/build-cli/test/fixtures/force-spec"),
    "fixture-multi-repo": S.LocalRepository("packages/smithers/build/build-cli/test/fixtures/multi-repo"),
    "fixture-multi-repo-credentials": S.LocalRepository(
      "packages/smithers/build/build-cli/test/fixtures/multi-repo-credentials"
    ),
    "fixture-steps-form": S.LocalRepository("packages/smithers/build/build-cli/test/fixtures/steps-form"),
    "fixture-target-body": S.LocalRepository("packages/smithers/build/build-cli/test/fixtures/target-body"),
    "fixture-viem-node-spec": S.LocalRepository("packages/smithers/build/build-cli/test/fixtures/viem-node-spec")
  },
  discovery: CloudWorkspace.discovery
})
