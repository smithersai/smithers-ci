import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import test from "node:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import { deployment } from "./alchemy.run.ts"

const config = (env) => Effect.runSync(deployment.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))))

test("the Bazel site serves the packaged assets with installation-specific host and worker names", () => {
  const base = config({})
  assert.equal(base.name, "bazel-site")
  assert.equal(base.domain, undefined)
  assert.equal(base.workersDev, true)
  assert.equal(base.assets.directory, "site")
  assert.ok(existsSync(new URL("./" + base.assets.directory + "/index.html", import.meta.url)))
  assert.equal(base.observability.enabled, true)
  assert.equal(base.compatibility.date, "2026-11-01")
  const configured = config({ BAZEL_SITE_WORKER_NAME: "docs-preview", BAZEL_SITE_DOMAIN: "preview.example.com" })
  assert.equal(configured.name, "docs-preview")
  assert.equal(configured.domain, "preview.example.com")
})
