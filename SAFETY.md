# Execution boundary review

The inventory locks complete modules, including adjacent code that could introduce a new sink. Review changes before replacing a digest. [FV] covers the named model only, [FUZZ] generated cases, [TEST] regression coverage and [ARG] manual assumptions.

Replay hashes files in a stable checkout. The component checks assume no concurrent replacement. Store roots require private directories. The replay engine simulates targets and does not record syscalls. Kernel observation belongs to the external runner. Treat trace paths, environment and argv as sensitive and keep raw traces out of public reports. No in-process redactor can protect credentials already passed to a child. Workflow findings cover recognized YAML forms and secret names only.

| Module | SHA-256 | Evidence and review obligation |
| --- | --- | --- |
| `src/audit/AuditEngine.ts` | 3d808d05b5d7e0823aec7ad9170186322f0a7d19c19cfcd68817ad8e199cfdba | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/audit/ExampleAudit.ts` | 632dd1eabe923f607d41ab06cad9ca6ba80a7ba69392b3a73b16633f769cf169 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/audit/LighthouseHtml.ts` | f31cb901c1b110169f90b29c17e1ea8647711b3bcef0454330c8b7b9a7c4c320 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/auth/OneTimeToken.ts` | 988b5b58a31eed886bc240f6a9c353b87e544b53d240f45e3528d3c0a473e56b | [TEST] OneTimeToken.test.ts checks token consumption |
| `src/ci/ReplayEngine.ts` | b9a24fd46338f7c495fd527973e7e7b2f41024c32ca284c54aac2dc5eef289cf | [FUZZ] verify/fuzz.ts checks poisoned hits and linked ancestors. Only the text report changed. It identifies simulation and counts actual comparisons. |
| `src/ci/WorkflowInventory.ts` | 06e09f414ac0782ab9cbe73a64a0e785cd3974d219139bd25f240f5c0bac696b | [TEST] WorkflowInventory.test.ts flags privileged PR jobs |
| `src/cli/CheckoutIdentity.ts` | 55ccbabeaa069349998aeb89fdb42c402b38c9f1c9dad0c4e0c7e56081f668b4 | [TEST] audit-cli.test.ts checks provenance. Restrict VCS arguments and strip remote credentials |
| `src/cli/main.ts` | f65e1cc0f3a38e44586d6a0b6b6ff06c4800e63f2683cebc75d65cf885214298 | [TEST] audit-cli.test.ts checks ambient secret exclusion from reports. consumer-project.test.ts checks that help exits before commands run. e2e-replay.test.ts verifies the simulation label and comparison count on a cold cache. |
| `src/factory/Audience.ts` | 9f14035ce95a7cdaf3bc1d7459ffb06e81739f4216d3f08b6ec71a6f41bf20c3 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/factory/FactoryState.ts` | 7d47364049626f134924e1c1cd6e2815600d49d1b2b3a085df3744c0a47cc378 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/history/MythicalHistory.ts` | ac454ac48e485f67db839a8e656fbf41323fb42c129b2a772e6a6979874a2ff9 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/index.ts` | ffdd550718d2d90b03582df6a1936ee8302536561ee572a6040fd2fb64b07881 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/init/InitEngine.ts` | 39ec0049645ccf1c41810d6a1d5aa923e6afcfb6c1b9b9310cc4c7c4a59e7ea0 | [ARG] Review exported data for secret and trust provenance before serialization. The completion message calls for real runs to verify parity. |
| `src/init/Templates.ts` | 0559b6e42821167bf78870e2ddef6fe8c639384e2c18d3a580e2eaea7e19f80f | [ARG] Review exported data for secret and trust provenance before serialization. The generated verification workflow separates simulation from baseline and candidate runs. |
| `src/mcp/McpServer.ts` | a6f9b32a818e36bc4070d2ef717200f058f9fdce7a327e1ae621e22273bb239a | [TEST] McpServer.test.ts covers tool authorization. RepoTree.test.ts checks prefix filtering before the result limit, with no changes to traversal exclusions. |
| `src/store/ObjectStore.ts` | 71ab6bc5603dcdbd2eac7fbfe5b43fee14215d6d04ab0f4a05da1820476b6fa1 | [TEST] ObjectStore.test.ts checks shared writes and digest validation |
| `src/trust/ExecutionTrust.ts` | 9943f65a77c93b34b278c00dabf8d2ed8d5f5dd2ff7727de4967d3d3502b0d18 | [FV] Policy.lean checks write eligibility after claim verification |
| `src/trust/TrustReceipt.ts` | 42db92ca391f11abf52977769b3a62eeffb7207a90b65a1658b4acd09dac4a16 | [ARG] Bind receipts to the verified checkout before accepting gates |
| `src/wiki/WikiEngine.ts` | 9f6f33f30b143d8c1d657333fe1a013951f450501ef26aa36673896b77ed6400 | [ARG] Review exported data for secret and trust provenance before serialization |
| `worker/FactoryHubDO.ts` | 0c5c082d80aef8297a9da127b20c0e6ddf4c238454dd887bef2ddc6476dcd842 | [ARG] Validate request authorization before durable state changes |
| `worker/index.ts` | 2f8d8862a84a91342188e50304d2d1cbe44f6158a191cb1363b11e24da864f72 | [ARG] Validate request authorization before durable state changes |
| `bin/smithers-ci.mjs` | 7a4e3d2fd021d92e1c131b661dc0337c8f3fa6d60c028d7b9e557e364d714c12 | [ARG] Delegate argv to CLI without adding credentials |
| `scripts/check-package.mjs` | c30992dbd70010aada44c3343e3762497856af98b0455869c03997cb09555a5c | [ARG] Run child package commands only in isolated temporary consumers |
| `scripts/generate-snapshot.ts` | 9477ab595b037dd944b21fba2d0d0c0c0b51b2d3f426f69aa68470abe16c5d62 | [TEST] generate-snapshot.test.ts checks public snapshot provenance |
| `scripts/mark-bin-executable.mjs` | 4ee722617947d1ac267196b24b7dee5e4a4de62e13b1219dc4f9464702b733bb | [ARG] Restrict generated writes to build outputs |
| `app/src/App.tsx` | 1310861cc6cf3635739b764d6de4db50f22405347fce6478260cfe61fc2c396d | [ARG] Render snapshot data and submit only a repository name to the same-origin waitlist. Require a matching receipt before showing confirmation. |
| `app/src/components/FactoryBoardView.tsx` | c2878dfa3e253af32b8f679023e7f1c40da7bbaa656afc5bcc52d495ce247a8f | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/HomeView.tsx` | 7e37ca90e5557069a1a050bbeb9f157cee65a414861dad2ac14d2ec1e95be72a | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/LighthouseAuditView.tsx` | 13855f4de312caf925ce22b56cd2ab34eb4b1a47c85c20c6a0da6e7a2c0dfce4 | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/LighthouseGauge.tsx` | b2003b766c9653c3f8fa645ca22b6fb9909e3a44a130a5a4e2c65068bf2835fb | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/McpAuthConsole.tsx` | ec436202b2d0ad1f2759f1a9b5a1d7d3aa2dd8f965414201f5ec0e6bb021bd0e | [ARG] Keep bearer material out of snapshots and shared UI state |
| `app/src/components/MythicalHistoryView.tsx` | 7edda374bc053ae4fe118f401f880f1d334dbc555bd25808f62aa7dcf53f6ba1 | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/ReplayShowcaseCard.tsx` | 6bd6131d7a0439a350e4a8721c64e6cc2a90f67f944686cb76c13114101e58a7 | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/WikiDiagram.tsx` | ea7f93f4a246b01e77cb4c3709b346244d356581d26215fb681330c16828d6ef | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/WikiView.tsx` | 1f59cef278e2f2e94a5bd6f0589450240dda230fe7225c987f2408eee581529e | [ARG] Render public snapshot data without granting execution authority |
| `app/src/data/FactorySnapshot.ts` | d5fd0c4dc4d692ba6a9418552d1c19b26b781be62a4b56fe5fa8a1843f2d33a4 | [ARG] Render public snapshot data without granting execution authority |
| `app/src/main.tsx` | 4a681ce9bc5026034bbed79d383504cc388a63dae16174b1f75adb6065d0c9b8 | [TEST] audit-cli.test.ts checks ambient secret exclusion from reports |
| `.github/workflows/ci.yml` | 3dcf4949e0653bec2006bfd8b96b80a7e77297a6d1df6dcc622a39c569e20e03 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/fuzz.yml` | 569ad5e0647cdb165e030d84f800eef08035d47bcc0a0d3e77e33b6e5e730293 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/smithers-mirror-release.yml` | e32683f1f6ae361cf684878404c5c73eb14b8d0881331163330fcf2f1d2bcaeb | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/untrusted-pr-check.yml` | 93faddf30ce60d3dfb3400ba4822a2f8ef88594a2a645ba0d069a37a9bb432e5 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/uphill.yml` | f7a739f700fc5334f22bdbff3906f3cc86e462ee61e73de975e2bde3e72a1542 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/verify.yml` | 70e0502be2a80eea4a382a18b7a16018820d95bc6f4ea325fe5705c309a013e2 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.smithers/FACTORY.ts` | 25f350113b16e8bc595ce27167e1c8d48276132598a3f1bd52647c70aef0c542 | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/WORKSPACE.ts` | e97c34084e6fe612ca23c239d0e591e00e9cfaef45b2a4e3c3b34b3cf59bf341 | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/flows/audit/flow.ts` | 3d687360bf1435d6bad2d748dfd8682133f6b9db801306787532907fe4098cc5 | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/flows/ci/flow.ts` | 9db39af355804d7badd3d994c622d481a731be5e459eead8d98577346f1af398 | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/flows/docs-publish/flow.ts` | 95379fd974e5702f580c39a157757f058bd6bfa696d01c00f31cce2052cf64b4 | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/flows/mythical-history/flow.ts` | 5ac4a024523e35cec364caec42f16d975ced58caf579743a250ea778e23188d3 | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/flows/release/flow.ts` | 31620102bac02f944f668896448704bb0b9d45013948056e9acadf1bbe772cb9 | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/flows/wiki/flow.ts` | a9ea5b1d611d4186518a02c119ccc30cfdeaf56153eb503b5eb758884272179c | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/workflows/gardening.ts` | 1b2bd94ee88197d2c16db8747057bd60fc23b2a5a2042d9eb8ab9a4819a2acc4 | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
| `.smithers/workflows/security-audit.ts` | edff0b26e23832cd106edfdb4e84d784e0fb166c6b25652b957571cc93a01ada | [ARG] Keep recorder and publication capabilities restricted to trusted runs |
