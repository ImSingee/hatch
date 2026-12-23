# Package fixtures

`nsh-0.7.0.nshpkg` is the engine tests' fixture App
(`mobile/native/fixtures/grant-probe`) as NSH 0.7.0 built and signed it, for
`dev.hatch.app.legacy` (Hatch App id `legacy`), with bytecode and minimum
runtime 0.7.0. `nsh-0.7.0-root.pub` is the root that certified its release
key; the secret keys were thrown away. The package tests load it to prove
that packages an earlier NSH release built keep running after the app moves
to a newer runtime (from NSH 0.10 on, from their source: their bytecode is
for an older engine). The Tauri app (`desktop/`) keeps the same files. Made with NSH 0.7.0:

```sh
nsh keygen keys/root && nsh keygen keys/release
nsh certify --root keys/root.secret --key keys/release.pub \
  --apps dev.hatch.app.legacy --days 3650 -o keys/release.cert
nsh publish --key keys/release.secret --cert keys/release.cert \
  --id dev.hatch.app.legacy --app-version 1.0.0 --build 1 \
  -o nsh-0.7.0.nshpkg App.tsx
```
