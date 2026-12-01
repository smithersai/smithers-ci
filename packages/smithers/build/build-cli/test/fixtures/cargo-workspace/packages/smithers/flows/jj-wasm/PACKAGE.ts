/** The jj-wasm formatter declaration exercised by the Cargo planning fixture. */
import { Smithers } from "@smthrs/targets"

const nativeSources = Smithers.Filegroup({
  cwd: "packages/smithers/flows/jj-wasm",
  srcs: [Smithers.glob("src/**/*.rs"), Smithers.file("//Cargo.toml"), Smithers.file("//Cargo.lock")]
})

const sources = [
  Smithers.glob("//packages/smithers/flows/jj-wasm/**/*.rs"),
  Smithers.file("//Cargo.toml"),
  Smithers.file("//Cargo.lock"),
  Smithers.file("//rust-toolchain.toml")
]

const cargoFmt = Smithers.Cargo.Fmt({
  workspace: true,
  data: [...sources, nativeSources],
  changes: ["//packages/smithers/flows/jj-wasm/**/*.rs"]
})

export const Package = Smithers.Package({ targets: { nativeSources, cargoFmt } })
