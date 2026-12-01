// Both static-site stacks use the workspace's installed, patched Alchemy CLI and provider.
import { providers, state, Worker } from "@alchemy.run/cloudflare"
export { Stack } from "alchemy/Stack"
export const Cloudflare = { providers, state, Worker } as const
