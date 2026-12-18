# Execution boundary review

The inventory locks complete modules, including adjacent code that could introduce a new sink. Review changes before replacing a digest. [FV] covers the named model only, [FUZZ] generated cases, [TEST] regression coverage and [ARG] manual assumptions.

Replay hashes files in a stable checkout. The component checks assume no concurrent replacement. Store roots require private directories. The replay engine simulates targets and does not record syscalls. Kernel observation belongs to the external runner. Treat trace paths, environment and argv as sensitive and keep raw traces out of public reports. No in-process redactor can protect credentials already passed to a child. Workflow findings cover recognized YAML forms and secret names only.

| Module | SHA-256 | Evidence and review obligation |
| --- | --- | --- |
| `src/audit/AuditEngine.ts` | 3d808d05b5d7e0823aec7ad9170186322f0a7d19c19cfcd68817ad8e199cfdba | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/audit/ExampleAudit.ts` | 632dd1eabe923f607d41ab06cad9ca6ba80a7ba69392b3a73b16633f769cf169 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/audit/LighthouseHtml.ts` | f31cb901c1b110169f90b29c17e1ea8647711b3bcef0454330c8b7b9a7c4c320 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/auth/OneTimeToken.ts` | 988b5b58a31eed886bc240f6a9c353b87e544b53d240f45e3528d3c0a473e56b | [TEST] OneTimeToken.test.ts checks token consumption |
| `src/ci/ReplayEngine.ts` | d989d46cabc27503ac45f2b6deae174307fce78c703fc6d853f173a8ce980419 | [FUZZ] verify/fuzz.ts checks poisoned hits and linked ancestors |
| `src/ci/WorkflowInventory.ts` | 06e09f414ac0782ab9cbe73a64a0e785cd3974d219139bd25f240f5c0bac696b | [TEST] WorkflowInventory.test.ts flags privileged PR jobs |
| `src/cli/CheckoutIdentity.ts` | 55ccbabeaa069349998aeb89fdb42c402b38c9f1c9dad0c4e0c7e56081f668b4 | [TEST] audit-cli.test.ts checks provenance. Restrict VCS arguments and strip remote credentials |
| `src/cli/main.ts` | e9de8e215424f57fd8424054de92e9df1675eb87fab400df730bfe9267afc1d8 | [TEST] audit-cli.test.ts checks ambient secret exclusion from reports |
| `src/factory/Audience.ts` | 9f14035ce95a7cdaf3bc1d7459ffb06e81739f4216d3f08b6ec71a6f41bf20c3 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/factory/FactoryState.ts` | 7d47364049626f134924e1c1cd6e2815600d49d1b2b3a085df3744c0a47cc378 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/history/MythicalHistory.ts` | ac454ac48e485f67db839a8e656fbf41323fb42c129b2a772e6a6979874a2ff9 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/index.ts` | ffdd550718d2d90b03582df6a1936ee8302536561ee572a6040fd2fb64b07881 | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/init/InitEngine.ts` | f036afcfb94be22d52696a252ef91f296dfa10264d9ddf9f7f089070f162eb8a | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/init/Templates.ts` | c41d102b1da8e98074b23bfefb46e53eb9b65e6e6332601673afe28697f92d0a | [ARG] Review exported data for secret and trust provenance before serialization |
| `src/mcp/McpServer.ts` | b570f06e4956e6f122995a043472ff20da482b4d6072086994dec6f15065d863 | [TEST] McpServer.test.ts covers tool authorization |
| `src/store/ObjectStore.ts` | 71ab6bc5603dcdbd2eac7fbfe5b43fee14215d6d04ab0f4a05da1820476b6fa1 | [TEST] ObjectStore.test.ts checks shared writes and digest validation |
| `src/trust/ExecutionTrust.ts` | 9943f65a77c93b34b278c00dabf8d2ed8d5f5dd2ff7727de4967d3d3502b0d18 | [FV] Policy.lean checks write eligibility after claim verification |
| `src/trust/TrustReceipt.ts` | 42db92ca391f11abf52977769b3a62eeffb7207a90b65a1658b4acd09dac4a16 | [ARG] Bind receipts to the verified checkout before accepting gates |
| `src/wiki/WikiEngine.ts` | 9f6f33f30b143d8c1d657333fe1a013951f450501ef26aa36673896b77ed6400 | [ARG] Review exported data for secret and trust provenance before serialization |
| `worker/FactoryHubDO.ts` | 315a189c270a33461afc9eaca0db2496bbb62d21becd9db69d1cdf806231009c | [ARG] Validate request authorization before durable state changes |
| `worker/index.ts` | 2f8d8862a84a91342188e50304d2d1cbe44f6158a191cb1363b11e24da864f72 | [ARG] Validate request authorization before durable state changes |
| `bin/smithers-ci.mjs` | 7a4e3d2fd021d92e1c131b661dc0337c8f3fa6d60c028d7b9e557e364d714c12 | [ARG] Delegate argv to CLI without adding credentials |
| `scripts/check-package.mjs` | ef85a0a277f7c6d852eef8d5d3aec08ab007ae7d12b4f9394b13ba548b88485b | [ARG] Run child package commands only in isolated temporary consumers |
| `scripts/generate-snapshot.ts` | e7cb1c547622894b3658a8b7906f207c676f4ad8a447815173884de10f6b8510 | [TEST] generate-snapshot.test.ts checks public snapshot provenance |
| `scripts/mark-bin-executable.mjs` | 4ee722617947d1ac267196b24b7dee5e4a4de62e13b1219dc4f9464702b733bb | [ARG] Restrict generated writes to build outputs |
| `app/src/App.tsx` | ed20fee57f3dd5ebb8b12bc38d2352af4f842112fcc3257ace9cbf0556186388 | [ARG] Render snapshot data and submit only a repository name to the same-origin waitlist. Require a matching receipt before showing confirmation. |
| `app/src/components/FactoryBoardView.tsx` | 83b98e7b28962736e377f5df1cca225c99845797b418f8c1c5c0d880fdcb912e | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/HomeView.tsx` | 0d498b481a0f9447621b69947689f93383d28f5696960ac75cf1f0899f5f71ed | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/LighthouseAuditView.tsx` | b94281548d517b0dd5a13689eb0b519870b208a421ce4c1541492d7b86606ca6 | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/LighthouseGauge.tsx` | b2003b766c9653c3f8fa645ca22b6fb9909e3a44a130a5a4e2c65068bf2835fb | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/McpAuthConsole.tsx` | beec298d70c79d1e8c2648c2c4230c2bba0b673903bef2d89300709e44b99a0f | [ARG] Keep bearer material out of snapshots and shared UI state |
| `app/src/components/MythicalHistoryView.tsx` | adc767b2f0387b165ed2a7b22c5c3a9e1e7d79f514dbfb6c6207a838d3d9fedc | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/ReplayShowcaseCard.tsx` | 6bd6131d7a0439a350e4a8721c64e6cc2a90f67f944686cb76c13114101e58a7 | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/WikiDiagram.tsx` | ea7f93f4a246b01e77cb4c3709b346244d356581d26215fb681330c16828d6ef | [ARG] Render public snapshot data without granting execution authority |
| `app/src/components/WikiView.tsx` | 1273287dc79e3a0657d2be156d9c330cbd250d8b061dd58242f2de355becb05e | [ARG] Render public snapshot data without granting execution authority |
| `app/src/data/FactorySnapshot.ts` | c614e12e50839d1953e0ba2b88b84ca24d11496bfc989179d4bf6b7887c11b14 | [ARG] Render public snapshot data without granting execution authority |
| `app/src/main.tsx` | 4a681ce9bc5026034bbed79d383504cc388a63dae16174b1f75adb6065d0c9b8 | [TEST] audit-cli.test.ts checks ambient secret exclusion from reports |
| `.github/workflows/ci.yml` | e1d2007d72bda248a569c7976b305fa2a1955b09a01493e83d123f3acc58e86a | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/fuzz.yml` | 5b8de6d24b4af19835f3b0727e52867c33d38553d240ddb8480f060404799652 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/smithers-mirror-release.yml` | 23d3aaf2c858092a6f4e1b58c596f439134e40d1f19418f8a5690be1eda87182 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/untrusted-pr-check.yml` | afda4970fc8081a97714c1a9e1e4c6b7e592dafa4f9b12ee4d6cc64a787825f7 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/uphill.yml` | 0b01640a2edb208869587bfa6a0dccd96e539d16591c1ed2f68523a981230905 | [ARG] Check trigger scope, checkout credentials and secret availability |
| `.github/workflows/verify.yml` | 62ebc397d8c3765c7cbde6b9a6dad9186ae24516531fba3a6f2aca14373df6e8 | [ARG] Check trigger scope, checkout credentials and secret availability |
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
